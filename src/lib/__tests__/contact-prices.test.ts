import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {}, prismaReal: {} }));

import { buildContactPriceItem, type ContactPriceProduct } from "../contact-prices";

const RATE = 1450;

const producto = (extra: Partial<ContactPriceProduct> = {}): ContactPriceProduct => ({
  id: "p1",
  name: "Lámina",
  sku: "SKU-1",
  category: "Automotor",
  subcategory: null,
  brand: "Kristall",
  shade: "20",
  width: 1.52,
  length: 30,
  imageUrl: null,
  listPriceUsd: 100,
  promoPriceUsd: null,
  ...extra,
});

const porcentual = { id: "t1", code: "A", name: "Mayorista", type: "PERCENTAGE", value: 20, level: null };
const fija = { id: "t2", code: "FIJO50", name: "Cuenta clave", type: "FIXED", value: 50000, level: null };
const escalafon = { id: "t3", code: "E1", name: "Bronce", type: "PERCENTAGE", value: 10, level: 1 };

describe("buildContactPriceItem", () => {
  it("sin etiqueta va a precio de lista, con los campos en el orden de siempre", () => {
    const item = buildContactPriceItem(producto(), RATE, null);
    expect(item).toEqual({
      id: "p1",
      name: "Lámina",
      sku: "SKU-1",
      category: "Automotor",
      subcategory: null,
      brand: "Kristall",
      shade: "20",
      width: 1.52,
      length: 30,
      imageUrl: null,
      precioLista: 145000,
      precioConDescuento: 145000,
      descuento: 0,
      promocion: false,
      etiqueta: null,
    });
    expect(Object.keys(item)).toEqual([
      "id", "name", "sku", "category", "subcategory", "brand", "shade", "width", "length",
      "imageUrl", "precioLista", "precioConDescuento", "descuento", "promocion", "etiqueta",
    ]);
  });

  it("con promoción cobra el promocional", () => {
    expect(buildContactPriceItem(producto({ promoPriceUsd: 80 }), RATE, null)).toMatchObject({
      precioLista: 145000,
      precioConDescuento: 116000,
      descuento: 29000,
      promocion: true,
      etiqueta: null,
    });
  });

  it("etiqueta porcentual", () => {
    expect(buildContactPriceItem(producto(), RATE, porcentual)).toMatchObject({
      precioConDescuento: 116000,
      descuento: 29000,
      promocion: false,
      etiqueta: { code: "A", name: "Mayorista", type: "PERCENTAGE", value: 20, label: "A — Mayorista (20%)" },
    });
  });

  it("etiqueta fija", () => {
    expect(buildContactPriceItem(producto(), RATE, fija)).toMatchObject({
      precioConDescuento: 95000,
      descuento: 50000,
      etiqueta: { code: "FIJO50", type: "FIXED", value: 50000, label: "FIJO50 — Cuenta clave ($50.000)" },
    });
  });

  it("etiqueta fija mayor que el precio: queda en cero, no en negativo", () => {
    expect(buildContactPriceItem(producto(), RATE, { ...fija, value: 200000 })).toMatchObject({
      precioConDescuento: 0,
      descuento: 145000,
    });
  });

  it("escalafón que no mejora la promoción: se muestra pero no descuenta", () => {
    expect(buildContactPriceItem(producto({ promoPriceUsd: 80 }), RATE, escalafon)).toMatchObject({
      precioConDescuento: 116000,
      descuento: 29000,
      promocion: true,
      etiqueta: { value: 0, label: "Escalafón Bronce (10%): el precio promocional es mejor" },
    });
  });

  it("escalafón que mejora la promoción: descuenta solo la diferencia", () => {
    // 30% de lista son USD 70: 12,5% sobre el promocional de 80.
    expect(buildContactPriceItem(producto({ promoPriceUsd: 80 }), RATE, { ...escalafon, value: 30 })).toMatchObject({
      precioConDescuento: 101500,
      descuento: 43500,
      etiqueta: { value: 12.5, label: "Escalafón Bronce (30% sobre el precio de lista)" },
    });
  });

  it("producto sin precio: todo en cero y la etiqueta igual se informa", () => {
    expect(
      buildContactPriceItem(producto({ listPriceUsd: null, width: null, length: null }), RATE, porcentual),
    ).toMatchObject({
      width: null,
      length: null,
      precioLista: 0,
      precioConDescuento: 0,
      descuento: 0,
      promocion: false,
      etiqueta: { code: "A", value: 20 },
    });
  });
});
