import { AR_PROVINCES } from "@/lib/argentina-geo";

/**
 * Dónde se buscan licitaciones y con qué lector.
 *
 * Cada jurisdicción tiene su portal. Solo algunas tienen lector: un portal
 * entra a la lista de "con lector" cuando se probó que se puede leer desde el
 * servidor, sin navegador. Las demás figuran igual en la configuración, con el
 * link a su portal, para que se sepa qué falta y se pueda revisar a mano.
 *
 * Probado el 2026-11-28 y el 2026-12-05:
 *   - Nación (comprar.gob.ar): búsqueda por nombre, todos los estados, detalle con adjudicación.
 *   - Mendoza, OSEP, Río Negro y Salta (COMPR.AR de la generación vieja): solo
 *     la lista de próximas aperturas, sin historia.
 *   - Tucumán: buscador propio, abiertas y adjudicadas con monto.
 *   - Tierra del Fuego: WordPress, buscador sobre título y cuerpo.
 *   - Chubut y La Rioja: lista completa en una página.
 *   - Boletín Oficial de la Nación: Congreso, Poder Judicial, universidades y
 *     empresas del Estado, que no compran por COMPR.AR.
 *   - CABA redirige a la portada a todo pedido que no venga de un navegador.
 *   - Santa Fe, PBAC (Provincia de Buenos Aires) y la vista pública de Córdoba
 *     no responden fuera de Argentina (el VPS está en San Pablo).
 */

export type ReaderKind =
  /** BuscarAvanzado.aspx: busca por palabra, trae abiertos y resueltos. */
  | "comprar-busqueda"
  /** Lista de próximas aperturas: se recorre entera, trae solo abiertos. */
  | "comprar-proxima"
  /** compras.tucuman.gob.ar: buscador por palabra en tres listas (convocatoria, adjudicación, adjudicadas). */
  | "tucuman"
  /** Portal hecho con WordPress: `/wp-json/wp/v2/posts?search=`. */
  | "wordpress"
  /** licitaciones.chubut.gov.ar: una tabla con todo lo publicado. */
  | "chubut"
  /** compras.larioja.gob.ar: los avisos vigentes. */
  | "larioja"
  /** Tercera sección del Boletín Oficial de la Nación. */
  | "boletin";

/** Qué trae cada lector, para mostrarlo en la configuración. */
export const READER_SCOPE: Record<ReaderKind, "all" | "upcoming"> = {
  "comprar-busqueda": "all",
  "comprar-proxima": "upcoming",
  tucuman: "all",
  wordpress: "all",
  chubut: "all",
  larioja: "upcoming",
  boletin: "all",
};

