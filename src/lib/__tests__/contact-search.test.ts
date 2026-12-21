import { describe, expect, it } from "vitest";
import { contactSearchConditions, leadNumberOf, searchTerms } from "@/lib/contact-search";

/** Los campos de un `OR` de una palabra, como lista de claves (para no atar los tests al detalle de cada condición). */
const fieldsOf = (condition: unknown): string[] =>
  ((condition as { OR: Record<string, unknown>[] }).OR ?? []).map((f) => Object.keys(f)[0]);

describe("searchTerms", () => {
  it("parte por espacios y descarta vacíos", () => {
    expect(searchTerms("  Juan   Perez ")).toEqual(["Juan", "Perez"]);
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms(null)).toEqual([]);
    expect(searchTerms(undefined)).toEqual([]);
  });

  it("pone un tope de palabras", () => {
    expect(searchTerms("a b c d e f g h")).toHaveLength(6);
  });
});

describe("leadNumberOf", () => {
  it("lee el código que muestra la lista", () => {
    expect(leadNumberOf("L-3888")).toBe(3888);
    expect(leadNumberOf("c-0012")).toBe(12);
    expect(leadNumberOf("L12")).toBe(12);
  });

  it("un número suelto corto es parte de un teléfono, no un código", () => {
    expect(leadNumberOf("11")).toBeNull();
    expect(leadNumberOf("3888")).toBe(3888);
  });

  it("no inventa códigos de texto ni de números gigantes", () => {
    expect(leadNumberOf("Lima")).toBeNull();
    expect(leadNumberOf("12345678901")).toBeNull();
  });
});

describe("contactSearchConditions", () => {
  it("una condición por palabra: así «Juan Perez» encuentra nombre y apellido por separado", () => {
    const conditions = contactSearchConditions("Juan Perez");
    expect(conditions).toHaveLength(2);
    expect(conditions[0]).toEqual({ OR: expect.arrayContaining([{ firstName: { contains: "Juan" } }]) });
    expect(conditions[1]).toEqual({ OR: expect.arrayContaining([{ lastName: { contains: "Perez" } }]) });
  });

  it("sin texto no agrega condiciones", () => {
    expect(contactSearchConditions("   ")).toEqual([]);
  });

  it("el código de la lista busca por número de ficha", () => {
    const [condition] = contactSearchConditions("L-3888");
    expect(condition).toEqual({ OR: expect.arrayContaining([{ leadNumber: 3888 }]) });
    // Y no arrastra a los teléfonos que contengan esos dígitos.
    expect(fieldsOf(condition)).not.toContain("phoneE164");
  });

  it("un teléfono escrito sin formato también se busca contra el normalizado", () => {
    const [condition] = contactSearchConditions("1144445555");
    expect(condition).toEqual({ OR: expect.arrayContaining([{ phoneE164: { contains: "1144445555" } }]) });
  });

  it("el id interno solo coincide completo, no por fragmento", () => {
    const [condition] = contactSearchConditions("ab");
    expect(condition).toEqual({ OR: expect.arrayContaining([{ id: "ab" }]) });
    expect(JSON.stringify(condition)).not.toContain('"id":{"contains"');
  });
});
