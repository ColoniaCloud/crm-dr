export type TenderAward = { supplier: string; cuit: string | null; amount: number | null; currency: string | null; ocNumber: string | null };

export type Tender = {
  id: string;
  jurisdiction: string;
  processNumber: string;
  expediente: string | null;
  title: string;
  processType: string | null;
  buyer: string | null;
  buyerGroup: string | null;
  province: string | null;
  place: string | null;
  openingAt: string | null;
  statusRaw: string | null;
  status: "OPEN" | "EVALUATION" | "AWARDED" | "CANCELLED";
  url: string | null;
  relevance: "HIGH" | "MAYBE" | "NO";
  category: string | null;
  aiNote: string | null;
  participantsCount: number | null;
  offersCount: number | null;
  awards: TenderAward[] | null;
  dismissed: boolean;
  notes: string | null;
  firstSeenAt: string;
};

export type JurisdictionInfo = {
  code: string;
  name: string;
  portalUrl: string | null;
  hasReader: boolean;
  onlyUpcoming: boolean;
  note: string | null;
};

export type TenderConfig = {
  enabled: boolean;
  intervalDays: number;
  jurisdictions: string[];
  extraTerms: string[];
  notifyByEmail: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
};

export type SourceResult = { code: string; name: string; ok: boolean; scanned: number; error?: string };

export type TenderRun = {
  id: string;
  trigger: "SCHEDULED" | "MANUAL";
  status: "RUNNING" | "DONE" | "FAILED";
  scanned: number;
  candidates: number;
  created: number;
  updated: number;
  sources: SourceResult[] | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  /** Búsqueda específica: solo estas palabras. */
  terms?: string[] | null;
  /** La pidió Tomás desde una conversación. */
  agentId?: string | null;
};

export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `Error ${res.status}`);
  return data as T;
}

const AR_TZ = "America/Argentina/Buenos_Aires";

export function fmtDateTime(iso: string | null): string {
  if (!iso) return "sin fecha";
  return new Date(iso).toLocaleString("es-AR", { timeZone: AR_TZ, weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtDate(iso: string | null): string {
  if (!iso) return "sin fecha";
  return new Date(iso).toLocaleDateString("es-AR", { timeZone: AR_TZ, day: "2-digit", month: "2-digit", year: "numeric" });
}

export function fmtMoney(amount: number | null, currency: string | null): string {
  if (amount == null) return "monto sin dato";
  const isUsd = /dolar|usd/i.test(currency ?? "");
  return `${isUsd ? "US$" : "$"} ${amount.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Días hasta la apertura, en palabras. */
export function untilOpening(iso: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (ms < 0) return null;
  const days = Math.floor(ms / 86_400_000);
  if (days === 0) return "abre hoy";
  if (days === 1) return "abre mañana";
  return `abre en ${days} días`;
}