export type Jurisdiction = {
  code: string;
  name: string;
  /** Provincia de lo que se encuentra ahí; null si es nacional (la ubica la IA). */
  province: string | null;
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

const OUTSIDE_AR = "No responde a pedidos desde fuera de Argentina y el servidor del CRM está en San Pablo. Se revisa a mano.";
const UPCOMING_ONLY = "Solo procesos con apertura próxima: el portal no muestra los resueltos sin iniciar sesión.";

const PORTALS: Record<string, Pick<Jurisdiction, "portalUrl" | "reader" | "note">> = {
  BA: { portalUrl: "https://pbac.cgp.gba.gov.ar/", reader: null, note: OUTSIDE_AR },
  CABA: {
    portalUrl: "https://www.buenosairescompras.gob.ar/",
    reader: null,
    note: "Buenos Aires Compras manda a la portada todo pedido que no venga de un navegador. Sin lector por ahora.",
  },
  CBA: { portalUrl: "https://compraspublicas.cba.gov.ar/cotizaciones/", reader: null, note: OUTSIDE_AR },
  SF: { portalUrl: "https://www.santafe.gov.ar/index.php/guia/portal_compras", reader: null, note: OUTSIDE_AR },
  MZA: {
    portalUrl: "https://comprar.mendoza.gov.ar/",
    reader: { kind: "comprar-proxima", url: "https://comprar.mendoza.gov.ar/Compras.aspx?qs=W1HXHGHtH10=" },
    note: UPCOMING_ONLY,
  },
  RN: {
    portalUrl: "https://comprar.rionegro.gov.ar/",
    reader: { kind: "comprar-proxima", url: "https://comprar.rionegro.gov.ar/Compras.aspx?qs=W1HXHGHtH10=" },
    note: UPCOMING_ONLY,
  },
  SAL: {
    portalUrl: "https://saltacompra.gob.ar/",
    reader: { kind: "comprar-proxima", url: "https://saltacompra.gob.ar/Compras.aspx?qs=W1HXHGHtH10=" },
    note: `Salta Compra. ${UPCOMING_ONLY}`,
  },
  TUC: {
    portalUrl: "https://compras.tucuman.gob.ar/",
    reader: { kind: "tucuman", url: "https://compras.tucuman.gob.ar/ver_llamados_compras_avanzado.php" },
    note: "Trae en convocatoria, en adjudicación y adjudicadas, con proveedor y monto.",
  },
  TDF: {
    portalUrl: "https://compras.tierradelfuego.gob.ar/",
    reader: { kind: "wordpress", url: "https://compras.tierradelfuego.gob.ar/" },
    note: "Busca en el título y el texto de cada publicación: llamados, preadjudicaciones y adjudicaciones.",
  },
  CHU: {
    portalUrl: "https://licitaciones.chubut.gov.ar/",
    reader: { kind: "chubut", url: "https://licitaciones.chubut.gov.ar/" },
    note: "Lista de todo lo publicado; la apertura se lee del detalle. No muestra adjudicaciones.",
  },
  LR: {
    portalUrl: "https://compras.larioja.gob.ar/",
    reader: { kind: "larioja", url: "https://compras.larioja.gob.ar/avisos_gestion.php" },
    note: "Solo avisos vigentes (con fecha de caducidad).",
  },
  ER: { portalUrl: "https://www.entrerios.gov.ar/minplan/contrataciones", reader: null, note: "Solo publica obras del Ministerio de Planeamiento." },
  NQN: { portalUrl: null, reader: null, note: "Compra por Co.Di.NEU, sin vista pública encontrada." },
  SC: { portalUrl: "https://compras.santacruz.gob.ar/", reader: null, note: "El portal estaba en mantenimiento en la prueba." },
};

/** Fuentes que no son el portal de una provincia: se eligen igual que una jurisdicción. */
const EXTRA_SOURCES: Jurisdiction[] = [
  {
    code: "BORA",
    name: "Boletín Oficial de la Nación (contrataciones)",
    province: null,
    portalUrl: "https://www.boletinoficial.gob.ar/seccion/tercera",
    reader: { kind: "boletin", url: "https://www.boletinoficial.gob.ar/" },
    note: "Congreso, Poder Judicial, universidades y empresas del Estado que no compran por COMPR.AR. Busca en el texto completo de los avisos de los últimos cuatro meses (lo publicado hace más de un mes y medio se da por cerrado).",
  },
  {
    code: "MZA-OSEP",
    name: "Mendoza — OSEP (obra social provincial)",
    province: "Mendoza",
    portalUrl: "https://comprarosep.mendoza.gov.ar/",
    reader: { kind: "comprar-proxima", url: "https://comprarosep.mendoza.gov.ar/Compras.aspx?qs=W1HXHGHtH10=" },
    note: UPCOMING_ONLY,
  },
];

export const JURISDICTIONS: Jurisdiction[] = [
  {
    code: NACION,
    name: "Organismos nacionales (COMPR.AR)",
    province: null,
    portalUrl: "https://comprar.gob.ar/",
    reader: { kind: "comprar-busqueda", url: "https://comprar.gob.ar/BuscarAvanzado.aspx" },
    note: "Ministerios, fuerzas armadas y de seguridad, ANSES, PAMI, ARCA, hospitales y museos nacionales, en cualquier provincia. Trae abiertas y resueltas.",
  },
  EXTRA_SOURCES[0],
  ...AR_PROVINCES.flatMap((name): Jurisdiction[] => {
    const code = PROVINCE_CODES[name];
    const portal = PORTALS[code] ?? { portalUrl: null, reader: null };
    const own: Jurisdiction = { code, name, province: name, ...portal };
    return [own, ...EXTRA_SOURCES.slice(1).filter((x) => x.province === name)];
  }),
];

/**
 * Portales de llamados privados. Ninguno es abierto: piden cuenta y la mayoría
 * es pago, así que no tienen lector. Se muestran en la configuración para
 * revisarlos a mano (decisión del 2026-12-05).
 */
export const PRIVATE_PORTALS: { name: string; url: string; note: string }[] = [
  { name: "Licite", url: "https://licite.com.ar/", note: "Licitaciones privadas entre empresas. Requiere registro." },
  { name: "eService", url: "https://www.eservice.com.ar/", note: "Licitaciones de grandes empresas para proveedores verificados." },
  { name: "Licit.ar", url: "https://licit.ar/", note: "Agrega públicas; los planes pagos suman empresas privadas y bancos." },
  { name: "CotizarObra", url: "http://www.cotizarobra.com/empresas", note: "Pedidos de cotización de constructoras y estudios de arquitectura (Rosario y zona)." },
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
