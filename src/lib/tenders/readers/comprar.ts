import {
  formAction,
  gridRows,
  labelText,
  pagerPages,
  postback,
  postbackTarget,
  tableById,
  textOf,
} from "@/lib/tenders/aspnet";
import { pause, type PortalSession, type PortalResponse } from "@/lib/tenders/http";
import { parseArDateTime } from "@/lib/tenders/dates";

/**
 * Lector de los portales hechos con COMPR.AR (el sistema de la ONC que usan la
 * Nación, CABA y varias provincias).
 *
 * Hay dos generaciones del sistema y cada una se lee distinto:
 *   - **"avanzado"** (Nación, CABA): tiene `BuscarAvanzado.aspx`, que busca por
 *     palabra en el nombre del proceso y devuelve procesos en cualquier estado,
 *     también los adjudicados y los dejados sin efecto. De ahí sale la historia.
 *   - **"próxima apertura"** (Mendoza, Río Negro): no expone el buscador sin
 *     login; lo público es la lista de procesos con apertura próxima. Se recorre
 *     entera y se filtra por palabra acá. Solo trae procesos abiertos.
 */

export type RawProcess = {
  processNumber: string;
  expediente: string | null;
  title: string;
  processType: string | null;
  openingAt: Date | null;
  statusRaw: string | null;
  buyer: string | null;
  buyerGroup: string | null;
  /** El postback que abre el detalle desde la página de resultados donde apareció. */
  detailTarget: string | null;
  /** La página de resultados de la que sale `detailTarget` (hace falta su VIEWSTATE para abrirlo). */
  page: PortalResponse;
};

export type ProcessDetail = {
  /** Link público y estable al proceso (VistaPreviaPliegoCiudadano.aspx?qs=…). */
  url: string;
  place: string | null;
  participants: number | null;
  offers: number | null;
  awards: { supplier: string; cuit: string | null; amount: number | null; currency: string | null; ocNumber: string | null }[];
};

const PAUSE_MS = 1_200;

const SEARCH_GRID = "GridListaPliegos";
const SEARCH_BUTTON = "ctl00$CPH1$btnListarPliegoAvanzado";
const NAME_FIELD = "ctl00$CPH1$txtNombrePliego";

/** Columnas de la grilla de BuscarAvanzado: Número, Expediente, Nombre, Tipo, Apertura, Estado, Unidad Ejecutora, SAF. */
function rowFromSearch(cells: string[], page: PortalResponse): RawProcess | null {
  if (cells.length < 8) return null;
  const processNumber = textOf(cells[0]);
  if (!processNumber) return null;
  return {
    processNumber,
    expediente: textOf(cells[1]) || null,
    title: textOf(cells[2]),
    processType: textOf(cells[3]) || null,
    openingAt: parseArDateTime(textOf(cells[4])),
    statusRaw: textOf(cells[5]) || null,
    buyer: textOf(cells[6]) || null,
    buyerGroup: textOf(cells[7]) || null,
    detailTarget: postbackTarget(cells[0]),
    page,
  };
}

/** Columnas de la lista de próxima apertura: Número, Nombre, Tipo, Apertura, Estado, Unidad Ejecutora, SAF. */
function rowFromUpcoming(cells: string[], page: PortalResponse): RawProcess | null {
  if (cells.length < 7) return null;
  const processNumber = textOf(cells[0]);
  if (!processNumber) return null;
  return {
    processNumber,
    expediente: null,
    title: textOf(cells[1]),
    processType: textOf(cells[2]) || null,
    openingAt: parseArDateTime(textOf(cells[3])),
    statusRaw: textOf(cells[4]) || null,
    buyer: textOf(cells[5]) || null,
    buyerGroup: textOf(cells[6]) || null,
    detailTarget: postbackTarget(cells[0]),
    page,
  };
}

function readGrid(page: PortalResponse, gridId: string, map: typeof rowFromSearch): { rows: RawProcess[]; pages: number[] } {
  const table = tableById(page.html, gridId);
  if (!table) return { rows: [], pages: [] };
  const rows = gridRows(table)
    .map((cells) => map(cells, page))
    .filter((r): r is RawProcess => r !== null);
  return { rows, pages: pagerPages(table) };
}

/** El nombre público del control de la grilla (`ctl00$CPH1$GridListaPliegos`) para paginar. */
function gridControl(html: string, gridId: string): string | null {
  const m = new RegExp(`__doPostBack\\(&#39;([^&]*${gridId})&#39;,&#39;Page\\$`).exec(html) ??
    new RegExp(`__doPostBack\\('([^']*${gridId})','Page\\$`).exec(html);
  return m ? m[1] : null;
}

/**
 * Busca `term` en el nombre de los procesos de un portal "avanzado".
 * Recorre hasta `maxPages` páginas de resultados (10 por página).
 */
export async function searchByName(
  session: PortalSession,
  searchUrl: string,
  term: string,
  maxPages = 3
): Promise<RawProcess[]> {
  const form = await session.get(searchUrl);
  if (form.status !== 200 || !form.html.includes("txtNombrePliego")) {
    throw new Error(`El buscador de ${new URL(searchUrl).host} no cargó (HTTP ${form.status})`);
  }
  await pause(PAUSE_MS);

  let page = await session.post(formAction(form.html, form.url), postback(form.html, SEARCH_BUTTON, { [NAME_FIELD]: term }));
  if (page.status !== 200) throw new Error(`La búsqueda de «${term}» devolvió HTTP ${page.status}`);

  const first = readGrid(page, SEARCH_GRID, rowFromSearch);
  const all = [...first.rows];
  const control = gridControl(page.html, SEARCH_GRID);
  const pages = first.pages.filter((p) => p > 1 && p <= maxPages);

  for (const n of pages) {
    if (!control) break;
    await pause(PAUSE_MS);
    page = await session.post(formAction(page.html, page.url), postback(page.html, control, { [NAME_FIELD]: term }, `Page$${n}`));
    if (page.status !== 200) break;
    all.push(...readGrid(page, SEARCH_GRID, rowFromSearch).rows);
  }
  return all;
}

