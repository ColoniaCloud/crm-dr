import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { DELETE as eliminarVenta } from "@/app/api/sales/[id]/route";
import { createSaleReturn } from "@/lib/returns";
import { getClientAccount } from "@/lib/account";
import { PRECIO, conGarantia, contacto, linea, post, producto, sesion, stockDe, usuario } from "./fixtures";

/** Lo que las otras dos suites no tocan: rollos de garantía, cortes y eliminar una venta. */
let admin: Awaited<ReturnType<typeof usuario>>;

beforeAll(async () => {
  admin = await usuario("SUPERADMIN");
});

beforeEach(() => {
  vi.clearAllMocks();
  sesion(admin);
});

const eliminar = async (id: string) =>
  (await eliminarVenta(new Request("http://localhost/prueba", { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  }))!.status;

const vendidos = (productId: string) => prisma.warrantyRoll.findMany({ where: { productId, status: "SOLD" } });

describe("rollos de garantía", () => {
  it.each([["clientes distintos", false], ["el mismo cliente", true]])(
    "ventas simultáneas con garantía, %s: cada una se lleva su rollo",
    async (_nombre, mismo) => {
      for (let i = 0; i < 5; i++) {
        const p = await producto(3);
        await conGarantia(p.id, 3);
        const a = await contacto();
        const otros = mismo ? [a, a] : [await contacto(), await contacto()];
        // Una ya existe y se confirma mientras se crean y confirman las otras dos.
        const previa = await post.venta({ contactId: a.id, items: [linea(p.id)] });
        const rs = await Promise.all([
          post.estado(previa.body.id, "CONFIRMED"),
          ...otros.map((c) => post.venta({ contactId: c.id, items: [linea(p.id)], action: "confirm" })),
        ]);
        expect(rs.map((r) => r.status)).toEqual([200, 201, 201]);
        expect(await stockDe(p.id)).toBe(0);
        const rollos = await vendidos(p.id);
        expect(new Set(rollos.map((r) => r.saleItemId)).size).toBe(3);
      }
    }
  );

  it("eliminar una venta confirmada devuelve el stock y libera el rollo", async () => {
    const p = await producto(2);
    await conGarantia(p.id, 2);
    const c = await contacto();
    const v = await post.venta({ contactId: c.id, items: [linea(p.id)], action: "confirm" });
    expect(await stockDe(p.id)).toBe(1);
    expect(await eliminar(v.body.id)).toBe(200);
    expect(await stockDe(p.id)).toBe(2);
    expect(await vendidos(p.id)).toHaveLength(0);
    expect(await prisma.sale.findUnique({ where: { id: v.body.id } })).toBeNull();
  });

  it("eliminar una venta ya anulada no devuelve el stock otra vez", async () => {
    const p = await producto(5);
    await conGarantia(p.id, 5);
    const c = await contacto();
    const v = await post.venta({ contactId: c.id, items: [linea(p.id, 2)], action: "confirm" });
    expect(await stockDe(p.id)).toBe(3);
    expect((await post.estado(v.body.id, "CANCELLED")).status).toBe(200);
    expect(await stockDe(p.id)).toBe(5);
    expect(await eliminar(v.body.id)).toBe(200);
    expect(await stockDe(p.id)).toBe(5);
    expect(await vendidos(p.id)).toHaveLength(0);
    expect(await prisma.stockMovement.count({ where: { productId: p.id, type: "DEVOLUCION" } })).toBe(1);
  });
});

describe("anular una venta con devoluciones", () => {
  const devolver = (
    saleId: string,
    saleItemId: string,
    quantity: number,
    refund: "CREDIT_NOTE" | "CASH" = "CREDIT_NOTE"
  ) =>
    prisma.$transaction((tx) =>
      createSaleReturn(tx, { saleId, userId: admin.id, refund, items: [{ saleItemId, quantity }] })
    );
  const saldo = async (contactId: string) => (await getClientAccount(contactId)).summary.balance;
  const vender = async (stock: number, cantidad: number) => {
    const p = await producto(stock);
    await conGarantia(p.id, stock);
    const c = await contacto();
    const v = await post.venta({ contactId: c.id, items: [linea(p.id, cantidad)], action: "confirm" });
    const item = await prisma.saleItem.findFirstOrThrow({ where: { saleId: v.body.id } });
    return { p, c, saleId: v.body.id as string, itemId: item.id };
  };

  it.each([
    ["una parte", 1],
    ["en dos veces", 2],
    ["todo", 3],
  ])("devuelta %s: al anular vuelve solo lo que faltaba", async (_nombre, veces) => {
    const { p, c, saleId, itemId } = await vender(5, 3);
    for (let i = 0; i < veces; i++) expect((await devolver(saleId, itemId, 1)).ok).toBe(true);
    expect(await stockDe(p.id)).toBe(2 + veces);
    expect((await post.estado(saleId, "CANCELLED")).status).toBe(200);
    expect(await stockDe(p.id)).toBe(5);
    expect(await vendidos(p.id)).toHaveLength(0);
    const movs = await prisma.stockMovement.findMany({ where: { productId: p.id, type: "DEVOLUCION" } });
    expect(movs.reduce((suma, m) => suma + m.quantity, 0)).toBe(3);
    expect(await saldo(c.id)).toBe(0);
  });

  it("con efectivo reintegrado y nota de crédito mezclados, la cuenta queda en cero", async () => {
    const { p, c, saleId, itemId } = await vender(5, 3);
    await prisma.payment.create({
      data: { saleId, contactId: c.id, amount: PRECIO, method: "CASH" },
    });
    expect((await devolver(saleId, itemId, 1, "CASH")).ok).toBe(true);
    expect((await devolver(saleId, itemId, 1)).ok).toBe(true);
    expect(await saldo(c.id)).toBe(PRECIO);
    expect((await post.estado(saleId, "CANCELLED")).status).toBe(200);
    expect(await saldo(c.id)).toBe(0);
    expect(await stockDe(p.id)).toBe(5);
  });

  it("no se puede eliminar, lo explica, y no toca nada", async () => {
    const { p, c, saleId, itemId } = await vender(5, 2);
    await devolver(saleId, itemId, 1);
    const res = (await eliminarVenta(new Request("http://localhost/prueba", { method: "DELETE" }), {
      params: Promise.resolve({ id: saleId }),
    }))!;
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("devoluciones cargadas");
    expect(await stockDe(p.id)).toBe(4);
    expect(await saldo(c.id)).toBe(PRECIO);
  });

  it("devolver y anular a la vez nunca suma de más", async () => {
    for (let i = 0; i < 8; i++) {
      const { p, c, saleId, itemId } = await vender(5, 2);
      await Promise.allSettled([devolver(saleId, itemId, 1), post.estado(saleId, "CANCELLED")]);
      const venta = await prisma.sale.findUniqueOrThrow({ where: { id: saleId } });
      const devueltas = await prisma.saleReturnItem.count({ where: { saleItemId: itemId } });
      expect(await stockDe(p.id)).toBe(venta.status === "CANCELLED" ? 5 : 3 + devueltas);
      expect(await saldo(c.id)).toBe(venta.status === "CANCELLED" ? 0 : (2 - devueltas) * PRECIO);
    }
  });
});

describe("venta por metro", () => {
  it("corta del rollo abierto sin tocar el stock de rollos cerrados, y no vende más metros de los que hay", async () => {
    const p = await producto(4, { length: 30, width: 1.52, meterPriceUsd: 10 });
    await conGarantia(p.id, 1);
    const rollo = await prisma.warrantyRoll.findFirstOrThrow({ where: { productId: p.id } });
    await prisma.warrantyRoll.update({ where: { id: rollo.id }, data: { status: "OPEN", lengthM: 10 } });
    const corte = async () => {
      const c = await contacto();
      return post.venta({
        contactId: c.id,
        action: "confirm",
        items: [{ productId: p.id, quantity: 1, unitPrice: 60_000, meters: 6, sourceRollId: rollo.id }],
      });
    };
    const rs = await Promise.all([corte(), corte()]);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await stockDe(p.id)).toBe(4);
    const cortes = await prisma.warrantyRoll.findMany({ where: { parentRollId: rollo.id } });
    expect(cortes.map((r) => r.lengthM)).toEqual([6]);
  });
});
