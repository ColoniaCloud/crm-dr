import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
import { computeBalance } from "@/lib/expense-balance";
import { POST as recibirOrden } from "@/app/api/purchase-orders/[id]/receive/route";
import { PATCH as editarProducto, GET as verProducto } from "@/app/api/products/[id]/route";
import { contacto, producto, sesion, usuario } from "./fixtures";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const costo = async (id: string) => {
  const { costUsd } = await prisma.product.findUniqueOrThrow({ where: { id } });
  return costUsd === null ? null : Number(costUsd);
};
const editar = (id: string, body: object) =>
  editarProducto(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), params(id));

let superadmin: Awaited<ReturnType<typeof usuario>>;
let viejo: string;

beforeAll(async () => {
  superadmin = await usuario("SUPERADMIN");
  sesion(superadmin);
  await prisma.setting.deleteMany({ where: { key: "migration.usd-costs" } });
  viejo = (await producto(1, { costUsd: null, legacyCostArs: 165_000 })).id;
});

describe("costo landed en dólares", () => {
  it("convierte una vez los costos en pesos, y borrarlo después no lo revive", async () => {
    await Promise.all([ensureUsdPrices(), ensureUsdPrices()]);
    expect(await costo(viejo)).toBe(165);
    expect((await editar(viejo, { costUsd: null })).status).toBe(200);
    await ensureUsdPrices();
    expect(await costo(viejo)).toBeNull();
  });

  it("SUPERADMIN lo carga en dólares; ADMIN no lo ve ni lo pisa", async () => {
    const p = await producto(1);
    expect((await editar(p.id, { costUsd: 52.5 })).status).toBe(200);
    sesion(await usuario("ADMIN"));
    await editar(p.id, { costUsd: 1, cost: 1 });
    const visto = await (await verProducto(new Request("http://x"), params(p.id))).json();
    sesion(superadmin);
    expect(visto.costUsd).toBeNull();
    expect(visto).not.toHaveProperty("legacyCostArs");
    expect(await costo(p.id)).toBe(52.5);
  });

  const orden = async (productId: string, data: { currency: "USD" | "ARS"; exchangeRate: number | null; costFOB: number }) => {
    const supplier = await prisma.supplier.create({ data: { name: "Fábrica" } });
    const { costFOB, ...resto } = data;
    return prisma.purchaseOrder.create({
      data: {
        ...resto, supplierId: supplier.id,
        items: { create: [{ productId, quantity: 10, costFOB }] },
        importCosts: { create: [{ type: "FLETE_INTERNACIONAL", amountARS: 20_000 }] },
      },
    });
  };
  const recibir = async (id: string) => (await recibirOrden(new Request("http://x", { method: "POST" }), params(id))).status;

  it("recibir una orden promedia en dólares con lo que ya había", async () => {
    const p = await producto(10, { costUsd: 40 });
    // 50 FOB + 20.000 / 10 u. / 2000 = 51 por unidad; promedio con 10 a 40.
    const o = await orden(p.id, { currency: "USD", exchangeRate: 2000, costFOB: 50 });
    expect(await recibir(o.id)).toBe(200);
    expect(await costo(p.id)).toBe(45.5);
    const item = await prisma.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: o.id } });
    expect(Number(item.costLanded)).toBe(102_000);
  });

  it("sin tipo de cambio usa el BNA, y una orden en pesos no multiplica el FOB", async () => {
    const a = await producto(0, { costUsd: null });
    expect(await recibir((await orden(a.id, { currency: "USD", exchangeRate: null, costFOB: 50 })).id)).toBe(200);
    expect(await costo(a.id)).toBe(52);
    const b = await producto(0, { costUsd: null });
    expect(await recibir((await orden(b.id, { currency: "ARS", exchangeRate: null, costFOB: 50_000 })).id)).toBe(200);
    expect(await costo(b.id)).toBe(52);
  });

  it("el balance estima en pesos, al dólar de la venta, las ventas sin foto del costo", async () => {
    const [c, p] = [await contacto(), await producto(5)];
    await prisma.sale.create({
      data: {
        contactId: c.id, userId: superadmin.id, status: "CONFIRMED", subtotal: 100_000, total: 100_000,
        exchangeRate: 1500, createdAt: new Date("2020-03-15T15:00:00Z"),
        items: { create: [{ productId: p.id, quantity: 2, unitPrice: 50_000, total: 100_000 }] },
      },
    });
    const b = await computeBalance("2020-03", "2020-03");
    expect(b.totals.costoVendido).toBe(120_000);
    expect(b.estimatedCostLines).toBe(1);
  });
});