const UPCOMING_GRID = "GridListaPliegosAperturaProxima";

/**
 * Recorre la lista pública de procesos con apertura próxima (portales de la
 * generación vieja). Devuelve todas las filas: el filtro por palabra lo hace
 * quien llama.
 */
export async function listUpcoming(session: PortalSession, listUrl: string, maxPages = 40): Promise<RawProcess[]> {
  let page = await session.get(listUrl);
  if (page.status !== 200) throw new Error(`La lista de ${new URL(listUrl).host} no cargó (HTTP ${page.status})`);
  if (!page.html.includes(UPCOMING_GRID)) {
    throw new Error(`${new URL(listUrl).host} no mostró la lista de próximas aperturas`);
  }

  const all: RawProcess[] = [];
  const seenPages = new Set<number>([1]);
  let current = readGrid(page, UPCOMING_GRID, rowFromUpcoming);
  all.push(...current.rows);

  // El paginador muestra de a 10 números ("1 2 … 10 …"): se va pidiendo la
  // siguiente que no se vio hasta que no haya más o se llegue al tope.
  for (let guard = 0; guard < maxPages; guard++) {
    const next = current.pages.find((p) => !seenPages.has(p));
    const control = gridControl(page.html, UPCOMING_GRID);
    if (!next || !control) break;
    seenPages.add(next);
    await pause(PAUSE_MS);
    page = await session.post(formAction(page.html, page.url), postback(page.html, control, {}, `Page$${next}`));
    if (page.status !== 200) break;
    current = readGrid(page, UPCOMING_GRID, rowFromUpcoming);
    if (!current.rows.length) break;
    all.push(...current.rows);
  }
  return all;
}

function toNumberAr(s: string): number | null {
  const clean = s.replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".");
  const n = Number(clean);
  return Number.isFinite(n) && clean !== "" ? n : null;
}

/**
 * Abre el detalle de un proceso de un portal "avanzado" volviéndolo a buscar.
 *
 * No se puede abrir desde la página de resultados donde apareció: COMPR.AR
 * recuerda en la sesión solo la *última* búsqueda, así que un clic sobre una
 * página vieja abre la fila de igual posición de otra búsqueda (pasó en la
 * primera prueba: dos procesos distintos con el mismo detalle). Se busca de
 * nuevo por el comienzo de su nombre (el campo "número de proceso" del
 * buscador no filtra: devuelve todo) y se abre enseguida. Además, el número
 * que muestra el detalle se compara con el pedido antes de aceptarlo.
 */
export async function fetchDetailFresh(
  session: PortalSession,
  searchUrl: string,
  process: { processNumber: string; title: string }
): Promise<ProcessDetail | null> {
  const form = await session.get(searchUrl);
  if (form.status !== 200 || !form.html.includes("txtNombrePliego")) return null;
  // El buscador compara el texto tal cual: con 60 caracteres del nombre sobra
  // para que quede una sola fila, sin cortar en la mitad de una palabra.
  const term = process.title.slice(0, 60).replace(/\s+\S*$/, "").trim() || process.title;
  await pause(PAUSE_MS);
  const page = await session.post(formAction(form.html, form.url), postback(form.html, SEARCH_BUTTON, { [NAME_FIELD]: term }));
  const row = readGrid(page, SEARCH_GRID, rowFromSearch).rows.find((r) => r.processNumber === process.processNumber);
  if (!row) return null;
  await pause(PAUSE_MS);
  return fetchDetail(session, row);
}

/** Abre el detalle desde la página de resultados recién pedida y lee lo que sirve. */
export async function fetchDetail(session: PortalSession, process: RawProcess): Promise<ProcessDetail | null> {
  if (!process.detailTarget) return null;
  const res = await session.post(formAction(process.page.html, process.page.url), postback(process.page.html, process.detailTarget));
  if (res.status !== 200 || !/VistaPrevia/i.test(res.url)) return null;
  const html = res.html;
  const shownNumber = labelText(html, "lblNumeroProceso");
  if (shownNumber && shownNumber !== process.processNumber) return null;

  const plain = textOf(html);
  const participants = plain.match(/Proveedores participantes:\s*(\d+)/i)?.[1];
  const offers = plain.match(/Ofertas confirmadas:\s*(\d+)/i)?.[1];

  // Tabla de órdenes de compra: Número, Proveedor, CUIT, Tipo, Estado, Fecha, Monto, Moneda.
  const awards: ProcessDetail["awards"] = [];
  const ocTable = tableById(html, "gvDetalleImputacion");
  if (ocTable) {
    for (const cells of gridRows(ocTable)) {
      if (cells.length < 8) continue;
      const supplier = textOf(cells[1]);
      if (!supplier) continue;
      awards.push({
        ocNumber: textOf(cells[0]) || null,
        supplier,
        cuit: textOf(cells[2]) || null,
        amount: toNumberAr(textOf(cells[6])),
        currency: textOf(cells[7]) || null,
      });
    }
  }

  return {
    url: res.url,
    place: labelText(html, "lblLugarRecepcionFisica") ?? labelText(html, "lblLugarApertura"),
    participants: participants ? Number(participants) : null,
    offers: offers ? Number(offers) : null,
    awards,
  };
}
