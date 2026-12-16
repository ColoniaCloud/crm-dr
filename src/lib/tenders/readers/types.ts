/**
 * Lo que devuelve cualquier lector de portal, sea COMPR.AR o uno de los
 * portales provinciales hechos a mano. El runner trabaja solo con esto.
 */

export type TenderAward = {
  supplier: string;
  cuit: string | null;
  amount: number | null;
  currency: string | null;
  ocNumber: string | null;
};

export type FoundProcess = {
  /** Identifica el proceso dentro de su portal. Con esto se reconoce en la corrida siguiente. */
  processNumber: string;
  expediente: string | null;
  title: string;
  processType: string | null;
  openingAt: Date | null;
  statusRaw: string | null;
  buyer: string | null;
  buyerGroup: string | null;
  /** Link público al proceso, si el portal lo da en la lista. */
  url?: string | null;
  place?: string | null;
  /** Si el portal ya muestra la adjudicación en la lista o en un detalle barato. */
  awards?: TenderAward[];
  /**
   * Texto extra para el filtro de palabras (por ejemplo, el resumen de un aviso
   * del Boletín Oficial): a veces "lámina" aparece en el cuerpo y no en el título.
   */
  searchText?: string;
};

/** "$ 49.500,00" o "48.660" → 49500. */
export function parseArMoney(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = s.replace(/\s/g, "").match(/-?[\d.]+(?:,\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
