import { describe, expect, it } from "vitest";
import { lineKey, similarExistingLine, suggestWebFields, type SuggestSource } from "@/lib/web-catalog-suggest";

const vacio = { vlt: "", technology: "", warrantyYears: "" };
const producto = (p: Partial<SuggestSource>): SuggestSource => ({
  category: "AUTOMOTIVE", subcategory: null, shade: null, warrantyConfig: null, ...p,
});

describe("sugerencias para la sección web del producto", () => {
  it("toma el VLT de la tonalidad", () => {
    expect(suggestWebFields(producto({ shade: "05" }), vacio).vlt).toEqual({ value: "5", source: "Tonalidad" });
    expect(suggestWebFields(producto({ shade: "70" }), vacio).vlt?.value).toBe("70");
  });

  it("una tonalidad que no es un porcentaje no sugiere VLT", () => {
    expect(suggestWebFields(producto({ shade: "Espejado" }), vacio).vlt).toBeUndefined();
    expect(suggestWebFields(producto({ shade: "150" }), vacio).vlt).toBeUndefined();
    expect(suggestWebFields(producto({ shade: null }), vacio).vlt).toBeUndefined();
  });

  it("toma la tecnología de la subcategoría, con los textos de la web", () => {
    expect(suggestWebFields(producto({ subcategory: "NANOCERAMIC" }), vacio).technology?.value).toBe("Nano Ceramic");
    expect(suggestWebFields(producto({ subcategory: "NANOCARBON" }), vacio).technology?.value).toBe("Nano Carbon");
    expect(suggestWebFields(producto({ subcategory: "SAFETY" }), vacio).technology?.value).toBe("Seguridad");
    expect(
      suggestWebFields(producto({ category: "ARCHITECTURAL", subcategory: "SAFETY" }), vacio).technology?.value,
    ).toBe("Arquitectura Seguridad");
    expect(suggestWebFields(producto({ category: "PPF", subcategory: "GLOSS" }), vacio).technology?.value).toBe("TPU Self-healing");
  });

  it("las subcategorías ambiguas no sugieren tecnología", () => {
    for (const subcategory of ["PREMIUM", "SOLAR", "DECORATIVE", "FROSTED"]) {
      expect(suggestWebFields(producto({ subcategory }), vacio).technology).toBeUndefined();
    }
  });

  it("toma los años de la garantía de instalación, solo si son años enteros", () => {
    expect(suggestWebFields(producto({ warrantyConfig: { installWarrantyMonths: 120 } }), vacio).warrantyYears?.value).toBe("10");
    expect(suggestWebFields(producto({ warrantyConfig: { installWarrantyMonths: 18 } }), vacio).warrantyYears).toBeUndefined();
    expect(suggestWebFields(producto({ warrantyConfig: null }), vacio).warrantyYears).toBeUndefined();
  });

  it("nunca pisa un campo que ya tiene algo", () => {
    const s = suggestWebFields(
      producto({ shade: "05", subcategory: "NANOCERAMIC", warrantyConfig: { installWarrantyMonths: 120 } }),
      { vlt: "8", technology: "Dyed", warrantyYears: "5" },
    );
    expect(s).toEqual({});
  });
});

describe("líneas escritas de otra forma", () => {
  it("la clave ignora espacios, guiones, mayúsculas y acentos", () => {
    expect(lineKey("Keram X")).toBe(lineKey("KeramX"));
    expect(lineKey("keram-x")).toBe("keramx");
    expect(lineKey("Kórtex")).toBe("kortex");
  });

  it("ofrece la línea existente si se escribió distinto", () => {
    const lineas = ["Keram X", "Klass"];
    expect(similarExistingLine("KeramX", lineas)).toBe("Keram X");
    expect(similarExistingLine("klass ", lineas)).toBe("Klass");
  });

  it("no ofrece nada si es igual o si es nueva", () => {
    const lineas = ["Keram X", "Klass"];
    expect(similarExistingLine("Keram X", lineas)).toBeNull();
    expect(similarExistingLine("Kronos", lineas)).toBeNull();
    expect(similarExistingLine("", lineas)).toBeNull();
  });
});
