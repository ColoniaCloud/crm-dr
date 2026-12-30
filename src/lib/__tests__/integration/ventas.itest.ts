import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  PRECIO, avisos, conGarantia, contacto, escalafonCredito, linea, movimientos, post,
  presupuesto, producto, sesion, stockDe, usuario, ventasDe,
} from "./fixtures";

/**
 * Comportamiento observable de las tres puertas por las que nace una venta.
 * Se escribieron antes de la refactorización y tienen que pasar antes y después.
 */
type U = Awaited<ReturnType<typeof usuario>>;
let admin: U;
let vendedor: U;

beforeAll(async () => {
  admin = await usuario("ADMIN");
  vendedor = await usuario("OPERATOR");
});

beforeEach(() => {
  vi.clearAllMocks();
  sesion(admin);
});

describe("POST /api/sales", () => {
  it("save: crea la venta pendiente sin mover stock", async () => {
    const c = await contacto({ assignedToId: vendedor.id });
    const p = await producto(5);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id, 2)], action: "save" });

    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      status: "PENDING", type: "REGULAR", subtotal: "200000", discount: "0", total: "200000",
      exchangeRate: "1000", userId: admin.id,
    });
    expect(r.body.remito).toBeTruthy();
    expect(r.body.payments).toEqual([]);
    expect(r.body.items[0].product.id).toBe(p.id);
    expect(r.body.items[0].warrantyRolls).toEqual([]);
    expect(r.body.contact.assignedTo.id).toBe(vendedor.id);
    expect(r.body).not.toHaveProperty("sinRollo");

    const [venta] = await ventasDe(c.id);
    expect(venta.items).toHaveLength(1);
    expect(venta.items[0]).toMatchObject({ quantity: 2, productUnitId: null, meters: null, warrantiesPerCut: null });
    expect(venta.items[0].costSnapshot).toBeNull();
    expect(venta.remito).not.toBeNull();
    expect(await stockDe(p.id)).toBe(5);
    expect(await movimientos(p.id)).toHaveLength(0);

    expect(avisos.avisarFacturaPendiente).not.toHaveBeenCalled();
    expect(avisos.notifyAdmins).not.toHaveBeenCalled();
    expect(avisos.notifyNewPurchase).toHaveBeenCalledWith(c.id, venta.number, 200000);
    expect(avisos.sendNotification).toHaveBeenCalledWith({
      userId: vendedor.id,
      userEmail: vendedor.email,
      userName: vendedor.name,
      type: "SALE_CREATED",
      title: "Nueva venta registrada",
      message: `Se registró una venta a <strong>${c.firstName} ${c.lastName}</strong> por $200000.`,
      link: "/sales",
    });
    expect(avisos.logOperatorAction).toHaveBeenCalledTimes(1);
    expect(avisos.logOperatorAction).toHaveBeenCalledWith({
      userId: admin.id,
      action: "SALE_CREATED",
      entityType: "SALE",
      entityId: venta.id,
      description: `Registró una venta a "${c.firstName} ${c.lastName}" por $200000`,
      link: `/sales/${venta.id}`,
    });
  });

  it("confirm: descuenta stock, guarda el costo, asigna el rollo y avisa a quien factura", async () => {
    const c = await contacto();
    const p = await producto(3);
    await conGarantia(p.id, 2);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id)], action: "confirm", requiresFactura: true });

    expect(r.status).toBe(201);
    expect(r.body.status).toBe("CONFIRMED");
    expect(r.body).not.toHaveProperty("sinRollo");
    expect(r.body.items[0].warrantyRolls).toHaveLength(1);

    const [venta] = await ventasDe(c.id);
    expect(Number(venta.items[0].costSnapshot?.unitCost)).toBe(40000);
    expect(venta.items[0].warrantyRolls[0]).toMatchObject({ status: "SOLD" });
    expect(venta.items[0].warrantyRolls[0].installations[0]).toMatchObject({ installationNumber: 1, status: "PENDING" });
    expect(await stockDe(p.id)).toBe(2);
    expect(await movimientos(p.id)).toMatchObject([
      { type: "SALIDA", quantity: 1, stockBefore: 3, stockAfter: 2, referenceId: venta.id, referenceType: "SALE", reason: `Venta #${venta.number}`, userId: admin.id },
    ]);
    expect(avisos.avisarFacturaPendiente).toHaveBeenCalledWith(venta.id);
    expect(avisos.logOperatorAction).toHaveBeenCalledWith(
      expect.objectContaining({ description: `Registró una venta a "${c.firstName} ${c.lastName}" por $100000 (confirmada)` })
    );
  });

  it("deliver: queda entregada", async () => {
    const c = await contacto();
    const p = await producto(1);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id)], action: "deliver" });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("DELIVERED");
    expect(await stockDe(p.id)).toBe(0);
    expect(avisos.logOperatorAction).toHaveBeenCalledWith(
      expect.objectContaining({ description: expect.stringContaining("(confirmada y entregada)") })
    );
  });

  it("stock insuficiente: 409 y no queda nada", async () => {
    const c = await contacto({ type: "LEAD" });
    const ok = await producto(5);
    const corto = await producto(1);
    const r = await post.venta({ contactId: c.id, items: [linea(ok.id), linea(corto.id, 2)], action: "confirm", requiresFactura: true });

    expect(r).toEqual({ status: 409, body: { error: `Stock insuficiente para ${corto.name}`, code: "INSUFFICIENT_STOCK" } });
    expect(await ventasDe(c.id)).toHaveLength(0);
    expect(await stockDe(ok.id)).toBe(5);
    expect(await movimientos(ok.id)).toHaveLength(0);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).type).toBe("LEAD");
    for (const aviso of Object.values(avisos)) expect(aviso).not.toHaveBeenCalled();
  });

  it("un lead que compra pasa a cliente", async () => {
    const c = await contacto({ type: "LEAD" });
    const p = await producto(1);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id)] });
    expect(r.status).toBe(201);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).type).toBe("CLIENT");
    expect(avisos.logOperatorAction).toHaveBeenNthCalledWith(2, {
      userId: admin.id,
      action: "LEAD_CONVERTED",
      entityType: "CLIENT",
      entityId: c.id,
      description: `Convirtió "${c.firstName} ${c.lastName}" de lead a cliente`,
      link: "/clients",
    });
  });

  it("suma el escalafón de descuento y el descuento a mano", async () => {
    const tag = await prisma.discountTag.create({
      data: { code: `E-${Date.now()}`, name: "Bronce", value: 10, level: 1 },
    });
    const c = await contacto({ discountTagId: tag.id });
    const p = await producto(5);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id, 2)], discount: 5000 });

    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ subtotal: "200000", tagDiscount: "20000", discount: "25000", total: "175000", discountTagId: tag.id });
    expect(r.body.items[0]).toMatchObject({ discountTagId: tag.id, tagDiscount: "20000", total: "200000" });
  });

  it("sin rollos libres: confirma igual y avisa", async () => {
    const c = await contacto();
    const p = await producto(2);
    await conGarantia(p.id, 0);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id)], action: "confirm" });

    expect(r.status).toBe(201);
    expect(r.body.sinRollo).toEqual([p.name]);
    expect(avisos.notifyAdmins).toHaveBeenCalledWith({
      type: "SALE_WITHOUT_ROLL",
      title: "Una venta quedó sin rollo de garantía",
      message:
        `La venta #${r.body.number} de "${c.firstName} ${c.lastName}" se confirmó, pero no había rollos libres de: ` +
        `${p.name}. El Cliente no va a ver esos rollos en su panel. Revisá que el stock de garantías esté cargado.`,
      link: `/sales/${r.body.id}`,
      email: true,
    });
  });

  it("rollo para cortar que no está abierto: 500 y no queda nada", async () => {
    const c = await contacto();
    const p = await producto(2);
    const r = await post.venta({ contactId: c.id, items: [{ ...linea(p.id), meters: 2, sourceRollId: "no-existe" }] });
    expect(r).toEqual({ status: 500, body: { error: "Error creating sale" } });
    expect(await ventasDe(c.id)).toHaveLength(0);
  });

  describe("consignación", () => {
    it("dentro del límite: se crea", async () => {
      const tier = await escalafonCredito(150_000);
      const c = await contacto({ creditTierId: tier.id });
      const p = await producto(1);
      const r = await post.venta({ contactId: c.id, items: [linea(p.id)], type: "CONSIGNMENT" });
      expect(r.status).toBe(201);
      expect(r.body.type).toBe("CONSIGNMENT");
    });

    it("sin escalafón: 400 con su código", async () => {
      const c = await contacto();
      const p = await producto(1);
      const r = await post.venta({ contactId: c.id, items: [linea(p.id)], type: "CONSIGNMENT" });
      expect(r).toEqual({ status: 400, body: { error: "Este cliente no tiene un escalafón de crédito asignado", code: "NO_CREDIT_TIER" } });
      expect(await ventasDe(c.id)).toHaveLength(0);
    });

    it("excedida: 400 con saldo y límite", async () => {
      const tier = await escalafonCredito(150_000);
      const c = await contacto({ creditTierId: tier.id });
      const p = await producto(1);
      await post.venta({ contactId: c.id, items: [linea(p.id)], type: "CONSIGNMENT" });
      const r = await post.venta({ contactId: c.id, items: [linea(p.id)], type: "CONSIGNMENT" });
      expect(r.status).toBe(400);
      expect(r.body).toEqual({
        error: `Supera el límite del escalafón ${tier.code} ($150.000). Deuda a plazo actual: $100.000. Esta operación: $100.000.`,
        code: "CREDIT_LIMIT_EXCEEDED",
        balance: 100000,
        limit: 150000,
      });
      expect(await ventasDe(c.id)).toHaveLength(1);
    });
  });
});

