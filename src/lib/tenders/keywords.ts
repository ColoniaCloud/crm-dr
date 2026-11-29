/**
 * Qué palabras se buscan y cuáles descartan un proceso antes de gastar IA.
 *
 * Dos usos distintos:
 *   - `SEARCH_TERMS`: lo que se escribe en el buscador por nombre de COMPR.AR.
 *     El buscador compara el texto tal cual, así que van con y sin tilde.
 *   - `looksRelevant`: el filtro previo, sobre el nombre del proceso. Deja
 *     pasar todo lo que *podría* ser de láminas; la IA decide después. Es
 *     generoso a propósito: un falso positivo cuesta una fracción de centavo,
 *     uno negativo es una licitación perdida.
 */

export const SEARCH_TERMS = [
  "polarizado",
  "polarizados",
  "polarizacion",
  "polarización",
  "lamina",
  "lámina",
  "laminas",
  "láminas",
  "film",
  "pelicula",
  "película",
  "control solar",
  "esmerilado",
  "vinilo",
  "antivandalico",
  "antivandálico",
  "vidrios",
];

/** Términos que el buscador devuelve en cantidad y casi nunca son de láminas: se leen menos páginas. */
export const NOISY_TERMS = new Set(["vidrios", "film", "vinilo", "lamina", "lámina", "laminas", "láminas"]);

export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

const MAY_BE = [
  /polariz/,
  /\blamina/,
  /\bfilm/,
  /\bpelicula/,
  /control solar/,
  /esmerilad/,
  /\bvinil/,
  /antivandal/,
  /antiastill/,
  /\bploteo/,
  /\bvidrio/,
  /\bventan/,
  /\bcristal/,
  /\bvidriad/,
];

/** El nombre del proceso menciona algo que podría ser lámina para vidrio. */
export function looksRelevant(title: string, extraTerms: string[] = []): boolean {
  const t = normalize(title);
  if (MAY_BE.some((re) => re.test(t))) return true;
  return extraTerms.some((term) => term.trim() && t.includes(normalize(term.trim())));
}

/** Términos extra que cargó el usuario, limpios y sin repetidos. */
export function cleanExtraTerms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== "string") continue;
    const term = v.trim().slice(0, 60);
    const key = normalize(term);
    if (term.length < 3 || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out.slice(0, 20);
}
