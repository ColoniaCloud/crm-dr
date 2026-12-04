/**
 * Quién puede qué en Canales (decisión 14 de CANALES.md).
 *
 * - Ver: un canal público lo ve cualquiera del equipo; uno privado y un directo,
 *   solo sus miembros.
 * - Escribir: solo los miembros. A un canal público uno se une con un clic.
 * - Crear canales: ADMIN y SUPERADMIN. Mensajes directos: todos.
 * - Administrar un canal (renombrar, sumar o quitar gente, archivar): quien lo
 *   creó o un SUPERADMIN. Los directos no se administran.
 * - Editar un mensaje: el autor, durante 15 minutos. Borrar: el autor o un
 *   SUPERADMIN.
 */

import { agentOwners } from "@/lib/agents/access";

export const EDIT_WINDOW_MS = 15 * 60 * 1000;

type ChannelLike = { kind: string; isPrivate: boolean; createdById: string; archivedAt?: Date | null };

export function canCreateChannels(role: string | undefined): boolean {
  return role === "ADMIN" || role === "SUPERADMIN";
}

export function canSeeChannel(channel: ChannelLike, isMember: boolean): boolean {
  if (isMember) return true;
  return channel.kind === "CHANNEL" && !channel.isPrivate;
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
  const owners = agentOwners(agent);
  if (!owners) return null;
  if (isPublic || memberIds.some((id) => !owners.includes(id))) {
    return "Es un agente privado: solo puede estar donde todos los miembros sean sus dueños.";
  }
  return null;
}
