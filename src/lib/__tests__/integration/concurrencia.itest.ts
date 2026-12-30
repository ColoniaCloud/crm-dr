import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { registerPayment } from "@/lib/payments";
import { signRemito } from "@/lib/remito-sign";
import {
  PRECIO, contacto, escalafonCredito, linea, movimientos, post, presupuesto, producto, sesion,
  stockDe, usuario, ventasDe,
} from "./fixtures";

/**
 * Dos operaciones a la vez sobre lo mismo, con transacciones reales. Cada caso
 * se repite porque una carrera no aparece en todos los intentos.
 */
const REPETICIONES = 5;
type U = Awaited<ReturnType<typeof usuario>>;
let admin: U;

beforeAll(async () => {
  admin = await usuario("ADMIN");
});

beforeEach(() => {
  vi.clearAllMocks();
  sesion(admin);
});

async function repetir(caso: () => Promise<void>) {
  for (let i = 0; i < REPETICIONES; i++) await caso();
}

const estados = (rs: { status: number }[]) => rs.map((r) => r.status).sort();

/** Los movimientos tienen que encadenarse: el después de uno es el antes del siguiente. */
async function encadenados(productId: string, desde: number) {
  let stock = desde;
  for (const m of await movimientos(productId)) {
    expect(m.stockBefore).toBe(stock);
    stock = m.stockAfter;
  }
  expect(await stockDe(productId)).toBe(stock);
  return stock;
}

async function pendiente(items: ReturnType<typeof linea>[], data: Record<string, unknown> = {}) {
  const c = await contacto(data);
  const r = await post.venta({ contactId: c.id, items });
  expect(r.status).toBe(201);
  return { c, id: r.body.id as string };
}

