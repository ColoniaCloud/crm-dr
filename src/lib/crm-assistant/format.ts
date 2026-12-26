import type { AssistantApiResponse, AssistantTableAction } from "@/types/assistant";

/**
 * Pasa lo que contesta el asistente del CRM (pensado para la web: markdown,
 * tablas y botones de navegación) a un texto de WhatsApp.
 */

/** El tope de Meta para un texto es 4096. */
const MAX_TEXT = 4000;
const MAX_ROWS = 20;
/** Lugar para la tabla, dejando margen para el mensaje que la acompaña. */
const MAX_TABLE = 2800;

export function toWhatsApp({ message, action }: AssistantApiResponse): string {
  const parts = [plainMarkdown(message)];
  if (action?.type === "table") parts.push(tableText(action));
  if (action?.type === "navigate") parts.push(crmUrl(action.path));
  if (action?.type === "file" || action?.type === "price_update") parts.push("Esto se ve desde el CRM.");
  return clip(parts.filter(Boolean).join("\n\n"), MAX_TEXT);
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** WhatsApp usa un solo asterisco para la negrita y no tiene títulos ni enlaces con texto. */
function plainMarkdown(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1: $2")
    .trim();
}

/** Una línea por fila: el primer dato en negrita y los demás con su nombre. */
function tableText({ columns, rows }: AssistantTableAction): string {
  const [first, ...rest] = columns;
  const all = rows.slice(0, MAX_ROWS).map((row) => {
    const details = rest.flatMap((column) => {
      const value = String(row[column] ?? "").trim();
      return value && value !== "-" ? [`${column}: ${value}`] : [];
    });
    return `• ${[`*${first === "#" ? "#" : ""}${row[first] ?? "-"}*`, ...details].join(" · ")}`;
  });
  // Filas enteras: un importe cortado por la mitad se lee como otro importe.
  let size = 0;
  const lines = all.filter((line) => (size += line.length + 1) <= MAX_TABLE);
  const hidden = rows.length - lines.length;
  if (hidden > 0) lines.push(`…y ${hidden} más. Pedime algo más puntual o miralo en el CRM.`);
  return lines.join("\n");
}

export function crmUrl(path: string): string {
  return `${(process.env.NEXTAUTH_URL || "https://crm.kristallfilm.com").replace(/\/$/, "")}${path}`;
}
