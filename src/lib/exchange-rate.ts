import { prismaReal } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";

const log = createLogger("lib/exchange-rate");

/**
 * El dólar oficial del Banco Nación (venta), para llevar a pesos los precios.
 *
 * Fuente: dolarapi.com, con 15 minutos de caché en memoria. Si no responde se usa
 * la última cotización guardada en `usd_rates`: sin cotización no se puede
 * vender, así que una API caída no puede frenar al vendedor en la calle.
 *
 * Va siempre contra la base real, también desde el portal de demostración: el
 * dólar es el mismo y no es un dato de negocio.
 */

const URL = "https://dolarapi.com/v1/dolares/oficial";
const CACHE_MS = 15 * 60_000;
/** Con la fuente caída, cada cuánto se reintenta. */
const RETRY_MS = 60_000;

export interface UsdRateInfo {
  /** Pesos por dólar, venta. */
  venta: number;
  /** Cuándo la informó la fuente (ISO). */
  fecha: string;
}

let cached: { info: UsdRateInfo | null; until: number } | null = null;
let inFlight: Promise<UsdRateInfo | null> | null = null;
/** La última que se guardó, para escribir solo cuando cambia. */
let saved: number | null = null;

async function fetchRate(): Promise<UsdRateInfo | null> {
  try {
    const res = await fetch(URL, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as { venta?: unknown; fechaActualizacion?: unknown };
    const venta = Number(json.venta);
    if (!Number.isFinite(venta) || venta <= 0) throw new Error(`venta inválida: ${json.venta}`);
    const fecha = new Date(String(json.fechaActualizacion));
    return { venta, fecha: (Number.isNaN(fecha.getTime()) ? new Date() : fecha).toISOString() };
  } catch (err) {
    log.warn({ err }, "dolarapi no respondió; uso la última cotización guardada");
    return null;
  }
}

async function lastSaved(): Promise<UsdRateInfo | null> {
  const row = await prismaReal.usdRate.findFirst({ orderBy: { createdAt: "desc" } });
  return row ? { venta: Number(row.sell), fecha: row.quotedAt.toISOString() } : null;
}

async function load(): Promise<UsdRateInfo | null> {
  const live = await fetchRate();
  try {
    if (!live) {
      const info = await lastSaved();
      cached = { info, until: Date.now() + RETRY_MS };
      return info;
    }
    if (saved === null) saved = (await lastSaved())?.venta ?? null;
    if (saved !== live.venta) {
      await prismaReal.usdRate.create({ data: { sell: live.venta, quotedAt: new Date(live.fecha) } });
      saved = live.venta;
    }
  } catch (err) {
    // Que no se pueda guardar no invalida la cotización que sí llegó.
    log.error({ err }, "No se pudo leer o guardar la cotización");
  }
  cached = { info: live, until: Date.now() + (live ? CACHE_MS : RETRY_MS) };
  return live;
}

/** La cotización vigente. Null solo si la fuente no responde y nunca se guardó ninguna. */
export async function getUsdRate(): Promise<UsdRateInfo | null> {
  if (cached && cached.until > Date.now()) return cached.info;
  inFlight ??= load().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * Las cotizaciones que valieron en las últimas 24 horas, la vigente incluida.
 * Un carrito del POS armado antes de que se moviera el dólar se acepta a la
 * cotización que el vendedor le mostró al cliente.
 */
export async function getRecentRates(): Promise<number[]> {
  const desde = new Date(Date.now() - 24 * 3600_000);
  const [vigente, recientes, anterior] = await Promise.all([
    getUsdRate(),
    prismaReal.usdRate.findMany({ where: { createdAt: { gte: desde } }, select: { sell: true } }),
    // La que regía al empezar la ventana.
    prismaReal.usdRate.findFirst({ where: { createdAt: { lt: desde } }, orderBy: { createdAt: "desc" }, select: { sell: true } }),
  ]);
  const rates = new Set(recientes.map((r) => Number(r.sell)));
  if (anterior) rates.add(Number(anterior.sell));
  if (vigente) rates.add(vigente.venta);
  return [...rates];
}
