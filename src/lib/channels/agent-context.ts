import type Anthropic from "@anthropic-ai/sdk";
import { plainText } from "@/lib/channels/mentions";

/**
 * Lo que un agente ve de una conversación cuando lo mencionan (Fase 2 de
 * CANALES.md). Sin base de datos: recibe filas y devuelve el historial, para
 * poder probarlo.
 */

/** Hasta cuántos mensajes para atrás lee el agente (incluido el que lo menciona). */
export const AGENT_CONTEXT_MESSAGES = 20;

/** Cuántos agentes contestan un mismo mensaje como máximo. */
export const MAX_AGENTS_PER_MESSAGE = 2;

const ROLE_RANK: Record<string, number> = { OPERATOR: 0, ADMIN: 1, SUPERADMIN: 2 };

/**
 * El rol que menos ve de la lista (decisión 6). Un rol desconocido cuenta como
 * el más bajo: ante la duda, se muestra menos.
 */
export function lowestRole(roles: string[]): string {
  let lowest = "SUPERADMIN";
  for (const r of roles) {
    if ((ROLE_RANK[r] ?? -1) < (ROLE_RANK[lowest] ?? -1)) lowest = r in ROLE_RANK ? r : "OPERATOR";
  }
  return lowest;
}

/**
 * Tapa emails, teléfonos y documentos de lo que escribió la gente antes de
 * mandárselo al modelo (decisión 9; la 4 de AGENTES.md: la IA no ve datos de
 * contacto). No toca montos (`$ 12.345.678`), números de venta (`#123`) ni
 * fechas.
 */
export function redactContactData(text: string): string {
  return (
    text
      .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "[email]")
      // CUIT/CUIL: 20-12345678-3.
      .replace(/\b\d{2}-\d{7,8}-\d\b/g, "[documento]")
      // DNI con puntos (12.345.678), salvo que sea un monto ($ o US$ delante).
      .replace(/(?<!\$\s?)(?<![\d.,])\b\d{1,2}\.\d{3}\.\d{3}\b(?![.,]\d)/g, "[documento]")
      // Teléfonos: 8 o más dígitos, con +, espacios, guiones o paréntesis en el
      // medio. Una fecha (2026-12-04) no es un teléfono.
      .replace(/(?<![\w$#.,])\+?\(?\d[\d\s()-]{6,}\d(?!\w)(?![.,]\d)/g, (m) =>
        m.replace(/\D/g, "").length >= 8 && !/^\d{4}-\d{2}-\d{2}$/.test(m.trim()) ? "[teléfono]" : m
      )
  );
}

/** ¿`a` ve más que `b`? */
export function roleAbove(a: string, b: string): boolean {
  return (ROLE_RANK[a] ?? -1) > (ROLE_RANK[b] ?? -1);
}

export interface ContextRow {
  authorUserId: string | null;
  authorAgentId: string | null;
  authorName: string;
  content: string;
  /** Tarjetas de un agente; de acá sale el rastro de consultas. */
  attachments: unknown;
  /** Con qué rol respondió un agente. */
  audienceRole?: string | null;
}

const ANSWER_FOR_HIGHER = "(Respuesta dada cuando en la conversación había solo personas con más permisos. No la repitas ni la resumas.)";

/**
 * Arma los turnos para el modelo. Lo del agente que responde va como
 * "assistant" (con el rastro de lo que consultó, igual que en `/agents`); todo
 * lo demás —personas y otros agentes— como "user" con `[nombre]` adelante. Las
 * menciones se escriben con el nombre y lo de las personas pasa por
 * `redactContactData`.
 *
 * Una respuesta de agente dada para un público que veía más que el de ahora
 * (antes de que entrara un OPERATOR, por ejemplo) llega tapada: si no, el agente
 * la repite y saltea `audienceVeto`.
 *
 * Turnos seguidos del mismo lado se juntan, y el historial arranca con un turno
 * de usuario (lo pide la API).
 */
export function buildAgentHistory(
  rows: ContextRow[],
  agentId: string,
  names: Record<string, string>,
  audienceRole?: string
): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const r of rows) {
    const own = r.authorAgentId === agentId;
    const hidden = Boolean(r.authorAgentId && r.audienceRole && audienceRole && roleAbove(r.audienceRole, audienceRole));
    let text: string;
    if (hidden) {
      text = own ? ANSWER_FOR_HIGHER : `[${r.authorName} (agente)] ${ANSWER_FOR_HIGHER}`;
    } else if (own) {
      const cards = Array.isArray(r.attachments) ? (r.attachments as { type?: string; calls?: string[] }[]) : [];
      const trace = cards.find((c) => c.type === "trace");
      const calls = trace?.calls?.length ? `(Consultas que hice: ${trace.calls.join(" · ")})\n` : "";
      text = `${calls}${r.content}`;
    } else {
      const who = r.authorAgentId ? `${r.authorName} (agente)` : r.authorName;
      const body = plainText(r.content, names);
      text = `[${who}] ${r.authorAgentId ? body : redactContactData(body)}`;
    }
    const role = own ? "assistant" : "user";
    const prev = out[out.length - 1];
    if (prev && prev.role === role && typeof prev.content === "string") prev.content = `${prev.content}\n\n${text}`;
    else out.push({ role, content: text });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}
