/**
 * Sugerencias para la sección «Publicar en kristallfilm.com» del modal de
 * producto: cuando un campo de la web está vacío, se completa con lo que la
 * ficha general del producto ya dice (tonalidad, subcategoría, garantía).
 *
 * Es código puro (sin Prisma) porque lo usa el modal en el navegador. Solo
 * sugiere: el valor se guarda cuando el usuario aprieta Guardar, y nunca pisa
 * un campo que ya tiene algo.
 *
 * Lo que no se sugiere a propósito:
 * - El precio web: vacío ya significa «precio de venta + IVA, y lo sigue si
 *   cambia». Escribirlo lo dejaría fijo.
 * - La línea, la gama, UVR, IR y espesor: la ficha general no tiene de dónde
 *   sacarlos.
 */

export interface SuggestSource {
  category: string;
  subcategory: string | null;
  shade: string | null;
  /** La garantía guardada del producto (no los valores por defecto del formulario). */
  warrantyConfig: { installWarrantyMonths: number } | null;
}

export interface WebFieldsNow {
  vlt: string;
  technology: string;
  warrantyYears: string;
}

export type SuggestedField = keyof WebFieldsNow;

export interface WebSuggestion {
  value: string;
  /** De dónde salió, para mostrarlo junto al campo. */
  source: string;
}

/**
 * Subcategoría del CRM → tecnología como la nombra la web. Son los mismos
 * textos de la planilla (ver SUBCATEGORY_BY_TECHNOLOGY en web-catalog-import.ts).
 * PREMIUM, SOLAR, DECORATIVE y FROSTED no están: cada una corresponde a más de
 * una tecnología, y sugerir mal es peor que no sugerir.
 */
function technologyFor(category: string, subcategory: string | null): string | null {
  if (category === "PPF") return "TPU Self-healing";
  switch (subcategory) {
    case "NANOCERAMIC": return "Nano Ceramic";
    case "NANOCARBON": return "Nano Carbon";
    case "PPF": return "TPU Self-healing";
    case "SAFETY": return category === "ARCHITECTURAL" ? "Arquitectura Seguridad" : "Seguridad";
    default: return null;
  }
}

/** «05» → 5. Cualquier cosa que no sea un porcentaje entero no sugiere nada. */
function vltFromShade(shade: string | null): number | null {
  const s = shade?.trim();
  if (!s || !/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n >= 0 && n <= 100 ? n : null;
}

/** Meses de garantía de la instalación → años, solo si es un número entero de años. */
function yearsFromWarranty(config: SuggestSource["warrantyConfig"]): number | null {
  const months = config?.installWarrantyMonths;
  if (!months || months <= 0 || months % 12 !== 0) return null;
  return months / 12;
}

export function suggestWebFields(
  product: SuggestSource,
  now: WebFieldsNow,
): Partial<Record<SuggestedField, WebSuggestion>> {
  const out: Partial<Record<SuggestedField, WebSuggestion>> = {};

  if (!now.vlt.trim()) {
    const vlt = vltFromShade(product.shade);
    if (vlt != null) out.vlt = { value: String(vlt), source: "Tonalidad" };
  }
  if (!now.technology.trim()) {
    const tech = technologyFor(product.category, product.subcategory);
    if (tech) out.technology = { value: tech, source: "Subcategoría" };
  }
  if (!now.warrantyYears.trim()) {
    const years = yearsFromWarranty(product.warrantyConfig);
    if (years != null) out.warrantyYears = { value: String(years), source: "Garantía de instalación" };
  }
  return out;
}

/** Clave para comparar líneas: «Keram X», «KeramX» y «keram-x» son la misma. */
export function lineKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Si lo escrito es una línea que ya existe con otra escritura, la devuelve
 * (para ofrecer usarla). Si es exactamente igual o no se parece a ninguna, null.
 */
export function similarExistingLine(typed: string, lines: readonly string[]): string | null {
  const t = typed.trim();
  if (!t) return null;
  const key = lineKey(t);
  if (!key) return null;
  if (lines.includes(t)) return null;
  return lines.find((l) => lineKey(l) === key) ?? null;
}
