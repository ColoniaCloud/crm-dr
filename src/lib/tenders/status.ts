/**
 * Estado de una licitación, reducido a lo que importa para decidir si cotizar.
 *
 * COMPR.AR usa muchos nombres ("Publicado", "En apertura", "Preadjudicado",
 * "Dejado Sin Efecto"…) y cada provincia agrega los suyos. Acá se agrupan en
 * cuatro. Se guarda también el texto original (`statusRaw`) para mostrarlo.
 */

export const TENDER_STATUSES = ["OPEN", "EVALUATION", "AWARDED", "CANCELLED"] as const;
export type TenderStatus = (typeof TENDER_STATUSES)[number];

export const STATUS_LABEL: Record<TenderStatus, string> = {
  OPEN: "Abierta",
  EVALUATION: "En evaluación",
  AWARDED: "Adjudicada",
  CANCELLED: "Sin efecto / desierta",
};

/** Los que ya no reciben ofertas: van a la solapa de resueltas. */
export const CLOSED_STATUSES: TenderStatus[] = ["EVALUATION", "AWARDED", "CANCELLED"];

export function classifyStatus(raw: string | null | undefined, openingAt: Date | null, now = new Date()): TenderStatus {
  const s = (raw ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

  if (/adjudicad|perfeccionad|orden de compra|finalizad|contrato/.test(s) && !/preadjudic/.test(s)) return "AWARDED";
  if (/sin efecto|desiert|fracasad|anulad|revocad|cancelad|rescindid/.test(s)) return "CANCELLED";
  if (/evaluaci|preadjudic|apertura realizada|dictamen|impugnaci|cerrad/.test(s)) return "EVALUATION";

  // "Publicado", "En apertura", "Vigente" o nada: abierto mientras no pase la
  // fecha de apertura. Pasada la fecha sin otro estado, está en evaluación.
  if (openingAt && openingAt.getTime() < now.getTime()) return "EVALUATION";
  return "OPEN";
}