describe("POST /api/mobile/v1/sales", () => {
  it("éxito: nace confirmada, guarda el CUIT y firma el movimiento como app móvil", async () => {
    const c = await contacto({ type: "LEAD", assignedToId: admin.id });
    const p = await producto(2);
    await conGarantia(p.id, 0);
    const r = await post.movil(vendedor, { contactId: c.id, items: [linea(p.id)], requiresFactura: true, taxId: "20-1-1" });

    expect(r.status).toBe(201);
    expect(r.body.sale).toMatchObject({ status: "CONFIRMED", total: 100000, subtotal: 100000, requiresFactura: true, remaining: 100000 });
    expect(r.body.sale.contact).toMatchObject({ id: c.id, cuit: "20-1-1", type: "CLIENT" });
    expect(r.body.sale.items[0]).toMatchObject({ productName: p.name, quantity: 1, total: 100000 });
    expect(r.body).not.toHaveProperty("sinRollo");

    const [venta] = await ventasDe(c.id);
    expect(venta).toMatchObject({ userId: vendedor.id, type: "REGULAR", status: "CONFIRMED" });
    expect(await stockDe(p.id)).toBe(1);
    expect((await movimientos(p.id))[0]).toMatchObject({ reason: `Venta #${venta.number} (app móvil)`, userId: vendedor.id });

    const nombre = `${c.firstName} ${c.lastName}`;
    expect(vi.mocked(avisos.notifyAdmins).mock.calls.map((x) => x[0])).toEqual([
      {
        type: "SALE_WITHOUT_ROLL",
        title: "Una venta quedó sin rollo de garantía",
        message: `Una venta de la app móvil se confirmó sin rollos libres de: ${p.name}.`,
        link: `/sales/${venta.id}`,
        email: true,
      },
      {
        type: "SALE_CREATED",
        title: "Nueva venta registrada",
        message: `<strong>${vendedor.name}</strong> registró una venta a <strong>${nombre}</strong> por $100000 desde la app móvil (lead convertido a cliente).`,
        link: "/sales",
      },
    ]);
    expect(avisos.avisarFacturaPendiente).toHaveBeenCalledWith(venta.id);
    expect(avisos.notifyNewPurchase).toHaveBeenCalledWith(c.id, venta.number, 100000);
    expect(avisos.sendNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: admin.id, link: "/sales" }));
    expect(vi.mocked(avisos.logOperatorAction).mock.calls.map((x) => x[0])).toEqual([
      { userId: vendedor.id, action: "SALE_CREATED", entityType: "SALE", entityId: venta.id, description: `Registró una venta a "${nombre}" por $100000 (app móvil)`, link: "/sales" },
      { userId: vendedor.id, action: "LEAD_CONVERTED", entityType: "CLIENT", entityId: c.id, description: `Convirtió "${nombre}" de lead a cliente (app móvil)`, link: "/clients" },
    ]);
  });

  it("stock insuficiente: 400 con el motivo y no queda nada", async () => {
    const c = await contacto();
    const p = await producto(1);
    const r = await post.movil(vendedor, { contactId: c.id, items: [linea(p.id, 2)], requiresFactura: true, taxId: "20-2-2" });
    expect(r).toEqual({ status: 400, body: { error: `Stock insuficiente para ${p.name}` } });
    expect(await ventasDe(c.id)).toHaveLength(0);
    expect(await stockDe(p.id)).toBe(1);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).cuit).toBeNull();
    for (const aviso of Object.values(avisos)) expect(aviso).not.toHaveBeenCalled();
  });

  it("rollo para cortar que no está abierto: 400 con el texto del POS", async () => {
    const c = await contacto();
    const p = await producto(2, { meterPriceUsd: 10 });
    const r = await post.movil(vendedor, { contactId: c.id, items: [{ productId: p.id, quantity: 1, unitPrice: 20000, meters: 2, sourceRollId: "no-existe" }] });
    expect(r).toEqual({ status: 400, body: { error: "El rollo elegido para cortar no está abierto o no es de ese producto. Volvé a elegirlo." } });
  });
});

