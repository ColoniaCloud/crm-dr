import { positive, usdToArs } from "@/lib/pricing";

/**
 * El precio de un corte (venta por metro), en pesos.
 *
 * Es la misma cuenta que hace la pantalla de ventas del CRM —pesos por metro,
 * ya redondeados, × los metros— y la que repite el POS móvil (`meterPrice` de
 * GET /api/mobile/v1/products × los metros). Con el IVA incluido: nunca se suma.
 * Null si el producto no tiene precio por metro o falta la cotización.
 */
export function precioDelCorteArs(
  meterPriceUsd: unknown,
  meters: number,
  rate: number | null | undefined,
): number | null {
  const porMetro = usdToArs(positive(meterPriceUsd as number | null | undefined), rate);
  if (porMetro === null || !Number.isInteger(meters) || meters < 1) return null;
  return porMetro * meters;
}

/**
 * ¿El precio que mandó el POS para este corte es el de alguna cotización
 * reciente? Mismo criterio que las líneas de rollo entero: que el dólar se
 * mueva mientras el vendedor arma el carrito no puede tirarle la venta.
 */
export function precioDelCorteVale(
  meterPriceUsd: unknown,
  meters: number,
  unitPrice: number,
  rates: number[],
): boolean {
  return rates.some((r) => precioDelCorteArs(meterPriceUsd, meters, r) === Math.round(unitPrice));
}
