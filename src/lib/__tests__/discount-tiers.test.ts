import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  contact: { findUnique: vi.fn(), findFirst: vi.fn() },
  product: { findMany: vi.fn() },
  discountTag: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/exchange-rate", () => ({ getRecentRates: async () => [1000, 1010] }));

import { resolveSaleDiscount } from "@/lib/discount-tags";
import { describeTag, tagOverPromo } from "@/lib/discount-tag-calc";
import { calcQuote } from "@/lib/quote-calc";
import { resolveTierChange } from "@/lib/discount-tier";

const tier = (name: string, value: number, operatorCanAssign: boolean) => ({
  id: name.toLowerCase(), code: name.toUpperCase(), name, type: "PERCENTAGE", value, active: true, level: 1, operatorCanAssign,
});
const PLATA = tier("Plata", 10, true);
const ORO = tier("Oro", 15, false);
const PLATINO = tier("Platino", 20, false);

/** p1 sin promoción (USD 100); p2 con promoción de 100 a 90. */
const PRODUCTOS = [
  { id: "p1", listPriceUsd: 100, promoPriceUsd: null },
  { id: "p2", listPriceUsd: 100, promoPriceUsd: 90 },
];
const linea = (productId: string, unitPrice: number, quantity = 1) => ({
  productId, unitPrice, total: unitPrice * quantity,
});

function cliente(tag: unknown) {
  db.contact.findUnique.mockResolvedValue({ discountTag: tag, productDiscounts: [] });
  db.contact.findFirst.mockResolvedValue({ firstName: "Ana", lastName: "Gil", company: null, discountTag: tag });
}

beforeEach(() => {
  db.product.findMany.mockResolvedValue(PRODUCTOS);
  db.discountTag.findMany.mockResolvedValue([]);
});

async function venta(lines: Parameters<typeof resolveSaleDiscount>[1], manual = 0, allowOverride = false) {
  const r = await resolveSaleDiscount("c", lines, manual, { allowOverride });
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("escalafón en la venta", () => {
  it("se aplica solo y queda nombrado", async () => {
    cliente(ORO);
    const r = await venta([linea("p1", 100_000, 2)]);
    expect(r.tagDiscount).toBe(30_000);
    expect(r.discountTagLabel).toBe("Escalafón Oro (15%)");
    expect(r.overridden).toBe(false);
  });

  it("sin escalafón no descuenta nada", async () => {
    cliente(null);
    expect((await venta([linea("p1", 100_000)])).discount).toBe(0);
  });

  it("con promoción no se acumula: paga el precio de lista menos el escalafón", async () => {
    cliente(ORO);
    const r = await venta([linea("p2", 90_000)]);
    // 100.000 − 15% = 85.000, o sea 5.000 menos que el promocional (al redondeo del %).
    expect(90_000 - r.tagDiscount).toBeGreaterThan(84_990);
    expect(90_000 - r.tagDiscount).toBeLessThan(85_010);
    expect(r.discountTagLabel).toContain("sobre el precio de lista");
  });

  it("si la promoción conviene más, no descuenta y lo dice en la línea", async () => {
    cliente(tier("Bronce", 5, true));
    const r = await venta([linea("p2", 90_000)]);
    expect(r.discount).toBe(0);
    expect(r.lines[0].discountTagLabel).toContain("el precio promocional es mejor");
    expect(r.discountTagLabel).toBeNull();
  });

  it("reconoce el promocional con una cotización de las últimas 24 horas", async () => {
    cliente(tier("Bronce", 5, true));
    expect((await venta([linea("p2", 90_900)])).discount).toBe(0);
  });

  it("una venta mixta se resume con el nombre simple del escalafón", async () => {
    cliente(ORO);
    expect((await venta([linea("p2", 90_000), linea("p1", 100_000)])).discountTagLabel).toBe("Escalafón Oro (15%)");
  });

  it("el operador no puede sacarlo, y un administrador sí, dejándolo anotado", async () => {
    cliente(ORO);
    const sinDescuento = [{ ...linea("p1", 100_000), discountTagId: null }];
    expect((await resolveSaleDiscount("c", sinDescuento, 0, { allowOverride: false })).ok).toBe(false);
    const r = await venta(sinDescuento, 0, true);
    expect(r).toMatchObject({ discount: 0, overridden: true });
  });

  it("una etiqueta de antes se sigue nombrando igual y se acumula con la promoción", () => {
    const vieja = { code: "A", name: "Mayorista", type: "PERCENTAGE", value: 20, level: null };
    expect(describeTag(vieja)).toBe("A — Mayorista (20%)");
    expect(tagOverPromo(vieja, { listPriceUsd: 100, promoPriceUsd: 90 }).value).toBe(20);
  });
});

describe("escalafón en el presupuesto", () => {
  const item = { productId: "p1", quantity: 1, unitPrice: 100_000 };

  it("se aplica sobre lo que queda del descuento a mano", async () => {
    cliente(PLATA);
    const q = await calcQuote("c", [{ ...item, discount: 10, discountType: "PERCENT" }], true);
    expect(q).toMatchObject({ subtotal: 90_000, tagDiscount: 9_000, discountTagLabel: "Escalafón Plata (10%)" });
  });

  it("se puede dejar afuera", async () => {
    cliente(PLATA);
    expect(await calcQuote("c", [item], false)).toMatchObject({ subtotal: 100_000, tagDiscount: 0, discountTagLabel: null });
  });
});

describe("asignar un escalafón", () => {
  const cambiar = async (actual: unknown, nuevo: ReturnType<typeof tier> | null, role: string) => {
    cliente(actual);
    db.discountTag.findUnique.mockResolvedValue(nuevo);
    return resolveTierChange("c", nuevo?.id ?? null, role);
  };

  it("el operador asigna los habilitados y queda el antes y el después", async () => {
    expect(await cambiar(null, PLATA, "OPERATOR")).toEqual({
      ok: true,
      log: 'Cambió el escalafón de descuento de "Ana Gil": sin escalafón → Escalafón Plata (10%)',
    });
  });

  it("el operador no pone ni saca uno reservado", async () => {
    expect(await cambiar(null, PLATINO, "OPERATOR")).toMatchObject({ ok: false, status: 403 });
    expect(await cambiar(PLATINO, null, "OPERATOR")).toMatchObject({ ok: false, status: 403 });
  });

  it("un administrador, cualquiera", async () => {
    expect(await cambiar(PLATINO, ORO, "ADMIN")).toMatchObject({ ok: true });
  });

  it("no se puede asignar una etiqueta de antes ni un escalafón desactivado", async () => {
    expect(await cambiar(null, { ...PLATA, level: null as unknown as number }, "ADMIN")).toMatchObject({ ok: false, status: 400 });
    expect(await cambiar(null, { ...PLATA, active: false }, "ADMIN")).toMatchObject({ ok: false, status: 400 });
  });
});
