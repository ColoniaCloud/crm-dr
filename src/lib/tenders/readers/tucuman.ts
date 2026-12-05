import { textOf } from "@/lib/tenders/aspnet";
import { pause, type PortalSession } from "@/lib/tenders/http";
import { parseArDateTime } from "@/lib/tenders/dates";
import { parseArMoney, type FoundProcess, type TenderAward } from "@/lib/tenders/readers/types";

/**
 * Lector de Compras Públicas de Tucumán (compras.tucuman.gob.ar), un portal en
 * PHP. Tiene buscador por palabra que mira también los renglones, y separa los
 * procesos en tres listas: en convocatoria, en proceso de adjudicación y
 * adjudicados. Cada resultado trae una ficha completa (organismo, número,
 * renglones, expediente, apertura); la adjudicación (a quién y por cuánto) está
 * en una página aparte que se abre solo para lo que vale la pena.
 */

const BASE = "https://compras.tucuman.gob.ar";
const SEARCH_URL = `${BASE}/ver_llamados_compras_avanzado.php`;
const PAUSE_MS = 1_200;

/** El estado lo da la lista en la que aparece, no la ficha. */
const STATES = [
  { value: "1", label: "En convocatoria" },
  { value: "2", label: "En proceso de adjudicación" },
  { value: "3", label: "Adjudicada" },
] as const;

function after(block: string, label: RegExp): string | null {
  const m = block.match(new RegExp(`${label.source}[\\s\\S]*?<b>([\\s\\S]*?)</b>`, "i"));
  const t = m ? textOf(m[1]) : "";
  return t || null;
}

function parseBlock(id: string, raw: string, state: (typeof STATES)[number]): FoundProcess | null {
  // El bloque termina en el link "Imprimir" de la ficha; lo que sigue es el resumen del próximo resultado.
  const end = raw.search(/>\s*Imprimir\s*<\/a>/i);
  const block = end > 0 ? raw.slice(0, end) : raw;
  const buyer = textOf(block.match(/<p[^>]*text-align:\s*center[^>]*><b>([\s\S]*?)<\/b><\/p>/i)?.[1] ?? "") || null;
  const header = textOf(block.match(/<p[^>]*background-color:#CCCCCC[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "");
  const renglones = [...block.matchAll(/<tr>\s*<td>\d+<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/gi)]
    .map((m) => textOf(m[1].split(/-Rubro:/i)[0]))
    .filter(Boolean);
  if (!header && !renglones.length) return null;

  const typeMatch = header.match(/^(.*?)\s*N[º°o]\s*(.+)$/i);
  const banner = textOf(block.match(/<B style='color:#FF0000;\s*font-size:18px[^>]*>([\s\S]*?)<\/B>/i)?.[1] ?? "");
  const fecha = after(block, /Fecha y hora/);
  const adjudicated = /adjudicad/i.test(banner) || state.value === "3";

  return {
    processNumber: `${header || "Compra"} (${id})`.slice(0, 120),
    expediente: after(block, /N&uacute;mero de expediente:/)?.replace(/\s+$/, "") ?? null,
    title: renglones.join(" · ").slice(0, 1000) || header,
    processType: typeMatch ? typeMatch[1].trim() : null,
    openingAt: parseArDateTime(fecha?.replace(",", "")),
    statusRaw: adjudicated ? "Adjudicada" : banner || state.label,
    buyer,
    buyerGroup: null,
    // El portal recuerda filtros en la sesión y a veces mezcla listas: lo adjudicado se reconoce por el cartel de la ficha.
    url: adjudicated ? `${BASE}/aplicacion/detalle_adjudicados.php?id_compra=${id}` : `${SEARCH_URL}?estado_compra=${state.value}`,
    place: after(block, /Lugar:/),
  };
}

/** Busca una palabra en las tres listas. */
export async function searchTucuman(session: PortalSession, term: string): Promise<FoundProcess[]> {
  const found: FoundProcess[] = [];
  for (const state of STATES) {
    const form = new URLSearchParams({ busqueda_simple: term, estado_compra: state.value, Buscar: "Buscar" });
    const res = await session.post(`${SEARCH_URL}?estado_compra=${state.value}`, form);
    if (res.status !== 200) throw new Error(`El buscador de Tucumán respondió ${res.status}`);
    const parts = res.html.split(/<div class="modal fade" id="myModal(\d+)"/i);
    // split con grupo: [antes, id1, bloque1, id2, bloque2, …]
    for (let i = 1; i + 1 < parts.length; i += 2) {
      const p = parseBlock(parts[i], parts[i + 1], state);
      if (p) found.push(p);
    }
    await pause(PAUSE_MS);
  }
  return found;
}

/** Adjudicatarios de una compra adjudicada: proveedor y monto por renglón. */
export async function tucumanAwards(session: PortalSession, url: string): Promise<TenderAward[]> {
  const res = await session.get(url);
  if (res.status !== 200) return [];
  const text = textOf(res.html);
  const awards: TenderAward[] = [];
  for (const m of text.matchAll(/Adjudicado a:\s*(.+?)\s+Cantidades:.*?Montos:\s*(\$?\s*[\d.,]+)/gi)) {
    awards.push({ supplier: m[1].trim().slice(0, 200), cuit: null, amount: parseArMoney(m[2]), currency: "ARS", ocNumber: null });
  }
  return awards;
}