describe("POST /api/quotes/[id] convert", () => {
  it("éxito: venta pendiente con los montos del presupuesto y sin aviso de compra", async () => {
    const c = await contacto({ type: "LEAD" });
    const p = await producto(2);
    const q = await presupuesto(vendedor.id, c.id, p.id, { tax: 21000, total: 121000 });
    const r = await post.convertir(q.id);

    expect(r.status).toBe(201);
    expect(r.body.sale).toMatchObject({ status: "PENDING", type: "REGULAR", userId: vendedor.id, tax: "21000", total: "121000", discountTagId: null });
    expect(r.body.sale.items).toHaveLength(1);
    expect(r.body.sale).not.toHaveProperty("contact");
    expect(r.body.quote).toMatchObject({ id: q.id, status: "CONVERTED", convertedToSaleId: r.body.sale.id });

    const [venta] = await ventasDe(c.id);
    expect(venta.remito).not.toBeNull();
    expect(await stockDe(p.id)).toBe(2);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).type).toBe("CLIENT");
    expect(avisos.notifyNewPurchase).not.toHaveBeenCalled();
    expect(avisos.notifyAdmins).not.toHaveBeenCalled();
    expect(vi.mocked(avisos.logOperatorAction).mock.calls.map((x) => x[0])).toEqual([
      { userId: admin.id, action: "CONVERT_QUOTE", entityType: "QUOTE", entityId: q.id, description: `Convirtió presupuesto #${q.number} de "${c.firstName} ${c.lastName}" a venta`, link: `/sales/${venta.id}` },
    ]);
  });

  it("ya convertido: 400; inexistente: 404", async () => {
    const c = await contacto();
    const p = await producto(2);
    const q = await presupuesto(admin.id, c.id, p.id);
    await post.convertir(q.id);
    expect(await post.convertir(q.id)).toEqual({ status: 400, body: { error: "Quote already converted" } });
    expect(await ventasDe(c.id)).toHaveLength(1);
    expect(await post.convertir("no-existe")).toEqual({ status: 404, body: { error: "Quote not found" } });
  });
});

