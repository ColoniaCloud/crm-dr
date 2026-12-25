/**
 * Fechas del asistente de visitas, siempre en hora argentina (UTC−3, sin horario
 * de verano desde 2009). El servidor corre en UTC, así que nada de acá depende
 * de la zona horaria del proceso.
 */

const TZ = "America/Argentina/Buenos_Aires";
const OFFSET = "-03:00";
const DAY_MS = 24 * 60 * 60 * 1000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `YYYY-MM-DD` del día en Argentina. */
export function arDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** `HH:mm` (24 h) en Argentina. */
export function arTime(at: Date): string {
  return new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

export function arHour(at: Date): number {
  return Number(arTime(at).slice(0, 2));
}

/** ¿Es una fecha real, no solo con la forma correcta? (2026-02-30 no lo es.) */
export function isDate(value: string | null | undefined): value is string {
  if (!value || !DATE.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function isTime(value: string | null | undefined): value is string {
  return Boolean(value && TIME.test(value));
}

/** El instante de esa fecha y hora argentinas. */
export function arInstant(date: string, time: string): Date {
  return new Date(`${date}T${time}:00${OFFSET}`);
}

/**
 * Lee una fecha escrita por la IA: solo el día, o ISO 8601 con hora. Sin zona es
 * hora argentina. `null` si no es una fecha.
 */
export function readDateTime(raw: unknown): { at: Date; hasTime: boolean } | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  const day = value.slice(0, 10);
  if (!isDate(day)) return null;
  if (value === day) return { at: arInstant(day, "00:00"), hasTime: false };
  if (!/^.{10}T\d{2}:\d{2}/.test(value)) return null;
  const at = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}${OFFSET}`);
  return Number.isNaN(at.getTime()) ? null : { at, hasTime: true };
}

/** El día argentino completo: `[start, end)`. */
export function arDayRange(date: string): { start: Date; end: Date } {
  const start = arInstant(date, "00:00");
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/** "jueves 31 de diciembre" (con el año si se pide). */
export function longDate(at: Date, withYear = false): string {
  const text = new Intl.DateTimeFormat("es-AR", {
    timeZone: TZ,
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(withYear ? { year: "numeric" } : {}),
  }).format(at);
  return text.replace(",", "");
}

/** "31/12/2026 10:00" */
export function shortDateTime(at: Date): string {
  const date = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(at);
  return `${date} ${arTime(at)}`;
}

/** Los próximos días con su nombre, para que la IA no calcule fechas de memoria. */
export function upcomingDays(now: Date, count = 21): string[] {
  return Array.from({ length: count }, (_, i) => {
    const at = new Date(now.getTime() + i * DAY_MS);
    return `${arDate(at)} ${longDate(at).split(" ")[0]}${i === 0 ? " (hoy)" : i === 1 ? " (mañana)" : ""}`;
  });
}
