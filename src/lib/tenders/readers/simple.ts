import { textOf } from "@/lib/tenders/aspnet";
import { pause, type PortalSession } from "@/lib/tenders/http";
import { parseArDateTime } from "@/lib/tenders/dates";
import type { FoundProcess } from "@/lib/tenders/readers/types";

/**
 * Lectores de portales que publican todo en una sola página y sin buscador
 * útil: se lee la lista entera y el filtro de palabras se hace acá (Chubut, La
 * Rioja). Y el del Boletín Oficial de la Nación, que sí tiene buscador.
 */

const PAUSE_MS = 1_200;
const DAY_MS = 86_400_000;

const MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6,
  julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

/**
 * La fecha de apertura escrita en un texto libre: "Fecha y hora de apertura: 4
 * de Abril de 2023, a las 12 horas", "Apertura: 12/12/2026 10:00 hs.", etc.
 */
export function openingFromText(text: string): Date | null {
  const t = text.normalize("NFD").replace(/[̀-ͯ]/g, "");
  const i = t.search(/apertura/i);
  if (i < 0) return null;
  const tail = t.slice(i, i + 400);
  const numeric = tail.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[^0-9]{1,15}(\d{1,2})[:.](\d{2}))?/);
  const written = tail.match(/(\d{1,2})\s+de\s+([a-z]+)\s+(?:de(?:l)?\s+)?(\d{4})(?:[^0-9]{1,20}(\d{1,2})(?:[:.](\d{2}))?\s*(?:h|hs|horas))?/i);
  const pick = (d: string, mo: number, y: string, h?: string, mi?: string) =>
    parseArDateTime(`${d}/${mo}/${y.length === 2 ? `20${y}` : y}${h ? ` ${h}:${mi ?? "00"}` : ""}`);
  const a = numeric ? pick(numeric[1], Number(numeric[2]), numeric[3], numeric[4], numeric[5]) : null;
  const b = written && MONTHS[written[2].toLowerCase()] ? pick(written[1], MONTHS[written[2].toLowerCase()], written[3], written[4], written[5]) : null;
  // Si están las dos formas, gana la que aparece primero después de "apertura".
  if (a && b) return tail.indexOf(numeric![0]) <= tail.indexOf(written![0]) ? a : b;
  return a ?? b;
}

// ─── Chubut ──────────────────────────────────────────────────────────────────

/**
 * licitaciones.chubut.gov.ar: la portada trae la tabla con todas las
 * licitaciones publicadas (id, fecha de publicación, número, objeto, organismo).
 * La fecha de apertura está en el texto del detalle.
 */