describe("stock", () => {
  it("un producto repetido en dos líneas descuenta acumulado", async () => {
    const p = await producto(5);
    const c = await contacto();
    const r = await post.venta({ contactId: c.id, items: [linea(p.id, 2), linea(p.id, 3)], action: "confirm" });
    expect(r.status).toBe(201);
    expect(await encadenados(p.id, 5)).toBe(0);
  });

  it("con stock 1, dos ventas confirmadas a la vez: entra una", async () => {
    await repetir(async () => {
      const p = await producto(1);
      const [a, b] = [await contacto(), await contacto()];
      const rs = await Promise.all(
        [a, b].map((c) => post.venta({ contactId: c.id, items: [linea(p.id)], action: "confirm" }))
      );
      expect(estados(rs)).toEqual([201, 409]);
      expect(rs.find((r) => r.status === 409)!.body).toEqual({ error: `Stock insuficiente para ${p.name}`, code: "INSUFFICIENT_STOCK" });
      expect((await ventasDe(a.id)).length + (await ventasDe(b.id)).length).toBe(1);
      expect(await encadenados(p.id, 1)).toBe(0);
    });
  });

  it("con stock 1, confirmar dos ventas pendientes a la vez: entra una", async () => {
    await repetir(async () => {
      const p = await producto(1);
      const a = await pendiente([linea(p.id)]);
      const b = await pendiente([linea(p.id)]);
      const rs = await Promise.all([a, b].map((v) => post.estado(v.id, "CONFIRMED")));
      expect(estados(rs)).toEqual([200, 400]);
      expect(rs.find((r) => r.status === 400)!.body).toEqual({ error: `Stock insuficiente para ${p.name}` });
      expect(await encadenados(p.id, 1)).toBe(0);
    });
  });

  it("la misma venta confirmada dos veces a la vez descuenta una sola", async () => {
    await repetir(async () => {
      const p = await producto(5);
      const a = await pendiente([linea(p.id)]);
      const rs = await Promise.all([post.estado(a.id, "CONFIRMED"), post.estado(a.id, "CONFIRMED")]);
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
      for (const r of rs.filter((x) => x.status === 400)) {
        expect(r.body.error).toBe("Solo se puede confirmar una venta pendiente");
      }
      expect(await encadenados(p.id, 5)).toBe(4);
    });
  });

  it("los mismos dos productos en orden inverso no se traban", async () => {
    await repetir(async () => {
      const [x, y] = [await producto(10), await producto(10)];
      const [a, b] = [await contacto(), await contacto()];
      const rs = await Promise.all([
        post.venta({ contactId: a.id, items: [linea(x.id), linea(y.id)], action: "confirm" }),
        post.venta({ contactId: b.id, items: [linea(y.id), linea(x.id)], action: "confirm" }),
      ]);
      expect(estados(rs)).toEqual([201, 201]);
      expect(await encadenados(x.id, 10)).toBe(8);
      expect(await encadenados(y.id, 10)).toBe(8);
    });
  });

  it("guardar pendiente y confirmar en orden inverso no se traban", async () => {
    await repetir(async () => {
      const [x, y] = [await producto(10), await producto(10)];
      const [a, b] = [await contacto(), await contacto()];
      const rs = await Promise.all([
        post.venta({ contactId: a.id, items: [linea(x.id), linea(y.id)], action: "confirm" }),
        post.venta({ contactId: b.id, items: [linea(y.id), linea(x.id)], action: "save" }),
      ]);
      expect(estados(rs)).toEqual([201, 201]);
    });
  });

  it("confirmar una venta existente mientras se crea otra del mismo producto", async () => {
    await repetir(async () => {
      const p = await producto(10);
      const a = await pendiente([linea(p.id)]);
      const b = await contacto();
      const rs = await Promise.all([
        post.estado(a.id, "CONFIRMED"),
        post.venta({ contactId: b.id, items: [linea(p.id)], action: "confirm" }),
      ]);
      expect(estados(rs)).toEqual([200, 201]);
      expect(await encadenados(p.id, 10)).toBe(8);
    });
  });

  it("escritorio contra móvil por la última unidad", async () => {
    await repetir(async () => {
      const p = await producto(1);
      const [a, b] = [await contacto(), await contacto()];
      const [web, movil] = await Promise.all([
        post.venta({ contactId: a.id, items: [linea(p.id)], action: "confirm" }),
        post.movil(admin, { contactId: b.id, items: [linea(p.id)] }),
      ]);
      expect([web.status, movil.status].filter((s) => s === 201)).toHaveLength(1);
      const perdio = web.status === 201 ? movil : web;
      expect(perdio.body.error).toBe(`Stock insuficiente para ${p.name}`);
      expect(await encadenados(p.id, 1)).toBe(0);
    });
  });

  it("firmar el remito contra confirmar otra venta por la última unidad", async () => {
    await repetir(async () => {
      const p = await producto(1);
      const a = await pendiente([linea(p.id)]);
      const b = await pendiente([linea(p.id)]);
      const remito = await prisma.remito.findUniqueOrThrow({ where: { saleId: a.id } });
      const [firma, otra] = await Promise.allSettled([
        signRemito({ remitoId: remito.id, via: "PAPER", actorUserId: admin.id }),
        post.estado(b.id, "CONFIRMED"),
      ]);
      const otraOk = otra.status === "fulfilled" && otra.value.status === 200;
      expect([firma.status === "fulfilled", otraOk].filter(Boolean)).toHaveLength(1);
      if (firma.status === "rejected") expect(firma.reason.message).toBe(`Stock insuficiente para ${p.name}`);
      else if (otra.status === "fulfilled") expect(otra.value.body).toEqual({ error: `Stock insuficiente para ${p.name}` });
      expect(await encadenados(p.id, 1)).toBe(0);
    });
  });

  it("dos firmas del mismo remito: la segunda recibe su 409", async () => {
    await repetir(async () => {
      const p = await producto(3);
      const a = await pendiente([linea(p.id)]);
      const remito = await prisma.remito.findUniqueOrThrow({ where: { saleId: a.id } });
      const firmar = () => signRemito({ remitoId: remito.id, via: "PAPER", actorUserId: admin.id });
      const rs = await Promise.allSettled([firmar(), firmar()]);
      const fallos = rs.filter((r) => r.status === "rejected");
      expect(fallos).toHaveLength(1);
      expect(fallos[0].reason).toMatchObject({ message: "Este remito ya fue firmado", status: 409 });
      expect(await encadenados(p.id, 3)).toBe(2);
    });
  });

  it("anular una venta mientras se confirma otra del mismo producto", async () => {
    await repetir(async () => {
      const p = await producto(5);
      const c = await contacto();
      const a = await post.venta({ contactId: c.id, items: [linea(p.id)], action: "confirm" });
      const b = await pendiente([linea(p.id)]);
      const rs = await Promise.all([post.estado(a.body.id, "CANCELLED"), post.estado(b.id, "CONFIRMED")]);
      expect(estados(rs)).toEqual([200, 200]);
      expect(await stockDe(p.id)).toBe(4);
    });
  });
});

