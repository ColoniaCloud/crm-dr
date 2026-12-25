import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { Change } from "@/lib/crm-assistant/changes";
import { prisma } from "@/lib/prisma";
import { peerKey } from "@/lib/whatsapp/peer";

/**
 * Lo que quedó a medio hacer con cada número, para entender el mensaje que
 * sigue y para que un botón viejo no haga nada.
 */

/** La visita que se está armando. */
export type VisitDraft = {
  client: string | null;
  date: string | null;
  time: string | null;
  notes: string | null;
  /** Las fichas que se le ofrecieron, en el orden de los botones. */
  options: string[];
  /** Lo último que se le preguntó. */
  question: string | null;
};

/** Un resultado que puede ser de más de una visita. */
export type UnassignedResult = { text: string; noticeIds: string[] };

/** Un cambio en el CRM que espera el botón de Sí. */
export type PendingChange = {
  change: Change;
  /** Lo que se le mostró, para poder repetirlo. */
  summary: string;
  /** Con qué usuario se pidió: si el número cambió de usuario, no vale. */
  userId: string;
};

/** Lo último que se habló con el asistente del CRM, para que entienda "¿y el mes pasado?". */
export type Talk = { turns: { role: "user" | "assistant"; content: string }[] };

type SessionData = { visita: VisitDraft; resultado: UnassignedResult; cambio: PendingChange; charla: Talk };
type Kind = keyof SessionData;

const HOUR_MS = 60 * 60 * 1000;
/** Un cambio vence rápido: lo que se le mostró (stock, saldos) envejece. */
const TTL_MS: Record<Kind, number> = {
  visita: 24 * HOUR_MS,
  resultado: 24 * HOUR_MS,
  cambio: HOUR_MS,
  charla: 2 * HOUR_MS,
};

const idOf = (kind: Kind, from: string) => `${kind}:${peerKey(from)}`;

export async function loadSession<K extends Kind>(
  kind: K,
  from: string,
  now: Date
): Promise<{ token: string; data: SessionData[K] } | null> {
  const row = await prisma.whatsAppAssistantSession.findUnique({ where: { id: idOf(kind, from) } });
  if (!row || row.expiresAt <= now) return null;
  return { token: row.token, data: row.data as unknown as SessionData[K] };
}

/** Guarda y devuelve la llave nueva: los botones de antes dejan de valer. */
export async function saveSession<K extends Kind>(kind: K, from: string, data: SessionData[K], now: Date): Promise<string> {
  const token = randomBytes(8).toString("hex");
  const fields = {
    token,
    data: data as unknown as Prisma.InputJsonValue,
    expiresAt: new Date(now.getTime() + TTL_MS[kind]),
  };
  const id = idOf(kind, from);
  await prisma.whatsAppAssistantSession.upsert({ where: { id }, create: { id, ...fields }, update: fields });
  return token;
}

/** Devuelve si había algo pendiente. */
export async function dropSession(kind: Kind, from: string): Promise<boolean> {
  const { count } = await prisma.whatsAppAssistantSession.deleteMany({ where: { id: idOf(kind, from) } });
  return count > 0;
}

/**
 * Se queda con lo pendiente para hacerlo una sola vez: de dos toques seguidos
 * en el mismo botón, uno solo recibe los datos.
 */
export async function takeSession<K extends Kind>(
  kind: K,
  from: string,
  token: string,
  now: Date
): Promise<SessionData[K] | null> {
  const session = await loadSession(kind, from, now);
  if (!session || session.token !== token) return null;
  const { count } = await prisma.whatsAppAssistantSession.deleteMany({ where: { id: idOf(kind, from), token } });
  return count === 1 ? session.data : null;
}