describe("POST /api/sales/[id]/payment-plan", () => {
  async function ventaDe(limite: number | null) {
    const tier = limite === null ? null : await escalafonCredito(limite);
    const c = await contacto(tier ? { creditTierId: tier.id } : {});
    const p = await producto(1);
    const r = await post.venta({ contactId: c.id, items: [linea(p.id)] });
    vi.clearAllMocks();
    sesion(admin);
    return { tier, c, id: r.body.id as string, number: r.body.number as number };
  }

  it("éxito: crea el plan y sus cuotas", async () => {
    const { c, id, number } = await ventaDe(PRECIO);
    const r = await post.plan(id);
    expect(r).toEqual({ status: 201, body: { id: expect.any(String), installmentCount: 2 } });
    const [venta] = await ventasDe(c.id);
    expect(venta.paymentPlan).toMatchObject({ id: r.body.id, status: "ACTIVE", createdById: admin.id });
    expect(venta.paymentPlan?.installments.map((i) => Number(i.amount))).toEqual([50000, 50000]);
    expect(avisos.logOperatorAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE_PAYMENT_PLAN", description: `Armó un plan de 2 cuotas sobre la venta #${number} de "${c.firstName} ${c.lastName}"` })
    );
  });

  it("límite excedido y sin escalafón: 400 con sus códigos", async () => {
    const corto = await ventaDe(60_000);
    expect(await post.plan(corto.id)).toEqual({
      status: 400,
      body: {
        error: `Supera el límite del escalafón ${corto.tier!.code} ($60.000). Deuda a plazo actual: $0. Esta operación: $100.000.`,
        code: "CREDIT_LIMIT_EXCEEDED", balance: 0, limit: 60000,
      },
    });
    const sin = await ventaDe(null);
    expect(await post.plan(sin.id)).toEqual({
      status: 400,
      body: {
        error: "Este cliente no tiene un escalafón de crédito asignado, así que no se le puede financiar una venta. Asignale uno en su ficha.",
        code: "NO_CREDIT_TIER",
      },
    });
    expect(await prisma.paymentPlan.count({ where: { saleId: { in: [corto.id, sin.id] } } })).toBe(0);
  });

  it("plan activo: 409; venta inexistente: 404; anulada: 400; plan cancelado se reemplaza", async () => {
    const { id } = await ventaDe(PRECIO);
    await post.plan(id);
    expect(await post.plan(id)).toEqual({ status: 409, body: { error: "Esta venta ya tiene un plan de cuotas activo. Cancelalo antes de crear otro." } });
    await prisma.paymentPlan.update({ where: { saleId: id }, data: { status: "CANCELLED" } });
    expect((await post.plan(id, { installmentCount: 3 })).status).toBe(201);
    expect((await post.plan("no-existe")).status).toBe(404);
    await prisma.sale.update({ where: { id }, data: { status: "CANCELLED" } });
    expect((await post.plan(id)).status).toBe(400);
  });
});