describe("crédito", () => {
  it("dos consignaciones que juntas pasan el límite: entra una", async () => {
    await repetir(async () => {
      const tier = await escalafonCredito(150_000);
      const c = await contacto({ creditTierId: tier.id });
      // Productos distintos: lo único que comparten es el cliente.
      const ps = [await producto(5), await producto(5)];
      const rs = await Promise.all(
        ps.map((p) => post.venta({ contactId: c.id, items: [linea(p.id)], type: "CONSIGNMENT" }))
      );
      expect(estados(rs)).toEqual([201, 400]);
      expect(rs.find((r) => r.status === 400)!.body).toMatchObject({ code: "CREDIT_LIMIT_EXCEEDED", balance: PRECIO, limit: 150000 });
      expect(await ventasDe(c.id)).toHaveLength(1);
    });
  });

  it("plan de cuotas contra consignación del mismo cliente: entra uno", async () => {
    await repetir(async () => {
      const tier = await escalafonCredito(150_000);
      const c = await contacto({ creditTierId: tier.id });
      const p = await producto(5);
      const venta = await post.venta({ contactId: c.id, items: [linea(p.id)] });
      const [plan, consig] = await Promise.all([
        post.plan(venta.body.id),
        post.venta({ contactId: c.id, items: [linea(p.id)], type: "CONSIGNMENT" }),
      ]);
      expect([plan.status, consig.status].filter((s) => s === 201)).toHaveLength(1);
      expect([plan, consig].find((r) => r.status !== 201)).toMatchObject({ status: 400, body: { code: "CREDIT_LIMIT_EXCEEDED" } });
    });
  });

  it("dos planes a la vez sobre la misma venta: uno entra y el otro recibe 409", async () => {
    await repetir(async () => {
      const tier = await escalafonCredito(PRECIO);
      const c = await contacto({ creditTierId: tier.id });
      const p = await producto(5);
      const venta = await post.venta({ contactId: c.id, items: [linea(p.id)] });
      const rs = await Promise.all([post.plan(venta.body.id), post.plan(venta.body.id)]);
      expect(estados(rs)).toEqual([201, 409]);
    });
  });

  it("plan de cuotas contra un cobro de la misma venta no se traban", async () => {
    await repetir(async () => {
      const tier = await escalafonCredito(PRECIO);
      const c = await contacto({ creditTierId: tier.id });
      const p = await producto(5);
      const venta = await post.venta({ contactId: c.id, items: [linea(p.id)] });
      const [plan, pago] = await Promise.all([
        post.plan(venta.body.id),
        registerPayment({ saleId: venta.body.id, amount: 1000, method: "CASH" }),
      ]);
      expect(plan.status).toBe(201);
      expect(pago.ok).toBe(true);
    });
  });
});

describe("presupuestos", () => {
  it("doble conversión simultánea: una sola venta", async () => {
    await repetir(async () => {
      const c = await contacto();
      const p = await producto(5);
      const q = await presupuesto(admin.id, c.id, p.id);
      const rs = await Promise.all([post.convertir(q.id), post.convertir(q.id)]);
      expect(estados(rs)).toEqual([201, 400]);
      expect(rs.find((r) => r.status === 400)!.body).toEqual({ error: "Quote already converted" });
      expect(await ventasDe(c.id)).toHaveLength(1);
    });
  });
});
