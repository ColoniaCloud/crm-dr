import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {}, prismaReal: {} }));

import { chargePriceUsd, parsePriceFields, saleTax, usdToArs, webPrices, withPrices } from "../pricing";
import { fixedListUsd, listUsdFromLegacyArs } from "../usd-price-migration";

describe("lo que se cobra", () => {
  it("es el precio de lista, sin IVA", () => {
    expect(chargePriceUsd({ listPriceUsd: 100 })).toBe(100);
  });
  it("con promocional, el promocional", () => {
    expect(chargePriceUsd({ listPriceUsd: 100, promoPriceUsd: 80 })).toBe(80);
  });
  it("un promocional que no rebaja se ignora", () => {
    expect(chargePriceUsd({ listPriceUsd: 100, promoPriceUsd: 100 })).toBe(100);
  });
  it("sin lista no hay precio, aunque haya promocional", () => {
    expect(chargePriceUsd({ listPriceUsd: 0, promoPriceUsd: 80 })).toBeNull();
  });
});

describe("saleTax", () => {
  it("suma el 21 % solo con factura", () => {
    expect(saleTax(1000, true)).toBe(210);
    expect(saleTax(1000, false)).toBe(0);
  });
});

describe("webPrices", () => {
  it("con el tilde: lista + IVA", () => {
    expect(webPrices({ listPriceUsd: 100, webPriceAuto: true })).toEqual({ usd: 121, antes: null });
  });
  it("con el tilde ignora el precio cargado a mano", () => {
    expect(webPrices({ listPriceUsd: 100, webPriceAuto: true, webPriceUsd: 500 })).toEqual({ usd: 121, antes: null });
  });
  it("sin el tilde: el cargado a mano, tal cual", () => {
    expect(webPrices({ listPriceUsd: 100, webPriceAuto: false, webPriceUsd: 130 })).toEqual({ usd: 130, antes: null });
  });
  it("sin el tilde y vacío: sin precio", () => {
    expect(webPrices({ listPriceUsd: 100, webPriceAuto: false, webPriceUsd: null })).toBeNull();
  });
  it("con promocional: ese + IVA, y el de venta tachado", () => {
    expect(webPrices({ listPriceUsd: 100, promoPriceUsd: 80, webPriceAuto: true })).toEqual({ usd: 96.8, antes: 121 });
  });
  it("no tacha si el precio a mano ya es más bajo que la promoción", () => {
    expect(webPrices({ listPriceUsd: 100, promoPriceUsd: 80, webPriceAuto: false, webPriceUsd: 90 })).toEqual({ usd: 90, antes: null });
  });
});

describe("withPrices", () => {
  it("agrega los pesos que se cobran y esconde las columnas viejas", () => {
    const p = withPrices({ id: "x", listPriceUsd: "100", promoPriceUsd: null, legacyPriceArs: 5, legacyWebPriceArs: 6 }, 1650);
    expect(p).toEqual({ id: "x", listPriceUsd: 100, promoPriceUsd: null, price: 165000 });
  });
  it("sin cotización el precio en pesos es null, nunca 0", () => {
    expect(withPrices({ listPriceUsd: 100 }, null).price).toBeNull();
    expect(usdToArs(100, null)).toBeNull();
  });
});

describe("parsePriceFields", () => {
  it("descarta el precio en pesos de una pestaña vieja", () => {
    const body = { name: "x", price: 312000, webPrice: 1 };
    expect(parsePriceFields(body)).toEqual({ data: {}, error: null });
    expect(body).toEqual({ name: "x" });
  });
  it("rechaza un promocional mayor o igual al de lista, también contra lo guardado", () => {
    expect(parsePriceFields({ listPriceUsd: 100, promoPriceUsd: 100 }).error).toBeTruthy();
    expect(parsePriceFields({ promoPriceUsd: 120 }, { listPriceUsd: 100 }).error).toBeTruthy();
    expect(parsePriceFields({ listPriceUsd: 70 }, { listPriceUsd: 100, promoPriceUsd: 80 }).error).toBeTruthy();
  });
  it("la lista vacía queda en 0 (null es «sin convertir»)", () => {
    expect(parsePriceFields({ listPriceUsd: "", promoPriceUsd: "" }).data).toEqual({ listPriceUsd: 0, promoPriceUsd: null });
  });
});

describe("conversión de los precios viejos", () => {
  it("el mismo número en pesos pasa a ser la lista sin IVA", () => {
    expect(listUsdFromLegacyArs(312000, 1650)).toBe(189.09);
  });
  it("corrige lo que se convirtió descontando el IVA, y solo eso", () => {
    expect(fixedListUsd(156.27, 312000, [1600, 1650])).toBe(189.09);
    expect(fixedListUsd(189.09, 312000, [1600, 1650])).toBeNull(); // ya corregido
    expect(fixedListUsd(160, 312000, [1600, 1650])).toBeNull(); // cambiado a mano
  });
});
