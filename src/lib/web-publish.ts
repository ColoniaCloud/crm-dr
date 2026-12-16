/**
 * La regla de qué productos salen en kristallfilm.com, sin base de datos: la usan
 * el catálogo público (web-catalog.ts, en el servidor) y la lista de productos
 * (en el navegador), así los dos dicen lo mismo.
 */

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

export type WebStatus =
  | { state: "published" }
  | { state: "unpublished"; reason: string };

/**
 * Si el producto se ve HOY en la web. Tiene que cumplir lo mismo que filtra
 * getWebCatalog(): activo, con el interruptor prendido y con lo mínimo cargado.
 * Si no, `reason` explica por qué no (sirve para el tooltip).
 */
export function webStatus(p: {
  active: boolean;
  webPublished: boolean;
  brand: string | null;
  sku: string | null;
  webLine: string | null;
}): WebStatus {
  if (!p.active) return { state: "unpublished", reason: "El producto está desactivado." };
  if (!p.webPublished) return { state: "unpublished", reason: "«Publicar en kristallfilm.com» está apagado." };
  const blocker = webPublishBlocker(p);
  if (blocker) return { state: "unpublished", reason: blocker };
  return { state: "published" };
}
