/**
 * Quién puede qué en Canales (decisión 14 de CANALES.md).
 *
 * - Ver: un canal público lo ve cualquiera del equipo; uno privado y un directo,
 *   solo sus miembros; la conversación de un registro (Fase 3), quien puede ver
 *   ese registro.
 * - Escribir: solo los miembros. A un canal público uno se une con un clic.
 * - Crear canales: ADMIN y SUPERADMIN. Mensajes directos: todos.
 * - Administrar un canal (renombrar, sumar o quitar gente, archivar): quien lo
 *   creó o un SUPERADMIN. Los directos no se administran.
 * - Editar un mensaje: el autor, durante 15 minutos. Borrar: el autor o un
 *   SUPERADMIN.
 */

import { agentOwners } from "@/lib/agents/access";

export const EDIT_WINDOW_MS = 15 * 60 * 1000;

type ChannelLike = {
  kind: string;
  isPrivate: boolean;
  createdById: string;
  archivedAt?: Date | null;
  recordType?: string | null;
};

// ─── Conversaciones de registro (Fase 3) ─────────────────────────────────────

export const RECORD_TYPES = ["SALE", "CONTACT", "WARRANTY_CLAIM"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export function isRecordType(x: unknown): x is RecordType {
  return typeof x === "string" && (RECORD_TYPES as readonly string[]).includes(x);
}

/**
 * Quién ve cada tipo de registro, igual que sus pantallas: ventas y reclamos de
 * garantía, ADMIN y SUPERADMIN; contactos (leads, clientes, revendedores),
 * todos.
 */
export function canSeeRecordType(role: string | undefined, recordType: string | null | undefined): boolean {
  if (recordType === "CONTACT") return role === "OPERATOR" || role === "ADMIN" || role === "SUPERADMIN";
  if (recordType === "SALE" || recordType === "WARRANTY_CLAIM") return role === "ADMIN" || role === "SUPERADMIN";
  return false;
}

/** Los roles que ven un tipo de registro, para calcular a quién le habla un agente. */
export function rolesThatSee(recordType: string | null | undefined): string[] {
  return ["OPERATOR", "ADMIN", "SUPERADMIN"].filter((r) => canSeeRecordType(r, recordType));
}

export function canCreateChannels(role: string | undefined): boolean {
  return role === "ADMIN" || role === "SUPERADMIN";
}

export function canSeeChannel(channel: ChannelLike, isMember: boolean, role?: string): boolean {
  // La de un registro sigue al registro: si a alguien le bajan el rol, deja de verla aunque la siga.
  if (channel.kind === "RECORD") return canSeeRecordType(role, channel.recordType);
  if (isMember) return true;
  return channel.kind === "CHANNEL" && !channel.isPrivate;
}

/** Lo que cualquiera que puede verla puede leer (y por eso un agente responde para todos ellos). */
export function isOpenConversation(channel: { kind: string; isPrivate: boolean }): boolean {
  return (channel.kind === "CHANNEL" && !channel.isPrivate) || channel.kind === "RECORD";
}

export function canManageChannel(channel: ChannelLike, userId: string, role: string | undefined): boolean {
  if (channel.kind !== "CHANNEL") return false;
  return role === "SUPERADMIN" || channel.createdById === userId;
}

export function canEditMessage(
  message: { authorUserId: string | null; createdAt: Date; deletedAt: Date | null },
  userId: string,
  now = new Date()
): boolean {
  if (message.deletedAt || message.authorUserId !== userId) return false;
  return now.getTime() - message.createdAt.getTime() <= EDIT_WINDOW_MS;
}

export function canDeleteMessage(
  message: { authorUserId: string | null; deletedAt: Date | null },
  userId: string,
  role: string | undefined
): boolean {
  if (message.deletedAt) return false;
  return message.authorUserId === userId || role === "SUPERADMIN";
}

/** "Ventas Mayoristas" → "ventas-mayoristas". Vacío si no queda nada usable. */
export function normalizeChannelName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** La clave de un directo: los ids ordenados. El mismo grupo de personas, el mismo directo. */
export function directKeyFor(userIds: string[]): string {
  return [...new Set(userIds)].sort().join(",");
}

/** Por qué un agente no puede estar en esta conversación, o null si puede. */
export function agentBlockedIn(agent: { kind: string; visibleToUserIds?: unknown }, memberIds: string[], isPublic: boolean): string | null {
  if (agent.kind === "TEAM_SUPERVISOR") return "El Supervisor del equipo no entra a canales: su chat es el de Agentes.";
  if (agent.kind === "TENDER_SCOUT" && isPublic) {
    return "Tomás habla de licitaciones, que solo ven los SUPERADMIN: entra a canales privados y mensajes directos, no a públicos ni a fichas.";
  }
  const owners = agentOwners(agent);
  if (!owners) return null;
  if (isPublic || memberIds.some((id) => !owners.includes(id))) {
    return "Es un agente privado: solo puede estar donde todos los miembros sean sus dueños.";
  }
  return null;
}
