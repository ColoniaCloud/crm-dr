import { AR_PROVINCES } from "@/lib/argentina-geo";

/**
 * Dónde se buscan licitaciones y con qué lector.
 *
 * Cada jurisdicción tiene su portal. Solo algunas tienen lector: un portal
 * entra a la lista de "con lector" cuando se probó que se puede leer desde el
 * servidor, sin navegador. Las demás figuran igual en la configuración, con el
 * link a su portal, para que se sepa qué falta y se pueda revisar a mano.
 *
 * Probado el 2026-11-28:
 *   - Nación (comprar.gob.ar): búsqueda por nombre, todos los estados, detalle con adjudicación.
 *   - Mendoza y Río Negro (COMPR.AR de la generación vieja): solo la lista de
 *     próximas aperturas, sin historia.
 *   - CABA (buenosairescompras.gob.ar): redirige a la portada a todo pedido que
 *     no venga de un navegador. Sin lector por ahora.
 */

export type ReaderKind =
  /** BuscarAvanzado.aspx: busca por palabra, trae abiertos y resueltos. */
  | "comprar-busqueda"
  /** Lista de próximas aperturas: se recorre entera, trae solo abiertos. */
  | "comprar-proxima";

export type Jurisdiction = {
  code: string;
  name: string;
  /** Portal público de compras, para revisar a mano o abrir desde la pantalla. */
  portalUrl: string | null;
  reader: { kind: ReaderKind; url: string } | null;
  /** Por qué no tiene lector, o qué cubre el que tiene. */
  note?: string;
};

export const NACION = "NACION";

const PROVINCE_CODES: Record<string, string> = {
  "Buenos Aires": "BA",
  CABA: "CABA",
  Catamarca: "CAT",
  Chaco: "CHA",
  Chubut: "CHU",
  Córdoba: "CBA",
  Corrientes: "COR",
  "Entre Ríos": "ER",
  Formosa: "FOR",
  Jujuy: "JUJ",
  "La Pampa": "LP",
  "La Rioja": "LR",
  Mendoza: "MZA",
  Misiones: "MIS",
  Neuquén: "NQN",
  "Río Negro": "RN",
  Salta: "SAL",
  "San Juan": "SJ",
  "San Luis": "SL",
  "Santa Cruz": "SC",
  "Santa Fe": "SF",
  "Santiago del Estero": "SE",
  "Tierra del Fuego": "TDF",
  Tucumán: "TUC",
};

const PORTALS: Record<string, Pick<Jurisdiction, "portalUrl" | "reader" | "note">> = {
  BA: {
    portalUrl: "https://pbac.cgp.gba.gov.ar/",
    reader: null,
    note: "PBAC no abrió desde el servidor en la prueba. Sin lector por ahora.",
  },
  CABA: {
    portalUrl: "https://www.buenosairescompras.gob.ar/",
    reader: null,
    note: "Buenos Aires Compras manda a la portada todo pedido que no venga de un navegador. Sin lector por ahora.",
  },
  CBA: { portalUrl: "https://compraspublicas.cba.gov.ar/", reader: null },
  SF: { portalUrl: "https://www.santafe.gov.ar/index.php/guia/portal_compras", reader: null },
  MZA: {
    portalUrl: "https://comprar.mendoza.gov.ar/",
    reader: { kind: "comprar-proxima", url: "https://comprar.mendoza.gov.ar/Compras.aspx?qs=W1HXHGHtH10=" },
    note: "Solo procesos con apertura próxima: el portal no muestra los resueltos sin iniciar sesión.",
  },
  RN: {
    portalUrl: "https://comprar.rionegro.gov.ar/",
    reader: { kind: "comprar-proxima", url: "https://comprar.rionegro.gov.ar/Compras.aspx?qs=W1HXHGHtH10=" },
    note: "Solo procesos con apertura próxima: el portal no muestra los resueltos sin iniciar sesión.",
  },
};

export const JURISDICTIONS: Jurisdiction[] = [
  {
    code: NACION,
    name: "Organismos nacionales (COMPR.AR)",
    portalUrl: "https://comprar.gob.ar/",
    reader: { kind: "comprar-busqueda", url: "https://comprar.gob.ar/BuscarAvanzado.aspx" },
    note: "Ministerios, fuerzas armadas y de seguridad, ANSES, PAMI, ARCA, hospitales y museos nacionales, en cualquier provincia. Trae abiertas y resueltas.",
  },
  ...AR_PROVINCES.map((name) => {
    const code = PROVINCE_CODES[name];
    const portal = PORTALS[code] ?? { portalUrl: null, reader: null };
    return { code, name, ...portal };
  }),
];

const BY_CODE = new Map(JURISDICTIONS.map((j) => [j.code, j]));

export function jurisdictionByCode(code: string): Jurisdiction | undefined {
  return BY_CODE.get(code);
}

export function provinceCode(name: string | null | undefined): string | null {
  return name ? PROVINCE_CODES[name] ?? null : null;
}

/** Lo que se busca si nadie tocó la configuración: todo lo que tiene lector. */
export const DEFAULT_JURISDICTIONS = JURISDICTIONS.filter((j) => j.reader).map((j) => j.code);

/** Filtra una lista guardada a códigos que existen. */
export function cleanJurisdictions(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_JURISDICTIONS];
  return value.filter((c): c is string => typeof c === "string" && BY_CODE.has(c));
}
