import { describe, expect, it, vi } from "vitest";

// web-order-lead.ts importa la base y los avisos: acá solo se prueban las piezas puras.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/notifications", () => ({ escapeHtml: (v: string) => v, notifyAdmins: vi.fn() }));
vi.mock("@/lib/whatsapp/contact-link", () => ({ findContactsByPhone: vi.fn() }));

import { buildOrderNote, splitName, totalRollos, UMBRAL_DISTRIBUIDOR_ROLLOS } from "@/lib/web-order-lead";

const base = {
  name: "Juan Pérez",
  email: "juan@ejemplo.com",
  whatsapp: "11 5555-1234",
  address: "Av. Siempreviva 742, CABA",
  wantsDistributorCall: false,
};

describe("pedidos desde la web", () => {
  it("el umbral de distribuidor es de 10 rollos", () => {
    expect(UMBRAL_DISTRIBUIDOR_ROLLOS).toBe(10);
  });

  it("suma los rollos de todas las líneas", () => {
    expect(totalRollos([{ quantity: 4 }, { quantity: 7 }])).toBe(11);
  });

  it("separa el nombre completo en nombre y apellido", () => {
    expect(splitName("Juan Pérez")).toEqual({ firstName: "Juan", lastName: "Pérez" });
    expect(splitName("  María  de los Ángeles Gómez ")).toEqual({ firstName: "María", lastName: "de los Ángeles Gómez" });
    expect(splitName("Cher")).toEqual({ firstName: "Cher", lastName: "" });
  });

  it("la nota lista los productos, el total y la dirección", () => {
    const nota = buildOrderNote(
      { ...base, items: [{ nombre: "Klass 5", codigo: "KLS05", quantity: 1 }, { nombre: "Ceramic 40", codigo: "C40", quantity: 3 }] },
      false,
      new Date("2026-12-09T10:20:00Z")
    );
    expect(nota).toContain("[Pedido desde kristallfilm.com — 2026-12-09 10:20 UTC]");
    expect(nota).toContain("• Klass 5 (KLS05) × 1 rollo");
    expect(nota).toContain("• Ceramic 40 (C40) × 3 rollos");
    expect(nota).toContain("Total: 4 rollos");
    expect(nota).toContain("Dirección: Av. Siempreviva 742, CABA");
    expect(nota).not.toContain("operador");
  });

  it("la nota deja constancia si pidió que lo llame un operador", () => {
    const nota = buildOrderNote({ ...base, items: [{ nombre: "Klass 5", codigo: "KLS05", quantity: 12 }] }, true);
    expect(nota).toContain("llame un operador");
  });
});
