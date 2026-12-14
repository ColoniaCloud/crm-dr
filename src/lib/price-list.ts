/**
 * La lista de precios que el equipo descarga en PDF (/price-list), sin base de
 * datos: qué productos entran, en qué hoja y con qué números.
 *
 * Entran los que hoy se ven en kristallfilm.com (`webStatus`), en dos hojas como
 * los dos nichos de la web: Arquitectura, y Automotriz (que incluye PPF). En cada
 * hoja van por tecnología, de la más importante a la menos: nanocerámica,
 * nanocarbono, teñida (dyed) y el resto; a igual tecnología, por nombre.
 *
 * Los precios son los de la ficha —lista y promocional, los que se cobran en una
 * venta— y no el «precio para la web» editado a mano: la lista tiene que
 * coincidir con lo que después se factura.
 */
import { activePromoUsd, positive, type ProductPrices } from "@/lib/pricing";
import { webStatus } from "@/lib/web-publish";

export type PriceListCurrency = "USD" | "ARS";

export interface PriceListProduct extends ProductPrices {
  name: string;
  category: string;
  brand: string | null;
  sku: string | null;
  webLine: string | null;
  active: boolean;
  webPublished: boolean;
  technology: string | null;
  subcategory: string | null;
  width: unknown;
  length: unknown;
}

export interface PriceListRow {
  name: string;
  /** «Nanoceramic», «Nanocarbon», «Dyed», o la tecnología de la ficha si es otra. */
  type: string | null;
  /** Metros. */
  width: number | null;
  length: number | null;
  /** En la moneda de la lista. `promo` no null = `list` va tachado. */
  list: number | null;
  promo: number | null;
  meter: number | null;
}

export interface PriceList {
  currency: PriceListCurrency;
  /** El dólar usado; solo en una lista en pesos. */
  rate: { venta: number; fecha: string } | null;
  automotive: PriceListRow[];
  architectural: PriceListRow[];
  /** Productos cuyo precio en la web se editó a mano y difiere del de la lista. */
  customWebPrices: string[];
}

/**
 * A miles de pesos, igual que kristall-web (`redondearArs` en lib/precios.ts):
 * si lo que sobra pasa de 400 sube, si no baja. Sin esto el PDF y la web
 * mostrarían dos precios distintos del mismo rollo.
 */
export function roundArs(n: number): number {
  const pesos = Math.round(n);
  const rest = pesos % 1000;
  const round = pesos - rest + (rest > 400 ? 1000 : 0);
  return round > 0 ? round : pesos;
}

/** Las tres tecnologías que ordenan la lista, de la más importante a la menos. */
const FILM_TYPES = [
  { label: "Nanoceramic", match: /nanoceramic/ },
  { label: "Nanocarbon", match: /nanocarbon/ },
  { label: "Dyed", match: /dyed/ },
];

/** "Arq Nano ceramic + sputtering" → "arqnanoceramic+sputtering", "Nanocerámica" → "nanoceramica". */
const squash = (s: string) => s.normalize("NFD").replace(/[^a-z+]/gi, "").toLowerCase();

/**
 * El «Tipo» de un producto y su lugar en la lista. Se busca en la tecnología de
 * la ficha (la que muestra la web) y, si no está ahí, en la subcategoría. Las que
 * no son ninguna de las tres (espejada, seguridad, PPF) conservan su nombre.
 */
export function filmType(p: { technology: string | null; subcategory: string | null }): { type: string | null; rank: number } {
  for (const source of [p.technology, p.subcategory]) {
    const rank = FILM_TYPES.findIndex((t) => t.match.test(squash(source ?? "")));
    if (rank >= 0) return { type: FILM_TYPES[rank].label, rank };
  }
  // En la hoja de Arquitectura el prefijo «Arquitectura» sobra.
  const own = p.technology?.replace(/^arquitectura\s+/i, "").trim();
  return { type: own || null, rank: FILM_TYPES.length };
}

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

export function buildPriceList(
  products: PriceListProduct[],
  currency: PriceListCurrency,
  rate: { venta: number; fecha: string } | null,
): PriceList {
  if (currency === "ARS" && !rate) throw new Error("No hay cotización del dólar para armar la lista en pesos.");
  const money = (usd: number | null) =>
    usd === null ? null : currency === "USD" ? usd : roundArs(usd * rate!.venta);

  const published = products
    .filter((p) => webStatus(p).state === "published")
    .map((p) => ({ product: p, name: p.name.replace(/\s+/g, " ").trim(), ...filmType(p) }))
    .sort((a, b) => a.rank - b.rank || collator.compare(a.name, b.name));

  const toRow = ({ product: p, name, type }: (typeof published)[number]): PriceListRow => ({
    name,
    type,
    width: positive(p.width as number | null),
    length: positive(p.length as number | null),
    list: money(positive(p.listPriceUsd)),
    promo: money(activePromoUsd(p)),
    meter: money(positive(p.meterPriceUsd)),
  });

  return {
    currency,
    rate: currency === "ARS" ? rate : null,
    automotive: published.filter((x) => x.product.category !== "ARCHITECTURAL").map(toRow),
    architectural: published.filter((x) => x.product.category === "ARCHITECTURAL").map(toRow),
    customWebPrices: published
      .filter(({ product: p }) => {
        const web = p.webPriceAuto === false ? positive(p.webPriceUsd) : null;
        return web !== null && web !== (activePromoUsd(p) ?? positive(p.listPriceUsd));
      })
      .map((x) => x.name),
  };
}