export async function listChubut(session: PortalSession, url: string, since: Date): Promise<FoundProcess[]> {
  const res = await session.get(url);
  if (res.status !== 200) throw new Error(`licitaciones.chubut.gov.ar respondió ${res.status}`);
  const out: FoundProcess[] = [];
  for (const m of res.html.matchAll(/<tr data-entry-id="(\d+)">([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => textOf(c[1]));
    // [selección, id, fecha, número, objeto, organismo, botón]
    if (cells.length < 6) continue;
    const published = parseArDateTime(cells[2]);
    if (published && published < since) continue;
    const number = cells[3] || `Licitación ${m[1]}`;
    const old = published && Date.now() - published.getTime() > 45 * DAY_MS;
    out.push({
      processNumber: `${number} (${m[1]})`.slice(0, 120),
      expediente: null,
      title: cells[4] || number,
      processType: number.match(/^(.*?)\s*N[°º]/i)?.[1] ?? null,
      openingAt: null,
      // Sin la fecha de apertura (está en el detalle), lo publicado hace más de
      // un mes y medio se da por cerrado.
      statusRaw: old ? "Cerrada (publicada hace más de 45 días)" : "Publicada",
      buyer: cells[5] || null,
      buyerGroup: null,
      url: `https://licitaciones.chubut.gov.ar/licitacion/${m[1]}`,
    });
  }
  return out;
}

/** El detalle de una licitación de Chubut: la fecha de apertura sale del texto. */
export async function chubutDetail(session: PortalSession, url: string): Promise<Partial<FoundProcess>> {
  const res = await session.get(url);
  await pause(PAUSE_MS);
  if (res.status !== 200) return {};
  const text = textOf(res.html.replace(/<script[\s\S]*?<\/script>/gi, " "));
  const openingAt = openingFromText(text);
  return openingAt ? { openingAt, statusRaw: "Publicada" } : {};
}

// ─── La Rioja ────────────────────────────────────────────────────────────────

const LR_PROCEDURES: Record<string, string> = {
  proced_cont_dir: "Contratación directa",
  proced_lic_pub: "Licitación pública",
  proced_lic_priv: "Licitación privada",
  proced_conc_prec: "Concurso de precios",
};

/**
 * compras.larioja.gob.ar/avisos_gestion.php: los avisos vigentes (organismo,
 * objeto, procedimiento, fecha de caducidad). Solo abiertos.
 */
export async function listLaRioja(session: PortalSession, url: string): Promise<FoundProcess[]> {
  const res = await session.get(url);
  if (res.status !== 200) throw new Error(`compras.larioja.gob.ar respondió ${res.status}`);
  const out: FoundProcess[] = [];
  for (const m of res.html.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const row = m[1];
    const id = row.match(/xxx2=(\d+)/)?.[1];
    if (!id) continue;
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    if (cells.length < 5) continue;
    const img = cells[2].match(/img\/(proced_[a-z_]+)\.gif/i)?.[1];
    const deadline = textOf(cells[4]).match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
    out.push({
      processNumber: `Aviso ${id}`,
      expediente: null,
      title: textOf(cells[1]),
      processType: (img && LR_PROCEDURES[img]) ?? null,
      openingAt: deadline ? parseArDateTime(`${deadline[1]}/${deadline[2]}/${deadline[3]} ${deadline[4]}:${deadline[5]}`) : null,
      statusRaw: "Vigente",
      buyer: textOf(cells[0]) || null,
      buyerGroup: null,
      url: `https://compras.larioja.gob.ar/prov_aviso_anexo4_detalle.php?xxx2=${id}`,
    });
  }
  return out;
}

// ─── Boletín Oficial de la Nación ───────────────────────────────────────────

const BO_BASE = "https://www.boletinoficial.gob.ar";

function boDate(d: Date): string {
  const ar = new Date(d.getTime() - 3 * 60 * 60 * 1000);
  return `${String(ar.getUTCDate()).padStart(2, "0")}/${String(ar.getUTCMonth() + 1).padStart(2, "0")}/${ar.getUTCFullYear()}`;
}

/**
 * Tercera sección (contrataciones) del Boletín Oficial: avisos del Congreso, el
 * Poder Judicial, universidades y empresas del Estado, que no compran por
 * COMPR.AR. El buscador mira el texto completo del aviso. El estado y la
 * apertura están en el cuerpo: se leen del detalle.
 */
export async function searchBoletin(session: PortalSession, term: string, since: Date): Promise<FoundProcess[]> {
  const out: FoundProcess[] = [];
  for (let page = 1; page <= 3; page++) {
    const params = {
      busquedaRubro: false,
      hayMasResultadosBusqueda: true,
      ejecutandoLlamadaAsincronicaBusqueda: false,
      ultimaSeccion: "",
      filtroPorRubrosSeccion: false,
      filtroPorRubroBusqueda: false,
      filtroPorSeccionBusqueda: false,
      busquedaOriginal: page === 1,
      ordenamientoSegunda: false,
      seccionesOriginales: [3],
      ultimoItemExterno: null,
      ultimoItemInterno: null,
      texto: term,
      rubros: [],
      nroNorma: "",
      anioNorma: "",
      denominacion: "",
      tipoContratacion: "",
      anioContratacion: "",
      nroContratacion: "",
      fechaDesde: boDate(since),
      fechaHasta: boDate(new Date()),
      todasLasPalabras: true,
      comienzaDenominacion: true,
      seccion: [3],
      tipoBusqueda: "Avanzada",
      numeroPagina: page,
      ultimoRubro: "",
    };
    const res = await session.post(
      `${BO_BASE}/busquedaAvanzada/realizarBusqueda`,
      new URLSearchParams({ params: JSON.stringify(params), array_volver: "[]" }),
      { "X-Requested-With": "XMLHttpRequest", Accept: "application/json" }
    );
    await pause(PAUSE_MS);
    if (res.status !== 200) throw new Error(`El Boletín Oficial respondió ${res.status}`);
    let html = "";
    let next = 0;
    try {
      const json = JSON.parse(res.html) as { error: number; content?: { html?: string; sig_pag?: number } };
      if (json.error !== 0) throw new Error("error");
      html = json.content?.html ?? "";
      next = json.content?.sig_pag ?? 0;
    } catch {
      throw new Error("El Boletín Oficial no devolvió resultados legibles");
    }
    const before = out.length;
    for (const m of html.matchAll(/<a href="(\/detalleAviso\/tercera\/(\d+)\/\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const items = [...m[3].matchAll(/<p class="item(?:-detalle)?"[^>]*>([\s\S]*?)<\/p>/gi)].map((x) => textOf(x[1]));
      const [buyer, kind, published, ...rest] = items;
      if (!buyer || !kind) continue;
      const excerpt = rest.join(" ");
      const publishedAt = parseArDateTime(published);
      const old = publishedAt && Date.now() - publishedAt.getTime() > 45 * DAY_MS;
      out.push({
        processNumber: `${kind} · ${buyer}`.slice(0, 120),
        expediente: excerpt.match(/\bEX-\d{4}-[\w-]+/)?.[0] ?? null,
        title: excerpt.replace(/\.\.\.$/, "…").slice(0, 1000) || kind,
        processType: kind.replace(/\s+[\d/.-]+$/, "") || null,
        openingAt: null,
        // Sin apertura en la lista (está en el cuerpo), lo publicado hace más de un mes y medio se da por cerrado.
        statusRaw: old ? "Cerrada (publicada hace más de 45 días)" : "Publicada en el Boletín Oficial",
        buyer: buyer.slice(0, 255),
        buyerGroup: null,
        url: `${BO_BASE}${m[1]}`,
        searchText: excerpt,
      });
    }
    if (out.length === before || !next || next <= page) break;
  }
  return out;
}

/** Cuerpo de un aviso del Boletín: la fecha de apertura y, si la dice, el lugar. */
export async function boletinDetail(session: PortalSession, url: string): Promise<Partial<FoundProcess>> {
  const res = await session.get(url);
  await pause(PAUSE_MS);
  if (res.status !== 200) return {};
  const body = res.html.match(/<div[^>]+id="cuerpoDetalleAviso"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1] ?? res.html;
  const text = textOf(body);
  const openingAt = openingFromText(text);
  return openingAt ? { openingAt } : {};
}
