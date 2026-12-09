/**
 * Logos de las líneas del catálogo de kristallfilm.com.
 *
 * Hasta diciembre 2026 los logos eran archivos fijos en el código de
 * kristall-web (`public/Productos/logo-linea/<slug>.svg`): una línea nueva
 * necesitaba un deploy de la web. Ahora se suben desde el modal de producto,
 * viven en la tabla `web_lines` y la web los lee por el catálogo público. El
 * archivo fijo sigue siendo el respaldo de la web para las líneas sin logo acá.
 *
 * La web pinta el logo en blanco sobre la foto (`brightness-0 invert`): sirve
 * cualquier color, pero el fondo tiene que ser transparente.
 *
 * Este archivo es puro (sin Prisma) para poder probarlo y usarlo en el modal.
 */

export const LOGO_MAX_BYTES = 300 * 1024;
export const LOGO_MIMES = ["image/svg+xml", "image/png"] as const;
export type LogoMime = (typeof LOGO_MIMES)[number];

/**
 * Slug de una línea. **Copia exacta de `slugify()` de kristall-web
 * (lib/catalogo.ts)**: es la clave con la que la web agrupa los productos y
 * pide el logo. Si cambia allá, cambia acá.
 */
export function lineSlug(nombre: string): string {
  return nombre
    .trim()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** ¿Es un slug de línea bien formado? Se chequea antes de usarlo en una URL o en la base. */
export function isLineSlug(s: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 120;
}

/**
 * Nombre del archivo fijo de la web para una línea. Cuatro líneas de nombre
 * compuesto quedaron con un archivo más corto que el slug; es la misma tabla
 * que ASSET_SLUG_OVERRIDES de kristall-web (lib/catalogo.ts).
 */
const WEB_ASSET_OVERRIDES: Record<string, string> = {
  "keram-x": "keramx",
  "kreflect-silver": "kreflect",
  "kwhite-matte": "kwhite",
  "kdecor-stripe": "kdecor",
};

export function webStaticLogoPath(slug: string): string {
  return `/Productos/logo-linea/${WEB_ASSET_OVERRIDES[slug] ?? slug}.svg`;
}

/** Lo que la web usa para no pedir un logo viejo de su caché: cambia con cada subida. */
export function logoVersion(updatedAt: Date): string {
  return updatedAt.getTime().toString(36);
}

export type LogoCheck = { ok: true; mime: LogoMime; bytes: Buffer } | { ok: false; error: string };

/** Lo que no puede tener un SVG que se publica: código, contenido embebido o recursos de afuera. */
const SVG_PROHIBIDO: { re: RegExp; motivo: string }[] = [
  { re: /<script/i, motivo: "tiene código (script)" },
  { re: /<foreignObject/i, motivo: "tiene contenido HTML embebido" },
  { re: /<(iframe|embed|object)\b/i, motivo: "tiene contenido embebido" },
  { re: /\son[a-z]+\s*=/i, motivo: "tiene eventos (onload, onclick…)" },
  { re: /javascript:/i, motivo: "tiene enlaces javascript:" },
  { re: /<!ENTITY|<!DOCTYPE/i, motivo: "tiene declaraciones DOCTYPE/ENTITY" },
  { re: /(?:href|src)\s*=\s*["']\s*(?:https?:)?\/\//i, motivo: "carga recursos de otro sitio" },
  { re: /@import|url\(\s*["']?\s*(?:https?:)?\/\//i, motivo: "carga estilos o recursos de otro sitio" },
];

const PNG_FIRMA = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * ¿El PNG puede tener fondo transparente? Mira el tipo de color del encabezado
 * (4 = gris con alfa, 6 = color con alfa) o un bloque tRNS (transparencia en
 * paleta). No mira los píxeles: un PNG con alfa y fondo opaco pasa igual.
 */
function pngTieneTransparencia(buf: Buffer): boolean {
  const colorType = buf[25];
  if (colorType === 4 || colorType === 6) return true;
  return buf.includes(Buffer.from("tRNS", "ascii"));
}

/**
 * Valida un logo subido. Se rechaza en vez de "limpiar": un SVG que hay que
 * corregir se vuelve a exportar, no se publica a medias.
 */
export function checkLogo(bytes: Buffer, declaredMime: string): LogoCheck {
  if (bytes.length === 0) return { ok: false, error: "El archivo está vacío." };
  if (bytes.length > LOGO_MAX_BYTES) {
    return { ok: false, error: `El logo pesa ${Math.round(bytes.length / 1024)} KB; el máximo es ${LOGO_MAX_BYTES / 1024} KB.` };
  }

  const esPng = PNG_FIRMA.every((b, i) => bytes[i] === b);
  if (esPng) {
    if (bytes.length < 33 || bytes.toString("ascii", 12, 16) !== "IHDR") return { ok: false, error: "El PNG está dañado." };
    if (!pngTieneTransparencia(bytes)) {
      return { ok: false, error: "El PNG no tiene fondo transparente. La web pinta el logo en blanco: con fondo, sale un rectángulo." };
    }
    return { ok: true, mime: "image/png", bytes };
  }

  if (declaredMime === "image/png") return { ok: false, error: "El archivo no es un PNG válido." };

  const texto = bytes.toString("utf8");
  if (!/<svg[\s>]/i.test(texto)) return { ok: false, error: "Solo se aceptan logos SVG o PNG con fondo transparente." };
  for (const { re, motivo } of SVG_PROHIBIDO) {
    if (re.test(texto)) return { ok: false, error: `El SVG ${motivo}. Exportalo de nuevo como SVG simple (solo formas).` };
  }
  return { ok: true, mime: "image/svg+xml", bytes };
}

/** "data:image/png;base64,..." → bytes y tipo declarado. */
export function parseDataUrl(dataUrl: string): { mime: string; bytes: Buffer } | null {
  const m = /^data:([a-z0-9.+/-]+)?(;base64)?,([\s\S]*)$/i.exec(dataUrl);
  if (!m) return null;
  const mime = (m[1] ?? "").toLowerCase();
  const bytes = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8");
  return { mime, bytes };
}

/**
 * Cabeceras para servir un logo. `sandbox` y `default-src 'none'`: aunque
 * alguien abra el SVG directo en el navegador, no puede ejecutar nada.
 */
export function logoHeaders(mime: string, cacheSeconds: number): Record<string, string> {
  return {
    "Content-Type": mime,
    "Cache-Control": `public, max-age=${cacheSeconds}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
}
