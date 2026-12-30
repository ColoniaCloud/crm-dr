/**
 * Los precios del sistema, en un solo lugar (desde diciembre 2026):
 *
 * - **Precio de lista**: en dólares, FINAL, con el IVA adentro. Es el precio del
 *   rollo, con o sin factura.
 * - **Precio promocional**: en dólares, también final, opcional. Si es menor al
 *   de lista lo reemplaza: en las ventas del CRM y del POS, y en la web.
 * - **Precio web**: por defecto el de lista (o el promocional, con el de lista
 *   tachado). Si se editó a mano, manda ese y en la web no hay promoción.
 *
 * - **Precio por metro**: en dólares, final, opcional. Lo que se cobra por cada
 *   metro lineal al fraccionar un rollo. Vacío = no se vende por metro. La
 *   promoción no lo toca: es un precio aparte.
 *
 * Las ventas y los presupuestos se registran en PESOS: el precio del producto se
 * convierte con el dólar oficial del BNA (src/lib/exchange-rate.ts). Nunca se
 * suma IVA: pedir factura solo avisa a quien factura (decisión del negocio,
 * 2026-12-11). Las ventas y presupuestos de antes con `tax` > 0 lo conservan.
 *
 * Sin dependencias de servidor: lo usan también las pantallas.
 */

export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

type Num = number | string | { toString(): string } | null | undefined;

/** Un número mayor a cero, o null. Acepta los Decimal de Prisma. */
export function positive(v: Num): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Pesos enteros. Null si falta el precio o la cotización. */
export function usdToArs(usd: number | null, rate: number | null | undefined): number | null {
  if (usd === null || !rate || rate <= 0) return null;
  return Math.round(usd * rate);
}

/**
 * El costo landed (se carga en dólares) en pesos, con centavos. Null si falta el
 * costo o la cotización: nunca 0, que inflaría el margen.
 */
export function costArs(costUsd: Num, rate: Num): number | null {
  const usd = positive(costUsd);
  const r = positive(rate);
  return usd === null || r === null ? null : round2(usd * r);
}

export interface ProductPrices {
  listPriceUsd?: Num;
  promoPriceUsd?: Num;
  meterPriceUsd?: Num;
  webPriceUsd?: Num;
  webPriceAuto?: boolean;
}

/** El promocional, solo si de verdad rebaja el de lista. */
export function activePromoUsd(p: ProductPrices): number | null {
  const list = positive(p.listPriceUsd);
  const promo = positive(p.promoPriceUsd);
  return list !== null && promo !== null && promo < list ? promo : null;
}

/** Lo que se cobra por unidad en una venta, en dólares, IVA incluido. */
export function chargePriceUsd(p: ProductPrices): number | null {
  return activePromoUsd(p) ?? positive(p.listPriceUsd);
}

/** El precio editado a mano para la web, o null si usa el de lista. Vacío = el de lista. */
export function customWebPriceUsd(p: ProductPrices): number | null {
  return p.webPriceAuto === false ? positive(p.webPriceUsd) : null;
}

/**
 * Lo que muestra la web: `usd` es lo que se paga y `antes` el precio tachado, si
 * hay promoción. Con un precio editado para la web, se muestra ese solo.
 */
export function webPrices(p: ProductPrices): { usd: number; antes: number | null } | null {
  const custom = customWebPriceUsd(p);
  if (custom !== null) return { usd: custom, antes: null };
  const list = positive(p.listPriceUsd);
  if (list === null) return null;
  const promo = activePromoUsd(p);
  return promo !== null ? { usd: promo, antes: list } : { usd: list, antes: null };
}

/**
 * Los precios de un producto tal como salen por las APIs del CRM. `price` son
 * los PESOS que se cobran hoy por unidad (IVA incluido): es lo que toman las ventas,
 * los presupuestos y el POS. Null si no hay precio o cotización.
 */
export function withPrices<
  T extends ProductPrices & { costUsd?: Num; legacyPriceArs?: unknown; legacyWebPriceArs?: unknown; legacyCostArs?: unknown },
>(product: T, rate: number | null) {
  // Las columnas viejas en pesos no salen: nadie las puede usar por error.
  const { legacyPriceArs: _p, legacyWebPriceArs: _w, legacyCostArs: _c, ...rest } = product;
  void _p;
  void _w;
  void _c;
  return {
    ...rest,
    ...("costUsd" in product && { costUsd: positive(product.costUsd) }),
    listPriceUsd: positive(product.listPriceUsd),
    promoPriceUsd: positive(product.promoPriceUsd),
    meterPriceUsd: positive(product.meterPriceUsd),
    price: usdToArs(chargePriceUsd(product), rate),
    /** Pesos por metro lineal, o null si no se vende por metro. */
    meterPrice: usdToArs(positive(product.meterPriceUsd), rate),
  };
}

/** "USD 156,27" */
export function formatUsd(n: number): string {
  return `USD ${n.toLocaleString("es-AR", { minimumFractionDigits: Number.isInteger(round2(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** "$ 257.846" */
export function formatArs(n: number): string {
  return n.toLocaleString("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 });
}

const PRICE_LABELS = { listPriceUsd: "El precio de lista", promoPriceUsd: "El precio promocional", meterPriceUsd: "El precio por metro", costUsd: "El costo landed" } as const;

type ParsedPrices = { listPriceUsd?: number | null; promoPriceUsd?: number | null; meterPriceUsd?: number | null; costUsd?: number | null };

/**
 * Saca de un body los precios del producto y los deja listos para Prisma. Lo
 * que no viene no se toca. `actual` es lo guardado, para validar un PATCH parcial.
 */
export function parsePriceFields(
  body: Record<string, unknown>,
  actual: ProductPrices = {},
): { data: ParsedPrices; error: string | null } {
  // Nombres viejos (en pesos): una pestaña abierta de antes no puede pisar nada.
  for (const viejo of ["price", "webPrice", "cost", "legacyPriceArs", "legacyWebPriceArs", "legacyCostArs"]) delete body[viejo];
  const data: ParsedPrices = {};
  for (const key of ["listPriceUsd", "promoPriceUsd", "meterPriceUsd", "costUsd"] as const) {
    if (!(key in body)) continue;
    const v = body[key];
    delete body[key];
    // Lista vacía se guarda en 0 y no en null: null es «todavía sin convertir a
    // dólares» y la conversión le volvería a poner el precio viejo.
    const vacio = key === "listPriceUsd" ? 0 : null;
    if (v === null || v === "" || v === undefined) {
      data[key] = vacio;
      continue;
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return { data: {}, error: `${PRICE_LABELS[key]} tiene que ser un número.` };
    data[key] = n === 0 ? vacio : round2(n);
  }
  const list = "listPriceUsd" in data ? data.listPriceUsd : positive(actual.listPriceUsd);
  const promo = "promoPriceUsd" in data ? data.promoPriceUsd : positive(actual.promoPriceUsd);
  if (("listPriceUsd" in data || "promoPriceUsd" in data) && promo && (!list || promo >= list)) {
    return { data: {}, error: "El precio promocional tiene que ser menor al precio de lista." };
  }
  return { data, error: null };
}
