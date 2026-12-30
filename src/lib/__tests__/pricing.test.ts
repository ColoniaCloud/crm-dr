import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {}, prismaReal: {} }));

import { chargePriceUsd, costArs, parsePriceFields, usdToArs, webPrices, withPrices } from "../pricing";
import { fixedListUsd, listUsdFromLegacyArs } from "../usd-price-migration";

describe("lo que se cobra", () => {
  it("es el precio de lista", () => {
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

describe("webPrices", () => {
  it("por defecto, el precio de lista tal cual (ya incluye IVA)", () => {
    expect(webPrices({ listPriceUsd: 100, webPriceAuto: true, webPriceUsd: 500 })).toEqual({ usd: 100, antes: null });
  });
  it("con promocional: ese, y el de lista tachado", () => {
    expect(webPrices({ listPriceUsd: 100, promoPriceUsd: 80, webPriceAuto: true })).toEqual({ usd: 80, antes: 100 });
  });
  it("editado para la web manda, sin tachado, aunque haya promocional", () => {
    expect(webPrices({ listPriceUsd: 100, promoPriceUsd: 80, webPriceAuto: false, webPriceUsd: 130 })).toEqual({ usd: 130, antes: null });
  });
  it("editado y vacío vuelve al de lista; sin lista no hay precio", () => {
    expect(webPrices({ listPriceUsd: 100, webPriceAuto: false, webPriceUsd: null })).toEqual({ usd: 100, antes: null });
    expect(webPrices({ listPriceUsd: 0, webPriceAuto: true })).toBeNull();
  });
});

describe("withPrices", () => {
  it("agrega los pesos que se cobran y esconde las columnas viejas", () => {
    const p = withPrices({ id: "x", listPriceUsd: "100", promoPriceUsd: null, legacyPriceArs: 5, legacyWebPriceArs: 6 }, 1650);
    expect(p).toEqual({ id: "x", listPriceUsd: 100, promoPriceUsd: null, meterPriceUsd: null, price: 165000, meterPrice: null });
  });
  it("el precio por metro va aparte y la promoción no lo toca", () => {
    const p = withPrices({ listPriceUsd: 200, promoPriceUsd: 150, meterPriceUsd: "9.5" }, 1000);
    expect(p).toMatchObject({ price: 150000, meterPriceUsd: 9.5, meterPrice: 9500 });
    expect(parsePriceFields({ meterPriceUsd: "" }).data).toEqual({ meterPriceUsd: null });
    expect(parsePriceFields({ meterPriceUsd: "abc" }).error).toBeTruthy();
  });
  it("sin cotización el precio en pesos es null, nunca 0", () => {
    expect(withPrices({ listPriceUsd: 100 }, null).price).toBeNull();
    expect(usdToArs(100, null)).toBeNull();
  });
});

describe("costo landed en dólares", () => {
  it("pasa a pesos con centavos; sin costo o sin cotización es null, nunca 0", () => {
    expect(costArs("40.55", 1650)).toBe(66907.5);
    expect(costArs(null, 1650)).toBeNull();
    expect(costArs(40, null)).toBeNull();
  });
  it("se guarda en dólares y descarta el costo en pesos de una pestaña vieja", () => {
    const body = { cost: 165000, legacyCostArs: 1, costUsd: "99.999" };
    expect(parsePriceFields(body)).toEqual({ data: { costUsd: 100 }, error: null });
    expect(body).toEqual({});
    expect(parsePriceFields({ costUsd: null }).data).toEqual({ costUsd: null });
    expect(parsePriceFields({ costUsd: -1 }).error).toBeTruthy();
  });
  it("sale como número y nunca con la columna vieja en pesos", () => {
    expect(withPrices({ listPriceUsd: 100, costUsd: "40.5", legacyCostArs: 9 }, 1000)).toEqual({
      listPriceUsd: 100, promoPriceUsd: null, meterPriceUsd: null, costUsd: 40.5, price: 100000, meterPrice: null,
    });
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
  it("el mismo número en pesos pasa a ser la lista", () => {
    expect(listUsdFromLegacyArs(312000, 1650)).toBe(189.09);
  });
  it("corrige lo que se convirtió descontando el IVA, y solo eso", () => {
    expect(fixedListUsd(156.27, 312000, [1600, 1650])).toBe(189.09);
    expect(fixedListUsd(189.09, 312000, [1600, 1650])).toBeNull(); // ya corregido
    expect(fixedListUsd(160, 312000, [1600, 1650])).toBeNull(); // cambiado a mano
  });
});
