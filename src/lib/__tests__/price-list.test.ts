import { describe, expect, it } from "vitest";
import { buildPriceList, filmType, roundArs, type PriceListProduct } from "@/lib/price-list";
import { buildPriceListPdf } from "@/lib/price-list-pdf";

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
  vlt: 5,
  uvr: 99,
  ir: 85,
  thicknessValue: "2",
  thicknessUnit: "ply",
  warrantyYears: 10,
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

  it("arquitectura va en su hoja y PPF con automotriz al final, ordenados por nombre", () => {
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
    expect(list.automotive.map((r) => r.name)).toEqual(["Kryon 05", "Kryon 15", "Armor PPF"]);
    expect(list.architectural.map((r) => r.name)).toEqual(["Silver 20"]);
  });

  it("ordena del más barato al más caro: el resto, dyed, nanocarbono, nanocerámica, seguridad y PPF", () => {
    const rows = buildPriceList(
      [
        { ...base, name: "ppf", category: "PPF", technology: "TPU Self-healing" },
        { ...base, name: "a", technology: "Seguridad", webLine: "Kypton" },
        { ...base, name: "z", technology: "Espejado" },
        { ...base, name: "d", technology: "Arq Nano ceramic + sputtering" },
        { ...base, name: "c", technology: "Nano Carbon" },
        { ...base, name: "b", technology: "Dyed + Sputtering" },
        { ...base, name: "e", technology: "Dyed" },
      ],
      "USD",
      null,
    ).automotive;
    expect(rows.map((r) => [r.name, r.type])).toEqual([
      ["z", "Espejado"],
      ["b", "Dyed + Sputtering"],
      ["e", "Dyed"],
      ["c", "Nanocarbon"],
      ["d", "Nanoceramic"],
      ["a", "Nanoceramic Seguridad"],
      ["ppf", "TPU Self-healing"],
    ]);
  });

  it("Automotriz va por línea: Klass, Kron, Kryon, Kore, Karbon, Keramx, Krypton y el PPF al final de todo", () => {
    const named = (name: string, webLine: string, extra: Partial<PriceListProduct> = {}) => ({
      ...base, name, webLine, ...extra,
    });
    const rows = buildPriceList(
      [
        named("PPF Armor", "Armor", { category: "PPF", technology: "TPU Self-healing" }),
        named("Krypton 70", "Krypton", { technology: "Seguridad" }),
        named("Kypton 50", "Kypton", { technology: "Seguridad" }),
        named("Keramx 35", "Keramx"),
        named("Karbon 05", "Karbon"),
        named("Kore 15", "Kore", { technology: "Dyed + Sputtering" }),
        named("Kore 05", "Kore", { technology: "Dyed + Sputtering" }),
        named("Kryon 15", "Kryon"),
        named("Kron 20", "Kron"),
        named("Klass 35", "Klass"),
        named("Zeta 10", "Zeta"),
      ],
      "USD",
      null,
    ).automotive;
    expect(rows.map((r) => r.name)).toEqual([
      "Klass 35", "Kron 20", "Kryon 15", "Kore 05", "Kore 15", "Karbon 05", "Keramx 35",
      "Krypton 70", "Kypton 50", "Zeta 10", "PPF Armor",
    ]);
  });

  it("si la tecnología no dice el tipo, lo toma de la subcategoría", () => {
    expect(filmType({ technology: "Brillante", subcategory: "NANOCERAMIC" }).type).toBe("Nanoceramic");
    expect(filmType({ technology: "Seguridad", subcategory: "NANOCERAMIC" }).type).toBe("Nanoceramic Seguridad");
    expect(filmType({ technology: "Arquitectura Espejado", subcategory: null }).type).toBe("Espejado");
    expect(filmType({ technology: "Arquitectura Seguridad", subcategory: null }).type).toBe("Seguridad");
    expect(filmType({ technology: null, subcategory: "PREMIUM" }).type).toBeNull();
  });

  it("arquitectura se ordena por lo que se paga, del más barato al más caro", () => {
    const arq = { ...base, category: "ARCHITECTURAL" };
    const rows = buildPriceList(
      [
        { ...arq, name: "caro", listPriceUsd: "500" },
        { ...arq, name: "con promo", listPriceUsd: "600", promoPriceUsd: "150" },
        { ...arq, name: "sin precio", listPriceUsd: null },
        { ...arq, name: "medio", listPriceUsd: "300" },
        { ...arq, name: "medio b", listPriceUsd: "300" },
      ],
      "USD",
      null,
    ).architectural;
    expect(rows.map((r) => r.name)).toEqual(["con promo", "medio", "medio b", "caro", "sin precio"]);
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
    expect(a).toMatchObject({
      width: 1.52, length: 30, vlt: 5, uvr: 99, ir: 85, thickness: "2Ply", warrantyYears: 10,
      list: 200, promo: 180, meter: 12,
    });
    expect(b).toMatchObject({ list: 200, promo: null, meter: null });
  });

  it("incluye la unidad del espesor y deja vacíos los datos técnicos faltantes", () => {
    const rows = buildPriceList([
      { ...base, name: "mil", thicknessValue: "1.5", thicknessUnit: "mil" },
      {
        ...base, name: "sin datos", vlt: null, uvr: null, ir: null, thicknessValue: null,
        thicknessUnit: null, warrantyYears: null,
      },
      { ...base, name: "cero", vlt: 0, uvr: 0, ir: 0, warrantyYears: 0 },
    ], "USD", null).automotive;
    const mil = rows.find((row) => row.name === "mil")!;
    const missing = rows.find((row) => row.name === "sin datos")!;
    const zero = rows.find((row) => row.name === "cero")!;

    expect(mil.thickness).toBe("1,5mil");
    const micrones = buildPriceList([{ ...base, name: "micrones", thicknessValue: "25", thicknessUnit: "micrones" }], "USD", null).automotive[0];
    expect(micrones.thickness).toBe("25 micrones");
    expect(missing).toMatchObject({ vlt: null, uvr: null, ir: null, thickness: null, warrantyYears: null });
    expect(zero).toMatchObject({ vlt: 0, uvr: 0, ir: 0, warrantyYears: 0 });
    expect(buildPriceList([base], "USD", null).automotive[0].thickness).toBe("2Ply");
  });

  it("genera el PDF con los nuevos campos técnicos", () => {
    const list = buildPriceList([base], "USD", null);
    expect(buildPriceListPdf(list, new Date("2026-12-15T12:00:00Z")).subarray(0, 4).toString()).toBe("%PDF");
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
