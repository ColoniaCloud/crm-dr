import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {}, prismaReal: {} }));

import { precioDelCorteArs, precioDelCorteVale } from "../corte-precio";

describe("precio de un corte", () => {
  it("son los pesos por metro, redondeados, por los metros", () => {
    // 12,5 USD × 1.234 = 15.425 → 15.425 por metro; × 3 m
    expect(precioDelCorteArs(12.5, 3, 1234)).toBe(15425 * 3);
  });
  it("redondea el metro y recién después multiplica (igual que la pantalla de ventas)", () => {
    // 10,3 USD × 1.001 = 10.310,3 → 10.310 por metro; × 4 = 41.240 (y no 41.241)
    expect(precioDelCorteArs(10.3, 4, 1001)).toBe(41240);
  });
  it("sin precio por metro o sin cotización no hay precio", () => {
    expect(precioDelCorteArs(null, 2, 1000)).toBeNull();
    expect(precioDelCorteArs(0, 2, 1000)).toBeNull();
    expect(precioDelCorteArs(5, 2, null)).toBeNull();
  });
  it("los metros son enteros desde 1", () => {
    expect(precioDelCorteArs(5, 0, 1000)).toBeNull();
    expect(precioDelCorteArs(5, 1.5, 1000)).toBeNull();
  });
  it("acepta el Decimal de Prisma", () => {
    expect(precioDelCorteArs({ toString: () => "8.00" }, 2, 1000)).toBe(16000);
  });
});

describe("el precio que manda el POS", () => {
  it("vale si coincide con alguna cotización de las últimas 24 horas", () => {
    expect(precioDelCorteVale(5, 3, 15000, [1000, 1100])).toBe(true); // 5 × 1.000 × 3
    expect(precioDelCorteVale(5, 3, 16500, [1000, 1100])).toBe(true); // 5 × 1.100 × 3
    expect(precioDelCorteVale(5, 3, 15750, [1000, 1100])).toBe(false); // de ninguna cotización
  });
  it("un 0 mandado a mano no vale", () => {
    expect(precioDelCorteVale(5, 3, 0, [1000])).toBe(false);
  });
  it("un producto que no se vende por metro no vale nunca", () => {
    expect(precioDelCorteVale(null, 3, 15000, [1000])).toBe(false);
  });
});
