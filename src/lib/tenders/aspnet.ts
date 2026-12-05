/**
 * Lo poco de ASP.NET WebForms que hace falta para manejar COMPR.AR sin navegador.
 *
 * Cada acción de la página (buscar, cambiar de página, abrir un proceso) es un
 * POST del formulario entero con `__EVENTTARGET` apuntando al control que se
 * "clickeó". Para imitarla alcanza con reenviar los campos ocultos (sobre todo
 * `__VIEWSTATE`) y el valor elegido de cada `<select>`.
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
  // Los portales en PHP (Tucumán, La Rioja) escriben los acentos como entidades.
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú",
  ntilde: "ñ", Ntilde: "Ñ", uuml: "ü", Uuml: "Ü",
  ordm: "º", ordf: "ª", deg: "°", laquo: "«", raquo: "»",
  ndash: "–", mdash: "—", hellip: "…", iexcl: "¡", iquest: "¿",
};

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+|#39);/gi, (m, name) => ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? m);
}

/** Texto visible de un pedazo de HTML, con los espacios colapsados. */
export function textOf(html: string): string {
  return decodeEntities(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Los campos que el navegador mandaría si se enviara el formulario tal como está. */
export function formState(html: string): URLSearchParams {
  const form = new URLSearchParams();
  for (const m of html.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)) {
    const name = m[0].match(/name="([^"]*)"/)?.[1];
    if (!name) continue;
    form.set(decodeEntities(name), decodeEntities(m[0].match(/value="([^"]*)"/)?.[1] ?? ""));
  }
  for (const m of html.matchAll(/<select[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/gi)) {
    const options = m[2];
    const value =
      options.match(/<option[^>]*selected="selected"[^>]*value="([^"]*)"/i)?.[1] ??
      options.match(/<option[^>]*value="([^"]*)"[^>]*selected="selected"/i)?.[1] ??
      options.match(/<option[^>]*value="([^"]*)"/i)?.[1] ??
      "";
    form.set(decodeEntities(m[1]), decodeEntities(value));
  }
  return form;
}

/** El formulario listo para "clickear" un control. */
export function postback(html: string, target: string, fields: Record<string, string> = {}, argument = ""): URLSearchParams {
  const form = formState(html);
  form.set("__EVENTTARGET", target);
  form.set("__EVENTARGUMENT", argument);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
}

/** `action` del formulario resuelto contra la URL de la página. */
export function formAction(html: string, pageUrl: string): string {
  const action = html.match(/<form[^>]*action="([^"]*)"/i)?.[1];
  return action ? new URL(decodeEntities(action), pageUrl).toString() : pageUrl;
}

/** El contenido de la `<table id="…">` (sin tablas anidadas, que COMPR.AR no usa en las grillas). */
export function tableById(html: string, idSuffix: string): string | null {
  const re = new RegExp(`<table[^>]*id="[^"]*${idSuffix}"[^>]*>`, "i");
  const m = re.exec(html);
  if (!m) return null;
  const end = html.indexOf("</table>", m.index);
  return end < 0 ? null : html.slice(m.index, end);
}

/** Filas de datos de una grilla: cada una con sus celdas en HTML crudo. Saltea encabezado y paginador. */
export function gridRows(table: string): string[][] {
  const rows: string[][] = [];
  for (const tr of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    if (/<th[\s>]/i.test(tr[1])) continue;
    const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    if (cells.length < 3) continue; // el paginador es una fila de una celda con una tabla adentro
    rows.push(cells);
  }
  return rows;
}

/** El destino del `__doPostBack('…')` que hay en un pedazo de HTML. */
export function postbackTarget(html: string): string | null {
  const m = decodeEntities(html).match(/__doPostBack\('([^']+)'/);
  return m ? m[1] : null;
}

/** Números de página que ofrece el paginador de una grilla (`Page$2`, `Page$3`…). */
export function pagerPages(html: string): number[] {
  const pages = new Set<number>();
  for (const m of decodeEntities(html).matchAll(/'Page\$(\d+)'/g)) pages.add(Number(m[1]));
  return [...pages].sort((a, b) => a - b);
}

/** Texto de un `<span id="…lblX">` del detalle. */
export function labelText(html: string, idSuffix: string): string | null {
  const re = new RegExp(`<span[^>]*id="[^"]*${idSuffix}"[^>]*>([\\s\\S]*?)</span>`, "i");
  const m = re.exec(html);
  if (!m) return null;
  const t = textOf(m[1]);
  return t || null;
}
