import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { webFinalPrice } from "../web-catalog";

describe("webFinalPrice", () => {
  it("sin precio web publica el de venta tal cual: ya incluye el IVA", () => {
    expect(webFinalPrice({ price: 312000, webPrice: null })).toBe(312000);
  });

  it("el precio web manda sobre el de venta", () => {
    expect(webFinalPrice({ price: 312000, webPrice: 299000 })).toBe(299000);
  });

  it("un precio en cero no se publica", () => {
    expect(webFinalPrice({ price: 0, webPrice: null })).toBeNull();
  });
});
