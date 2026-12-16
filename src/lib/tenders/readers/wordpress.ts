import { decodeEntities, textOf } from "@/lib/tenders/aspnet";
import { pause, type PortalSession } from "@/lib/tenders/http";
import { parseArDateTime } from "@/lib/tenders/dates";
import type { FoundProcess } from "@/lib/tenders/readers/types";

/**
 * Lector de portales de compras armados como un WordPress (Tierra del Fuego:
 * compras.tierradelfuego.gob.ar). Cada llamado, pre-adjudicación y
 * adjudicación es una entrada del blog, y WordPress expone un buscador público
 * en `/wp-json/wp/v2/posts` que mira título y cuerpo.
 *
 * Un mismo proceso aparece varias veces (el llamado, el segundo llamado, la
 * adjudicación): se agrupa por tipo y número de contratación, y gana el estado
 * más avanzado.
 */

const PAUSE_MS = 1_200;
const PER_PAGE = 50;

type WpPost = { id: number; date: string; link: string; title?: { rendered?: string }; excerpt?: { rendered?: string } };

const TYPE_RE =
  /(licitaci[oó]n p[uú]blica|licitaci[oó]n privada|contrataci[oó]n directa|compra directa|concurso de precios|concurso p[uú]blico|subasta)\s*n?[°ºo.]*\s*(\d[\d/.-]*\d|\d)/i;

/** Nombre canónico del tipo, para que "Contratacion" y "Contratación" sean el mismo proceso. */
const TYPE_NAMES: [RegExp, string][] = [
  [/licitacion publica/, "Licitación pública"],
  [/licitacion privada/, "Licitación privada"],
  [/contratacion directa/, "Contratación directa"],
  [/compra directa/, "Compra directa"],
  [/concurso de precios/, "Concurso de precios"],
  [/concurso publico/, "Concurso público"],
  [/subasta/, "Subasta"],
];
function canonicalType(raw: string): string {
  const n = raw.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return TYPE_NAMES.find(([re]) => re.test(n))?.[1] ?? raw;
}

/** Del título de una entrada: qué es (llamado, pre-adjudicación…) y qué proceso. */
function parseTitle(title: string): { kind: string; processType: string | null; number: string | null } {
  const t = title.normalize("NFC");
  const kind = /pre[\s-]?adjudicaci/i.test(t)
    ? "Preadjudicada"
    : /adjudicaci/i.test(t)
      ? "Adjudicada"
      : /desiert|fracasad|sin efecto/i.test(t)
        ? "Desierta / sin efecto"
        : /pr[oó]rroga|circular|aclaratori/i.test(t)
          ? "Publicada (circular)"
          : "Publicada";
  const m = t.match(TYPE_RE);
  return { kind, processType: m ? canonicalType(m[1]) : null, number: m ? m[2] : null };
}

const RANK: Record<string, number> = { Publicada: 0, "Publicada (circular)": 0, Preadjudicada: 1, "Desierta / sin efecto": 2, Adjudicada: 2 };

export async function searchWordpress(session: PortalSession, baseUrl: string, term: string, since: Date): Promise<FoundProcess[]> {
  const params = new URLSearchParams({
    search: term,
    per_page: String(PER_PAGE),
    after: since.toISOString().slice(0, 19),
    _fields: "id,date,link,title,excerpt",
  });
  const res = await session.get(`${baseUrl.replace(/\/$/, "")}/wp-json/wp/v2/posts?${params}`);
  await pause(PAUSE_MS);
  if (res.status !== 200) throw new Error(`${new URL(baseUrl).host} respondió ${res.status}`);
  let posts: WpPost[];
  try {
    posts = JSON.parse(res.html) as WpPost[];
  } catch {
    throw new Error(`${new URL(baseUrl).host} no devolvió una lista de publicaciones`);
  }

  const byProcess = new Map<string, FoundProcess & { rank: number }>();
  for (const p of posts) {
    const title = decodeEntities(textOf(p.title?.rendered ?? ""));
    if (!title) continue;
    const { kind, processType, number } = parseTitle(title);
    const processNumber = number ? `${processType ?? "Proceso"} N° ${number}` : `Publicación ${p.id}`;
    const excerpt = decodeEntities(textOf(p.excerpt?.rendered ?? ""));
    // La fecha de apertura, si el resumen la dice ("apertura: 12/12/2026 10:00").
    const opening = parseArDateTime(excerpt.match(/apertura[^0-9]{0,40}(\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2})?)/i)?.[1]);
    const item = {
      processNumber: processNumber.slice(0, 120),
      expediente: title.match(/expediente\s*(?:n[°º]?\s*)?([\w/.-]+(?:\s*[\w/.-]+)?)/i)?.[1] ?? null,
      title: title.replace(/^(pre[\s-]?)?adjudicaci[oó]n\s*(de\s+)?[-–:]?\s*/i, "").slice(0, 1000),
      processType,
      openingAt: opening,
      statusRaw: kind,
      buyer: null,
      buyerGroup: null,
      url: p.link,
      searchText: excerpt.slice(0, 2000),
      rank: RANK[kind] ?? 0,
    };
    const prev = byProcess.get(item.processNumber);
    if (!prev || item.rank > prev.rank) byProcess.set(item.processNumber, item);
  }
  return [...byProcess.values()].map(({ rank: _rank, ...p }) => p);
}
