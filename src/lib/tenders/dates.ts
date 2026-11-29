/**
 * Fechas de la vigía de licitaciones, siempre en hora argentina.
 *
 * El VPS corre en UTC y los portales publican en hora de Argentina (UTC−3, sin
 * horario de verano desde 2009). Todo el cálculo de "qué día es" se hace
 * corriendo el reloj tres horas, para que un lunes a las 22:00 UTC−3 no se lea
 * como martes.
 */

const AR_OFFSET_MS = -3 * 60 * 60 * 1000;

/** "28/06/2021 11:00 Hrs." o "28/06/2021" → instante UTC. */
export function parseArDateTime(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const [, d, mo, y, h = "0", mi = "0"] = m;
  const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi)) - AR_OFFSET_MS;
  const date = new Date(utc);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Día de la semana en Argentina (0 = domingo … 6 = sábado). */
export function arWeekday(date: Date): number {
  return new Date(date.getTime() + AR_OFFSET_MS).getUTCDay();
}

export function isArWeekend(date: Date): boolean {
  const d = arWeekday(date);
  return d === 0 || d === 6;
}

/** El instante de hoy (en Argentina) a la hora `hour`:00. */
function arDayAt(date: Date, hour: number): Date {
  const local = new Date(date.getTime() + AR_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, 0) - AR_OFFSET_MS);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Si cae sábado o domingo, se corre al lunes siguiente a la misma hora. */
export function skipWeekend(date: Date): Date {
  const wd = arWeekday(date);
  if (wd === 6) return new Date(date.getTime() + 2 * DAY_MS);
  if (wd === 0) return new Date(date.getTime() + DAY_MS);
  return date;
}

/** Hora del día (Argentina) a la que se programan las búsquedas. */
export const RUN_HOUR_AR = 7;

/**
 * Próxima búsqueda: `intervalDays` después del día de la última, a las 7:00;
 * si ese día es sábado o domingo, el lunes.
 *
 * Se cuenta desde el día en que corrió de verdad: si una cayó en sábado y pasó
 * al lunes, la siguiente es el viernes. Así nunca quedan dos búsquedas pegadas.
 */
export function nextRunAfter(lastRun: Date, intervalDays: number): Date {
  const base = arDayAt(lastRun, RUN_HOUR_AR);
  return skipWeekend(new Date(base.getTime() + Math.max(1, intervalDays) * DAY_MS));
}

/**
 * Primera búsqueda cuando no hay ninguna programada (al activar o reanudar):
 * hoy a las 7:00 si todavía no pasó y es día hábil; si no, el próximo día hábil.
 */
export function firstRunFrom(now: Date): Date {
  const today = arDayAt(now, RUN_HOUR_AR);
  const candidate = today.getTime() > now.getTime() ? today : new Date(today.getTime() + DAY_MS);
  return skipWeekend(candidate);
}
