import type { Prisma, Product } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { lineSlug } from "@/lib/web-line-logo";
import { logoVersionsBySlug } from "@/lib/web-lines";
import { getUsdRate, type UsdRateInfo } from "@/lib/exchange-rate";
import { round2, usdToArs, webPrices } from "@/lib/pricing";
import { ensureUsdPrices } from "@/lib/usd-price-migration";

/**
 * El catálogo que publica kristallfilm.com, armado desde los productos del CRM.
 *
 * Hasta diciembre 2026 la web lo bajaba de una planilla de Drive en cada build.
 * Ahora el CRM es la fuente: kristall-web llama a `GET /api/public/catalog` y lo
 * cachea unos minutos, así que un cambio en la ficha se ve en la web sin deploy.
 *
 * Qué se publica: productos de marca Kristall, con el interruptor «Publicar en la
 * web» prendido, con SKU (es el código y la URL de la ficha) y con línea (agrupa
 * los productos en la web). El estado activo/inactivo del CRM no cuenta: decide
 * si el POS lo vende, no si la web lo muestra.
 *
 * No se publica la descripción del CRM: es texto interno («Cargar precio y
 * activar», notas del equipo). Los textos de la web siguen siendo editoriales.
 *
 * Precio: en dólares y final con IVA (el «precio de venta» de la ficha: lista +
 * 21 %, o el que se cargó a mano). Con promoción, `usd` es el promocional y
 * `usdAntes` el que va tachado. La web lo muestra en pesos con `cotizacion`.
 * Sin precio no se publica (la web dice «Consultá el precio»). Ver pricing.ts.
 */

export const WEB_TIERS = ["standard", "premium"] as const;
export const THICKNESS_UNITS = ["ply", "mil"] as const;

/** Todo lo que la web necesita saber de un producto. Es el contrato con kristall-web. */
export interface WebCatalogItem {
  codigo: string;
  nombre: string;
  linea: string;
  nicho: "autos" | "arquitectura";
  categoria: "standard" | "premium";
  tecnologia: string | null;
  vlt: number | null;
  uvr: number | null;
  ir: number | null;
  garantiaAnios: number | null;
  espesor: { valor: number; unidad: "ply" | "mil" } | null;
  /**
   * Precio final en dólares, con IVA. Null = sin precio publicado. `ars` es para
   * versiones de la web anteriores a diciembre 2026; la actual hace la cuenta con
   * `cotizacion`, que es donde vive el redondeo.
   */
  precio: { usd: number; usdAntes: number | null; ars: number | null; medida: string | null } | null;
  disponible: boolean;
  actualizadoEl: string;
}

/**
 * Una línea publicada. `logoVersion` no null = el CRM tiene su logo, en
 * `GET /api/public/catalog/lineas/<slug>/logo?v=<logoVersion>`. Null = la web
 * usa su archivo fijo (ver src/lib/web-line-logo.ts).
 */
export interface WebCatalogLine {
  slug: string;
  nombre: string;
  logoVersion: string | null;
}

export function isKristallBrand(brand: string | null | undefined): boolean {
  return !!brand && brand.toLowerCase().includes("kristall");
}

/** Lo que le falta a un producto para poder salir en la web, o null si nada. */
export function webPublishBlocker(p: { brand: string | null; sku: string | null; webLine: string | null }): string | null {
  if (!isKristallBrand(p.brand)) return "Solo se publican en la web los productos de marca Kristall.";
  if (!p.sku?.trim()) return "Para publicarlo en la web necesita SKU: es el código y la dirección de su ficha.";
  if (!p.webLine?.trim()) return "Para publicarlo en la web necesita la línea (ej. Klass, Keram X).";
  return null;
}

const fmtMeters = (n: number) => new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(n);

/** "30 m × 1,52 m", como figura en la lista de precios. */
function rollSize(p: { width: Prisma.Decimal | null; length: Prisma.Decimal | null }): string | null {
  const w = p.width != null ? Number(p.width) : null;
  const l = p.length != null ? Number(p.length) : null;
  if (!w || !l) return null;
  return `${fmtMeters(l)} m × ${fmtMeters(w)} m`;
}

