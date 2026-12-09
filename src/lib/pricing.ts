/**
 * Los precios del sistema, en un solo lugar (desde diciembre 2026):
 *
 * - **Precio de lista**: en dólares, SIN IVA. Es el precio del rollo.
 * - **Precio promocional**: en dólares, SIN IVA, opcional. Si es menor al de
 *   lista lo reemplaza: en las ventas del CRM y del POS, y en la web.
 * - **Precio de venta**: el de la web, en dólares y CON IVA. Por defecto es
 *   lista + 21 %; con el tilde apagado se carga a mano.
 *
 * Las ventas y los presupuestos se registran en PESOS: el precio del producto se
 * convierte con el dólar oficial del BNA (src/lib/exchange-rate.ts). El 21 % se
 * suma aparte y solo si el cliente pide factura.
 *
 * Sin dependencias de servidor: lo usan también las pantallas.
 */

export const IVA_RATE = 0.21;

export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

type Num = number | string | { toString(): string } | null | undefined;

/** Un número mayor a cero, o null. Acepta los Decimal de Prisma. */
export function positive(v: Num): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function withIva(n: number): number {
  return round2(n * (1 + IVA_RATE));
}

/** Pesos enteros. Null si falta el precio o la cotización. */
export function usdToArs(usd: number | null, rate: number | null | undefined): number | null {
  if (usd === null || !rate || rate <= 0) return null;
  return Math.round(usd * rate);
}

export interface ProductPrices {
  listPriceUsd?: Num;
  promoPriceUsd?: Num;
  webPriceUsd?: Num;
  webPriceAuto?: boolean;
}

/** El promocional, solo si de verdad rebaja el de lista. */
export function activePromoUsd(p: ProductPrices): number | null {
  const list = positive(p.listPriceUsd);
  const promo = positive(p.promoPriceUsd);
  return list !== null && promo !== null && promo < list ? promo : null;
}

/** Lo que se cobra por unidad en una venta, en dólares y sin IVA. */
export function chargePriceUsd(p: ProductPrices): number | null {
  return activePromoUsd(p) ?? positive(p.listPriceUsd);
}

/** El precio de venta de la web (USD con IVA), sin contar la promoción. */
export function webPriceUsd(p: ProductPrices): number | null {
  if (p.webPriceAuto === false) return positive(p.webPriceUsd);
  const list = positive(p.listPriceUsd);
  return list === null ? null : withIva(list);
}

/**
 * Lo que muestra la web: `usd` es lo que se paga y `antes` el precio tachado, si
 * hay promoción. La promoción se compara con el precio de venta vigente: si a
 * mano se puso uno más bajo, no se tacha nada.
 */
export function webPrices(p: ProductPrices): { usd: number; antes: number | null } | null {
  const venta = webPriceUsd(p);
  if (venta === null) return null;
  const promo = activePromoUsd(p);
  const promoFinal = promo === null ? null : withIva(promo);
  return promoFinal !== null && promoFinal < venta ? { usd: promoFinal, antes: venta } : { usd: venta, antes: null };
}

/** IVA de una venta o presupuesto: 21 % de la base neta de descuentos, solo con factura. */
export function saleTax(netBase: number, requiresFactura: boolean | undefined): number {
  return requiresFactura && netBase > 0 ? round2(netBase * IVA_RATE) : 0;
}

/**
 * Los precios de un producto tal como salen por las APIs del CRM. `price` son
 * los PESOS que se cobran hoy por unidad (sin IVA): es lo que toman las ventas,
 * los presupuestos y el POS. Null si no hay precio o cotización.
 */
export function withPrices<
  T extends ProductPrices & { legacyPriceArs?: unknown; legacyWebPriceArs?: unknown },
>(product: T, rate: number | null) {
  // Las columnas viejas en pesos no salen: nadie las puede usar por error.
  const { legacyPriceArs: _p, legacyWebPriceArs: _w, ...rest } = product;
  void _p;
  void _w;
  return {
    ...rest,
    listPriceUsd: positive(product.listPriceUsd),
    promoPriceUsd: positive(product.promoPriceUsd),
    price: usdToArs(chargePriceUsd(product), rate),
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

const PRICE_LABELS = { listPriceUsd: "El precio de lista", promoPriceUsd: "El precio promocional" } as const;

/**
 * Saca de un body los precios del producto y los deja listos para Prisma. Lo
 * que no viene no se toca. `actual` es lo guardado, para validar un PATCH parcial.
 */
export function parsePriceFields(
  body: Record<string, unknown>,
  actual: ProductPrices = {},
): { data: { listPriceUsd?: number | null; promoPriceUsd?: number | null }; error: string | null } {
  // Nombres viejos (en pesos): una pestaña abierta de antes no puede pisar nada.
  for (const viejo of ["price", "webPrice", "legacyPriceArs", "legacyWebPriceArs"]) delete body[viejo];
  const data: { listPriceUsd?: number | null; promoPriceUsd?: number | null } = {};
  for (const key of ["listPriceUsd", "promoPriceUsd"] as const) {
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
  if (Object.keys(data).length > 0 && promo && (!list || promo >= list)) {
    return { data: {}, error: "El precio promocional tiene que ser menor al precio de lista." };
  }
  return { data, error: null };
}
