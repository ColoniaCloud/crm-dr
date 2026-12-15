/**
 * La lista de precios que el equipo descarga en PDF (/price-list), sin base de
 * datos: qué productos entran, en qué hoja y con qué números.
 *
 * Entran los que hoy se ven en kristallfilm.com (`webStatus`), en dos hojas como
 * los dos nichos de la web: Arquitectura, y Automotriz (que incluye PPF). En cada
 * hoja de Automotriz van por tipo, del más barato al más caro: dyed, nanocarbono,
 * nanocerámica, nanocerámica de seguridad y al final el PPF; a igual tipo, por
 * nombre. Arquitectura va directamente por precio, del más barato al más caro.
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
  vlt: number | null;
  uvr: number | null;
  ir: number | null;
  thicknessValue: unknown;
  thicknessUnit: string | null;
  warrantyYears: number | null;
}

export interface PriceListRow {
  name: string;
  /** «Nanoceramic», «Nanocarbon», «Dyed», o la tecnología de la ficha si es otra. */
  type: string | null;
  /** Metros. */
  width: number | null;
  length: number | null;
  vlt: number | null;
  uvr: number | null;
  ir: number | null;
  thickness: string | null;
  warrantyYears: number | null;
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

/**
 * Los tipos que ordenan la lista, del más barato al más caro: teñida (dyed),
 * nanocarbono, nanocerámica y nanocerámica de seguridad. Lo que no es ninguno
 * (espejada, decoración, etc.) abre la lista, y el PPF la cierra.
 */
const FILM_TYPES = [
  { label: "Dyed", match: /dyed/ },
  { label: "Nanocarbon", match: /nanocarbon/ },
  { label: "Nanoceramic", match: /nanoceramic/ },
];
const OTHER_RANK = 0;
/** Lugar de cada tipo de `FILM_TYPES` en la lista: el 0 es el de «el resto». */
const typeRank = (index: number) => index + 1;
const SECURITY_RANK = FILM_TYPES.length + 1;
const PPF_RANK = SECURITY_RANK + 1;

/** "Arq Nano ceramic + sputtering" → "arqnanoceramic+sputtering", "Nanocerámica" → "nanoceramica". */
const squash = (s: string) => s.normalize("NFD").replace(/[^a-z+]/gi, "").toLowerCase();

/** La línea Krypton (en la ficha de hoy aparece también como «Kypton»): nanocerámica de seguridad. */
const KRYPTON = /^kr?ypton/i;

/**
 * El «Tipo» de un producto y su lugar en la lista. Se busca en la tecnología de
 * la ficha (la que muestra la web) y, si no está ahí, en la subcategoría. Las que
 * no son ninguno de los tipos (espejada, decoración) conservan su nombre.
 */
export function filmType(p: {
  technology: string | null;
  subcategory: string | null;
  category?: string;
  webLine?: string | null;
}): { type: string | null; rank: number } {
  if (p.category === "PPF") return { type: p.technology?.trim() || "PPF", rank: PPF_RANK };

  const sources = [p.technology, p.subcategory];
  const index = FILM_TYPES.findIndex((t) => sources.some((s) => t.match.test(squash(s ?? ""))));
  const security = sources.some((s) => squash(s ?? "").includes("seguridad"));
  const krypton = KRYPTON.test(p.webLine?.trim() ?? "");
  if (krypton || (security && FILM_TYPES[index]?.label === "Nanoceramic")) {
    return { type: "Nanoceramic Seguridad", rank: SECURITY_RANK };
  }
  if (index >= 0) {
    // «Dyed + Sputtering» es otra película que la teñida común: se muestra con su nombre completo.
    const sputtering = FILM_TYPES[index].label === "Dyed" && sources.some((s) => squash(s ?? "").includes("sputter"));
    return { type: sputtering ? "Dyed + Sputtering" : FILM_TYPES[index].label, rank: typeRank(index) };
  }

  // En la hoja de Arquitectura el prefijo «Arquitectura» sobra.
  const own = p.technology?.replace(/^arquitectura\s+/i, "").trim();
  return { type: own || null, rank: OTHER_RANK };
}

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

/** El orden de las líneas en la hoja de Automotriz; el PPF va siempre al final de todo. */
const AUTOMOTIVE_LINES = ["klass", "kron", "kryon", "kore", "karbon", "keramx", "krypton"];

/** «Kryon» → "kryon". La línea Krypton se escribe también «Kypton»: las dos son la misma. */
function lineKey(p: { webLine?: string | null }): string {
  const key = (p.webLine ?? "").normalize("NFD").replace(/[^a-z]/gi, "").toLowerCase();
  return KRYPTON.test(key) ? "krypton" : key;
}

/** Lugar de la línea en Automotriz: las conocidas en su orden, las demás después y el PPF cierra. */
function automotiveLineRank(p: { category?: string; webLine?: string | null }): number {
  if (p.category === "PPF") return AUTOMOTIVE_LINES.length + 1;
  const index = AUTOMOTIVE_LINES.indexOf(lineKey(p));
  return index >= 0 ? index : AUTOMOTIVE_LINES.length;
}

/** Lo que se paga por el rollo: el promocional si lo hay y, si no, el de lista. Sin precio, al final. */
const price = (r: PriceListRow) => r.promo ?? r.list ?? Infinity;

function thickness(value: unknown, unit: string | null): string | null {
  const amount = positive(value as number | string | null);
  if (amount === null) return null;
  const formatted = amount.toLocaleString("es-AR", { maximumFractionDigits: 2 });
  // «micrones» es una palabra larga: va separada del número (25 micrones) para que se lea.
  if (unit === "micrones") return `${formatted} micrones`;
  const label = unit === "ply" ? "Ply" : unit;
  return `${formatted}${label ?? ""}`;
}

function nonNegative(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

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
    vlt: nonNegative(p.vlt),
    uvr: nonNegative(p.uvr),
    ir: nonNegative(p.ir),
    thickness: thickness(p.thicknessValue, p.thicknessUnit),
    warrantyYears: nonNegative(p.warrantyYears),
    list: money(positive(p.listPriceUsd)),
    promo: money(activePromoUsd(p)),
    meter: money(positive(p.meterPriceUsd)),
  });

  return {
    currency,
    rate: currency === "ARS" ? rate : null,
    automotive: published
      .filter((x) => x.product.category !== "ARCHITECTURAL")
      .sort(
        (a, b) =>
          automotiveLineRank(a.product) - automotiveLineRank(b.product) ||
          // Las líneas que no están en la lista van juntas, por orden alfabético.
          collator.compare(lineKey(a.product), lineKey(b.product)) ||
          a.rank - b.rank ||
          collator.compare(a.name, b.name),
      )
      .map(toRow),
    architectural: published
      .filter((x) => x.product.category === "ARCHITECTURAL")
      .map(toRow)
      .sort((a, b) => price(a) - price(b) || collator.compare(a.name, b.name)),
    customWebPrices: published
      .filter(({ product: p }) => {
        const web = p.webPriceAuto === false ? positive(p.webPriceUsd) : null;
        return web !== null && web !== (activePromoUsd(p) ?? positive(p.listPriceUsd));
      })
      .map((x) => x.name),
  };
}