function toItem(p: Product, rate: number | null): WebCatalogItem {
  const precio = webPrices(p);
  const unit = p.thicknessUnit === "ply" || p.thicknessUnit === "mil" ? p.thicknessUnit : null;
  return {
    codigo: p.sku!.trim(),
    nombre: p.name,
    linea: p.webLine!.trim(),
    nicho: p.category === "ARCHITECTURAL" ? "arquitectura" : "autos",
    categoria: p.webTier === "premium" ? "premium" : "standard",
    tecnologia: p.technology?.trim() || null,
    vlt: p.vlt,
    uvr: p.uvr,
    ir: p.ir,
    garantiaAnios: p.warrantyYears,
    espesor: p.thicknessValue != null && unit ? { valor: Number(p.thicknessValue), unidad: unit } : null,
    precio: precio && {
      usd: precio.usd,
      usdAntes: precio.antes,
      ars: usdToArs(precio.usd, rate),
      medida: rollSize(p),
    },
    disponible: p.stock > 0,
    actualizadoEl: p.updatedAt.toISOString(),
  };
}

const WEB_FIELDS = [
  "webPublished", "webPriceAuto", "webPriceUsd", "webLine", "webTier", "technology",
  "vlt", "uvr", "ir", "thicknessValue", "thicknessUnit", "warrantyYears",
] as const;

type WebFieldData = Pick<
  Prisma.ProductUpdateInput,
  (typeof WEB_FIELDS)[number]
>;

/**
 * Saca de un body de PATCH los campos de la web y los deja listos para Prisma.
 * Lo que no viene en el body no se toca; un texto vacío borra el valor.
 */
export function parseWebFields(body: Record<string, unknown>): { data: WebFieldData; error: string | null } {
  const data: Record<string, unknown> = {};
  const text = (v: unknown, max: number) => {
    const s = typeof v === "string" ? v.trim() : "";
    return s ? s.slice(0, max) : null;
  };
  const percent = (v: unknown, campo: string) => {
    if (v === null || v === "" || v === undefined) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error(`${campo} tiene que ser un número entero entre 0 y 100.`);
    return n;
  };
  try {
    for (const key of WEB_FIELDS) {
      if (!(key in body)) continue;
      const v = body[key];
      delete body[key];
      switch (key) {
        case "webPublished":
          data[key] = Boolean(v);
          break;
        case "webPriceAuto":
          data[key] = Boolean(v);
          break;
        case "webPriceUsd": {
          if (v === null || v === "") { data[key] = null; break; }
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) throw new Error("El precio de venta tiene que ser mayor a cero, o quedar vacío.");
          data[key] = round2(n);
          break;
        }
        case "webLine": data[key] = text(v, 100); break;
        case "technology": data[key] = text(v, 100); break;
        case "webTier":
          data[key] = (WEB_TIERS as readonly string[]).includes(v as string) ? v : null;
          break;
        case "thicknessUnit":
          data[key] = (THICKNESS_UNITS as readonly string[]).includes(v as string) ? v : null;
          break;
        case "vlt": data[key] = percent(v, "El VLT"); break;
        case "uvr": data[key] = percent(v, "El UVR"); break;
        case "ir": data[key] = percent(v, "El IR"); break;
        case "thicknessValue": {
          if (v === null || v === "") { data[key] = null; break; }
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) throw new Error("El espesor tiene que ser un número mayor a cero.");
          data[key] = n;
          break;
        }
        case "warrantyYears": {
          if (v === null || v === "") { data[key] = null; break; }
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0 || n > 50) throw new Error("Los años de garantía tienen que ser un número entero.");
          data[key] = n;
          break;
        }
      }
    }
  } catch (err) {
    return { data: {}, error: (err as Error).message };
  }
  return { data: data as WebFieldData, error: null };
}

/** `cotizacion`: el dólar BNA con que la web muestra los pesos. */
export async function getWebCatalog(): Promise<{
  generadoEl: string;
  productos: WebCatalogItem[];
  lineas: WebCatalogLine[];
  cotizacion: UsdRateInfo | null;
}> {
  await ensureUsdPrices();
  const [rows, logos, cotizacion] = await Promise.all([
    prisma.product.findMany({
      where: { webPublished: true, sku: { not: null }, webLine: { not: null } },
      orderBy: [{ category: "asc" }, { webLine: "asc" }, { vlt: "asc" }, { sku: "asc" }],
    }),
    logoVersionsBySlug(),
    getUsdRate(),
  ]);
  const productos = rows.filter((p) => webPublishBlocker(p) === null).map((p) => toItem(p, cotizacion?.venta ?? null));
  const lineas = new Map<string, WebCatalogLine>();
  for (const p of productos) {
    const slug = lineSlug(p.linea);
    if (slug && !lineas.has(slug)) lineas.set(slug, { slug, nombre: p.linea, logoVersion: logos.get(slug) ?? null });
  }
  const ultimo = rows.reduce((max, p) => (p.updatedAt > max ? p.updatedAt : max), new Date(0));
  return { generadoEl: (rows.length ? ultimo : new Date()).toISOString(), productos, lineas: [...lineas.values()], cotizacion };
}
