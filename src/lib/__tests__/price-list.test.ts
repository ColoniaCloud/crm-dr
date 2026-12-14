import { describe, expect, it } from "vitest";
import { buildPriceList, filmType, roundArs, type PriceListProduct } from "@/lib/price-list";

const base: PriceListProduct = {
  name: "Kryon 05",
  category: "AUTOMOTIVE",
  brand: "Kristall",
  sku: "KRY05",
  webLine: "Kryon",
  active: true,
  webPublished: true,
  technology: "Nano Carbon",
  subcategory: null,
  width: "1.52",
  length: "30",
  listPriceUsd: "200",
  promoPriceUsd: null,
  meterPriceUsd: null,
  webPriceUsd: null,
  webPriceAuto: true,
};
const rate = { venta: 1655, fecha: "2026-12-14T12:00:00.000Z" };

describe("lista de precios", () => {
  it("solo entran los productos que se ven en la web", () => {
    const list = buildPriceList(
      [
        base,
        { ...base, name: "apagado", webPublished: false },
        { ...base, name: "desactivado", active: false },
        { ...base, name: "otra marca", brand: "3M" },
        { ...base, name: "sin sku", sku: null },
        { ...base, name: "sin línea", webLine: " " },
      ],
      "USD",
      null,
    );
    expect(list.automotive.map((r) => r.name)).toEqual(["Kryon 05"]);
  });

  it("arquitectura va en su hoja y PPF con automotriz, ordenados por nombre", () => {
    const list = buildPriceList(
      [
        { ...base, name: "Kryon  15" },
        { ...base, name: "Silver 20", category: "ARCHITECTURAL" },
        { ...base, name: "Armor PPF", category: "PPF" },
        base,
      ],
      "USD",
      null,
    );
    expect(list.automotive.map((r) => r.name)).toEqual(["Armor PPF", "Kryon 05", "Kryon 15"]);
    expect(list.architectural.map((r) => r.name)).toEqual(["Silver 20"]);
  });

  it("ordena por tecnología: nanocerámica, nanocarbono, dyed y el resto", () => {
    const rows = buildPriceList(
      [
        { ...base, name: "a", technology: "Seguridad" },
        { ...base, name: "b", technology: "Dyed + Sputtering" },
        { ...base, name: "c", technology: "Nano Carbon" },
        { ...base, name: "d", technology: "Arq Nano ceramic + sputtering" },
        { ...base, name: "e", technology: "Dyed" },
      ],
      "USD",
      null,
    ).automotive;
    expect(rows.map((r) => [r.name, r.type])).toEqual([
      ["d", "Nanoceramic"],
      ["c", "Nanocarbon"],
      ["b", "Dyed"],
      ["e", "Dyed"],
      ["a", "Seguridad"],
    ]);
  });

  it("si la tecnología no dice el tipo, lo toma de la subcategoría", () => {
    expect(filmType({ technology: "Seguridad", subcategory: "NANOCERAMIC" }).type).toBe("Nanoceramic");
    expect(filmType({ technology: "Arquitectura Espejado", subcategory: null }).type).toBe("Espejado");
    expect(filmType({ technology: null, subcategory: "PREMIUM" }).type).toBeNull();
  });

  it("el promocional solo cuenta si rebaja el de lista", () => {
    const [a, b] = buildPriceList(
      [
        { ...base, name: "a", promoPriceUsd: "180", meterPriceUsd: "12" },
        { ...base, name: "b", promoPriceUsd: "250" },
      ],
      "USD",
      null,
    ).automotive;
    expect(a).toMatchObject({ width: 1.52, length: 30, list: 200, promo: 180, meter: 12 });
    expect(b).toMatchObject({ list: 200, promo: null, meter: null });
  });

  it("en pesos redondea a miles como la web, y sin cotización no arma nada", () => {
    expect(roundArs(200_600)).toBe(201_000);
    expect(roundArs(200_350)).toBe(200_000);
    expect(buildPriceList([base], "ARS", rate).automotive[0].list).toBe(331_000);
    expect(() => buildPriceList([base], "ARS", null)).toThrow();
  });

  it("avisa los precios editados para la web sin usarlos", () => {
    const list = buildPriceList([{ ...base, webPriceAuto: false, webPriceUsd: "150" }], "USD", null);
    expect(list.automotive[0].list).toBe(200);
    expect(list.customWebPrices).toEqual(["Kryon 05"]);
  });
});
