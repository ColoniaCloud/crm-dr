/**
 * Menciones en los mensajes de Canales.
 *
 * En la base una mención es `<@idDeUsuario>`: si alguien cambia de nombre, los
 * mensajes viejos lo muestran con el nombre nuevo, y "@Carlos" no se confunde con
 * "@Carlos Pérez". En la caja de texto la persona ve y escribe `@Nombre`; al
 * mandar, `encodeMentions` cambia los nombres elegidos del autocompletado por su
 * id, y al editar `decodeMentions` hace la vuelta.
 *
 * Sin dependencias del servidor: lo usan la pantalla y la API.
 */

const MENTION_RE = /<@([a-z0-9]{10,40})>/g;

/** Ids mencionados en un contenido ya codificado, sin repetir y en orden. */
export function mentionedIds(content: string): string[] {
  const ids: string[] = [];
  for (const m of content.matchAll(MENTION_RE)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

export type MentionPick = { id: string; name: string };

/**
 * Cambia `@Nombre` por `<@id>` para cada persona elegida en el autocompletado.
 * Los nombres más largos van primero: si están "Ana" y "Ana María", "@Ana María"
 * no tiene que quedar como `<@ana> María`.
 */
export function encodeMentions(text: string, picks: MentionPick[]): string {
  const sorted = [...picks].sort((a, b) => b.name.length - a.name.length);
  let out = text;
  for (const p of sorted) {
    const escaped = p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Que no siga una letra: "@Ana" no se come el principio de "@Anabela".
    out = out.replace(new RegExp(`@${escaped}(?![\\p{L}\\p{N}])`, "gu"), `<@${p.id}>`);
  }
  return out;
}

/** La vuelta de `encodeMentions`, para poner un mensaje en la caja al editarlo. */
export function decodeMentions(content: string, names: Record<string, string>): { text: string; picks: MentionPick[] } {
  const picks: MentionPick[] = [];
  const text = content.replace(MENTION_RE, (_, id: string) => {
    const name = names[id];
    if (!name) return "@alguien";
    if (!picks.some((p) => p.id === id)) picks.push({ id, name });
    return `@${name}`;
  });
  return { text, picks };
}

/** Texto plano para avisos y vistas previas: las menciones con el nombre. */
export function plainText(content: string, names: Record<string, string>): string {
  return content.replace(MENTION_RE, (_, id: string) => `@${names[id] ?? "alguien"}`);
}

export type ContentPart =
  | { kind: "text"; text: string }
  | { kind: "mention"; userId: string }
  | { kind: "link"; href: string; text: string };

/**
 * Parte el contenido para dibujarlo: texto, menciones y links. Los links son
 * direcciones web y referencias a registros del CRM ("venta #123",
 * "presupuesto #45"), que van por `/api/channels/resolve` porque el mensaje tiene
 * el número y la ficha se abre por id.
 */
export function parseContent(content: string): ContentPart[] {
  const re = /<@([a-z0-9]{10,40})>|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|\b(venta|presupuesto)\s+#(\d{1,9})\b/gi;
  const parts: ContentPart[] = [];
  let last = 0;
  for (const m of content.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ kind: "text", text: content.slice(last, at) });
    if (m[1]) parts.push({ kind: "mention", userId: m[1] });
    else if (m[2]) parts.push({ kind: "link", href: m[2], text: m[2] });
    else {
      const type = m[3].toLowerCase() === "venta" ? "sale" : "quote";
      parts.push({ kind: "link", href: `/api/channels/resolve?type=${type}&number=${m[4]}`, text: m[0] });
    }
    last = at + m[0].length;
  }
  if (last < content.length) parts.push({ kind: "text", text: content.slice(last) });
  return parts;
}
