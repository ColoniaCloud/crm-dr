import { Prisma, type Agent, type Channel, type ChannelMessage } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createNotifications } from "@/lib/push";
import { escapeHtml } from "@/lib/notifications";
import {
  canCreateChannels,
  canDeleteMessage,
  canEditMessage,
  canManageChannel,
  canSeeChannel,
  canSeeRecordType,
  directKeyFor,
  type RecordType,
  normalizeChannelName,
} from "@/lib/channels/access";
import { MAX_MESSAGE_LENGTH } from "@/lib/channels/limits";
import { ChannelError } from "@/lib/channels/errors";
import { canApproveAgentActions, canChatWithAgent, canConfigureAgents } from "@/lib/agents/access";
import { STALE_PENDING_MS, agentsForViewer, linkedAgentIds, mentionableRecordAgents, queueAgentReplies } from "@/lib/channels/agents";
import { loadRecord } from "@/lib/channels/records";
import { mentionedIds, plainText } from "@/lib/channels/mentions";
import type {
  AgentCardDto,
  ChannelDetail,
  ChannelMessageDto,
  ChannelSummary,
  MessagesPage,
  UnreadTotals,
} from "@/lib/channels/types";

/**
 * Canales: el chat del equipo dentro del CRM (CANALES.md). Fase 1: personas;
 * Fase 2: agentes que contestan cuando se los menciona (ver `agents.ts`); Fase 3:
 * la conversación de una venta, un contacto o un reclamo (ver `records.ts`). Las rutas de `/api/channels` son finas: validan la sesión y llaman
 * acá. Todo lo que decide permisos pasa por `access.ts`.
 */

const PAGE_SIZE = 50;

export interface Viewer {
  userId: string;
  name: string;
  role: string;
}

export { ChannelError };

const channelLink = (channelId: string) => `/canales?c=${channelId}`;

// ─── Lectura ────────────────────────────────────────────────────────────────

type CountRow = { channelId: string; unread: bigint | number; mentions: bigint | number | null };

/** No leídos y menciones sin leer por canal, de los canales donde la persona es miembro. */
async function unreadByChannel(userId: string): Promise<Map<string, { unread: number; mentions: number }>> {
  const rows = await prisma.$queryRaw<CountRow[]>`
    SELECT m.channelId AS channelId,
           COUNT(*) AS unread,
           SUM(CASE WHEN JSON_CONTAINS(JSON_EXTRACT(m.mentions, '$.userIds'), JSON_QUOTE(${userId})) THEN 1 ELSE 0 END) AS mentions
    FROM channel_messages m
    JOIN channel_members cm ON cm.channelId = m.channelId AND cm.userId = ${userId}
    JOIN channels c ON c.id = m.channelId AND c.archivedAt IS NULL
    WHERE m.deletedAt IS NULL
      AND (m.authorUserId IS NULL OR m.authorUserId <> ${userId})
      AND (cm.lastReadAt IS NULL OR m.createdAt > cm.lastReadAt)
    GROUP BY m.channelId`;
  return new Map(rows.map((r) => [r.channelId, { unread: Number(r.unread), mentions: Number(r.mentions ?? 0) }]));
}

/** Para el menú: los no leídos de canales no silenciados, y todas las menciones sin leer. */
export async function unreadTotals(userId: string): Promise<UnreadTotals> {
  const [counts, muted] = await Promise.all([
    unreadByChannel(userId),
    prisma.channelMember.findMany({ where: { userId, muted: true }, select: { channelId: true } }),
  ]);
  const mutedIds = new Set(muted.map((m) => m.channelId));
  let unread = 0;
  let mentions = 0;
  for (const [channelId, c] of counts) {
    if (!mutedIds.has(channelId)) unread += c.unread;
    mentions += c.mentions;
  }
  return { unread, mentions };
}

type ChannelWithMembers = Channel & { members: { userId: string; muted: boolean; user: { name: string } }[] };

function summarize(
  c: ChannelWithMembers,
  viewer: Viewer,
  counts: Map<string, { unread: number; mentions: number }>
): ChannelSummary {
  const me = c.members.find((m) => m.userId === viewer.userId);
  const others = c.members.filter((m) => m.userId !== viewer.userId).map((m) => m.user.name);
  const title =
    c.kind === "DIRECT" ? (others.length ? others.join(", ") : `${viewer.name} (vos)`) : (c.name ?? "sin-nombre");
  // En un registro, "miembro" es quien la sigue: escribió o la abrió para escribir.
  const n = counts.get(c.id);
  return {
    id: c.id,
    kind: c.kind,
    title,
    description: c.description,
    isPrivate: c.isPrivate,
    isMember: Boolean(me),
    muted: me?.muted ?? false,
    unread: n?.unread ?? 0,
    mentions: n?.mentions ?? 0,
    memberCount: c.members.length,
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    recordType: c.recordType,
  };
}

const membersInclude = {
  members: { select: { userId: true, muted: true, user: { select: { name: true } } } },
} satisfies Prisma.ChannelInclude;

/**
 * Los canales y directos de la persona, más los canales públicos a los que
 * todavía no se unió (para "Explorar"). Sin archivados.
 */
export async function listChannels(viewer: Viewer): Promise<ChannelSummary[]> {
  const [channels, counts] = await Promise.all([
    prisma.channel.findMany({
      where: {
        archivedAt: null,
        OR: [
          { kind: { in: ["CHANNEL", "DIRECT"] }, members: { some: { userId: viewer.userId } } },
          { kind: "CHANNEL", isPrivate: false },
          // Las de registros, solo las que sigue y mientras pueda ver ese tipo de registro.
          { kind: "RECORD", members: { some: { userId: viewer.userId } } },
        ],
      },
      include: membersInclude,
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    }),
    unreadByChannel(viewer.userId),
  ]);
  return channels
    .filter((c) => canSeeChannel(c, c.members.some((m) => m.userId === viewer.userId), viewer.role))
    .map((c) => summarize(c, viewer, counts));
}

/** El canal, si quien mira lo puede ver; si no, 404 (no se dice que existe). */
async function loadVisible(channelId: string, viewer: Viewer): Promise<ChannelWithMembers> {
  const c = await prisma.channel.findUnique({ where: { id: channelId }, include: membersInclude });
  const isMember = Boolean(c?.members.some((m) => m.userId === viewer.userId));
  if (!c || !canSeeChannel(c, isMember, viewer.role)) throw new ChannelError(404, "No existe ese canal");
  return c;
}

export async function getChannel(channelId: string, viewer: Viewer): Promise<ChannelDetail> {
  const c = await loadVisible(channelId, viewer);
  const [counts, users, agents] = await Promise.all([
    unreadByChannel(viewer.userId),
    prisma.user.findMany({
      where: { id: { in: c.members.map((m) => m.userId) } },
      select: { id: true, name: true, role: true },
      orderBy: { name: "asc" },
    }),
    agentsForViewer(c, viewer),
  ]);
  return {
    ...summarize(c, viewer, counts),
    members: users,
    canManage: canManageChannel(c, viewer.userId, viewer.role),
    createdById: c.createdById,
    archived: Boolean(c.archivedAt),
    recordHref: c.kind === "RECORD" && c.recordType && c.recordId ? ((await loadRecord(c.recordType as RecordType, c.recordId))?.href ?? null) : null,
    ...agents,
  };
}

function toDto(m: ChannelMessage, viewer: Viewer, now: Date, agents: Map<string, Agent>): ChannelMessageDto {
  const agent = m.authorAgentId ? agents.get(m.authorAgentId) : undefined;
  const configure = agent ? canConfigureAgents(viewer.role, agent, viewer.userId) : false;
  const stale = m.status === "PENDING" && now.getTime() - m.updatedAt.getTime() > STALE_PENDING_MS;
  // El rastro de consultas no se dibuja: vuelve en el historial del agente.
  const cards = (Array.isArray(m.attachments) ? (m.attachments as AgentCardDto[]) : []).filter((c) => c?.type !== "trace");
  return {
    id: m.id,
    authorUserId: m.authorUserId,
    authorAgentId: m.authorAgentId,
    authorName: m.authorName,
    content: m.deletedAt ? "" : m.content,
    deleted: Boolean(m.deletedAt),
    edited: Boolean(m.editedAt),
    canEdit: canEditMessage(m, viewer.userId, now),
    canDelete: canDeleteMessage(m, viewer.userId, viewer.role),
    createdAt: m.createdAt.toISOString(),
    status: stale ? "FAILED" : m.status,
    error: stale ? "La respuesta quedó colgada." : m.error,
    cards: m.deletedAt ? [] : cards,
    agentPermissions: agent
      ? {
          approve: canApproveAgentActions(viewer.role, agent, viewer.userId),
          configure,
          chat: canChatWithAgent(viewer.role, agent, viewer.userId),
        }
      : null,
    costUsd: configure && m.status === "DONE" ? Number(m.costUsd) : null,
    canRetry: Boolean(agent) && (m.status === "FAILED" || stale) && canChatWithAgent(viewer.role, agent!, viewer.userId),
  };
}

/** Los mensajes listos para la pantalla, con los agentes que los escribieron. */
async function toDtos(rows: ChannelMessage[], viewer: Viewer): Promise<ChannelMessageDto[]> {
  const ids = [...new Set(rows.map((r) => r.authorAgentId).filter((x): x is string => Boolean(x)))];
  const agents = ids.length ? await prisma.agent.findMany({ where: { id: { in: ids } } }) : [];
  const byId = new Map(agents.map((a) => [a.id, a]));
  const now = new Date();
  return rows.map((m) => toDto(m, viewer, now, byId));
}

/** Nombres de las personas y agentes mencionados en los mensajes. */
async function namesFor(contents: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(contents.flatMap(mentionedIds))];
  if (!ids.length) return {};
  const [users, agents] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    prisma.agent.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  ]);
  return Object.fromEntries([...users, ...agents].map((u) => [u.id, u.name]));
}

/**
 * Mensajes de un canal.
 * - Sin parámetros: los últimos 50.
 * - `before`: los 50 anteriores a esa fecha (scroll hacia arriba).
 * - `since`: lo que se creó, editó o borró desde esa fecha (la consulta de cada
 *   pocos segundos). Puede repetir alguno: la pantalla los junta por id.
 */
export async function listMessages(
  channelId: string,
  viewer: Viewer,
  opts: { before?: Date; since?: Date }
): Promise<MessagesPage> {
  await loadVisible(channelId, viewer);
  const now = new Date();
  const base = { channelId, parentId: null };

  let rows;
  let hasMore = false;
  if (opts.since) {
    rows = await prisma.channelMessage.findMany({
      where: { ...base, updatedAt: { gte: opts.since } },
      orderBy: { createdAt: "asc" },
      take: 200,
    });
  } else {
    const desc = await prisma.channelMessage.findMany({
      where: { ...base, ...(opts.before ? { createdAt: { lt: opts.before } } : {}) },
      orderBy: { createdAt: "desc" },
      take: PAGE_SIZE + 1,
    });
    hasMore = desc.length > PAGE_SIZE;
    rows = desc.slice(0, PAGE_SIZE).reverse();
  }

  return {
    messages: await toDtos(rows, viewer),
    names: await namesFor(rows.filter((m) => !m.deletedAt).map((m) => m.content)),
    hasMore,
    serverTime: now.toISOString(),
  };
}

// ─── Canales y directos ─────────────────────────────────────────────────────

/** Ids de usuarios activos entre los pedidos. */
async function activeUserIds(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const users = await prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } });
  return users.map((u) => u.id);
}

async function nameTaken(name: string, exceptId?: string): Promise<boolean> {
  const hit = await prisma.channel.findFirst({
    where: { kind: "CHANNEL", name, archivedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  return Boolean(hit);
}

export async function createChannel(
  input: { name: string; description?: string | null; isPrivate?: boolean; memberIds?: string[] },
  viewer: Viewer
): Promise<{ id: string; name: string }> {
  if (!canCreateChannels(viewer.role)) throw new ChannelError(403, "Solo ADMIN y SUPERADMIN pueden crear canales");
  const name = normalizeChannelName(input.name);
  if (name.length < 2) throw new ChannelError(400, "El nombre tiene que tener al menos 2 letras o números");
  if (await nameTaken(name)) throw new ChannelError(409, `Ya existe un canal #${name}`);

  const memberIds = await activeUserIds([...new Set([viewer.userId, ...(input.memberIds ?? [])])]);
  const channel = await prisma.channel.create({
    data: {
      kind: "CHANNEL",
      name,
      description: input.description?.trim() || null,
      isPrivate: Boolean(input.isPrivate),
      createdById: viewer.userId,
      members: { create: memberIds.map((userId) => ({ userId, lastReadAt: new Date() })) },
    },
    select: { id: true, name: true },
  });
  return { id: channel.id, name: channel.name ?? name };
}

/** El directo con esas personas: el que ya existe o uno nuevo. Quien lo pide siempre está. */
export async function openDirect(otherUserIds: string[], viewer: Viewer): Promise<{ id: string }> {
  const ids = await activeUserIds([...new Set([viewer.userId, ...otherUserIds])]);
  if (!ids.includes(viewer.userId)) ids.push(viewer.userId);
  if (ids.length > 9) throw new ChannelError(400, "Un mensaje directo es de hasta 9 personas; para más, un canal");
  const key = directKeyFor(ids);

  const existing = await prisma.channel.findFirst({
    where: { kind: "DIRECT", directKey: key, archivedAt: null },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  return prisma.channel.create({
    data: {
      kind: "DIRECT",
      directKey: key,
      createdById: viewer.userId,
      members: { create: ids.map((userId) => ({ userId })) },
    },
    select: { id: true },
  });
}

export async function joinChannel(channelId: string, viewer: Viewer): Promise<void> {
  const c = await loadVisible(channelId, viewer);
  if (c.archivedAt) throw new ChannelError(409, "El canal está archivado");
  if (c.members.some((m) => m.userId === viewer.userId)) return;
  await prisma.channelMember.create({ data: { channelId, userId: viewer.userId, lastReadAt: new Date() } });
}

export async function leaveChannel(channelId: string, viewer: Viewer): Promise<void> {
  const c = await loadVisible(channelId, viewer);
  if (c.kind === "DIRECT") throw new ChannelError(400, "De un mensaje directo no se sale");
  await prisma.channelMember.deleteMany({ where: { channelId, userId: viewer.userId } });
}

export async function updateChannel(
  channelId: string,
  input: {
    name?: string;
    description?: string | null;
    addMemberIds?: string[];
    removeMemberIds?: string[];
    archived?: boolean;
  },
  viewer: Viewer
): Promise<void> {
  const c = await loadVisible(channelId, viewer);
  if (!canManageChannel(c, viewer.userId, viewer.role)) {
    throw new ChannelError(403, "Solo quien creó el canal o un SUPERADMIN puede cambiarlo");
  }

  const data: Prisma.ChannelUpdateInput = {};
  if (input.name !== undefined) {
    const name = normalizeChannelName(input.name);
    if (name.length < 2) throw new ChannelError(400, "El nombre tiene que tener al menos 2 letras o números");
    if (name !== c.name && (await nameTaken(name, c.id))) throw new ChannelError(409, `Ya existe un canal #${name}`);
    data.name = name;
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null;
  if (input.archived !== undefined) {
    if (!input.archived && c.name && (await nameTaken(c.name, c.id))) {
      throw new ChannelError(409, `Ya hay otro canal #${c.name}: renombrá uno de los dos antes de desarchivar`);
    }
    data.archivedAt = input.archived ? new Date() : null;
  }

  const current = new Set(c.members.map((m) => m.userId));
  const toAdd = (await activeUserIds(input.addMemberIds ?? [])).filter((id) => !current.has(id));
  const toRemove = (input.removeMemberIds ?? []).filter((id) => current.has(id));

  await prisma.$transaction([
    prisma.channel.update({ where: { id: channelId }, data }),
    ...(toAdd.length
      ? [prisma.channelMember.createMany({ data: toAdd.map((userId) => ({ channelId, userId })) })]
      : []),
    ...(toRemove.length
      ? [prisma.channelMember.deleteMany({ where: { channelId, userId: { in: toRemove } } })]
      : []),
  ]);
}

export async function markRead(channelId: string, viewer: Viewer): Promise<void> {
  await prisma.channelMember.updateMany({
    where: { channelId, userId: viewer.userId },
    data: { lastReadAt: new Date() },
  });
}

export async function setMuted(channelId: string, muted: boolean, viewer: Viewer): Promise<void> {
  const r = await prisma.channelMember.updateMany({ where: { channelId, userId: viewer.userId }, data: { muted } });
  if (r.count === 0) throw new ChannelError(404, "No sos miembro de ese canal");
}

// ─── Mensajes ───────────────────────────────────────────────────────────────

function cleanContent(raw: unknown): string {
  const content = typeof raw === "string" ? raw.replace(/\r\n/g, "\n").trim() : "";
  if (!content) throw new ChannelError(400, "El mensaje está vacío");
  if (content.length > MAX_MESSAGE_LENGTH) {
    throw new ChannelError(400, `El mensaje es demasiado largo (máximo ${MAX_MESSAGE_LENGTH} caracteres)`);
  }
  return content;
}

type Mentions = { userIds: string[]; agentIds: string[] };

/**
 * De los mencionados: las personas que pueden leer el canal (en uno privado o un
 * directo, solo sus miembros; en uno público, cualquiera activo) y los agentes
 * sumados a la conversación.
 */
async function validMentions(c: ChannelWithMembers, content: string, viewer: Viewer): Promise<Mentions> {
  const ids = mentionedIds(content);
  if (!ids.length) return { userIds: [], agentIds: [] };
  if (c.kind === "RECORD") {
    // En un registro no se suman agentes: vale cualquiera que quien escribe pueda mencionar.
    const agents = new Set((await mentionableRecordAgents(viewer)).map((a) => a.id));
    const people = ids.filter((id) => !agents.has(id));
    const users = await prisma.user.findMany({
      where: { id: { in: people }, deletedAt: null },
      select: { id: true, role: true },
    });
    return {
      userIds: users.filter((u) => canSeeRecordType(u.role, c.recordType)).map((u) => u.id),
      agentIds: ids.filter((id) => agents.has(id)),
    };
  }
  const linked = await linkedAgentIds(c.id);
  const agentIds = ids.filter((id) => linked.has(id));
  const people = ids.filter((id) => !linked.has(id));
  if (c.kind === "CHANNEL" && !c.isPrivate) return { userIds: await activeUserIds(people), agentIds };
  const members = new Set(c.members.map((m) => m.userId));
  return { userIds: people.filter((id) => members.has(id)), agentIds };
}

const mentionsJson = (m: Mentions) =>
  m.userIds.length || m.agentIds.length
    ? { userIds: m.userIds, ...(m.agentIds.length ? { agentIds: m.agentIds } : {}) }
    : undefined;

/**
 * Avisos en la campana. Mencionar avisa siempre (salvo a uno mismo). Un directo
 * avisa a los demás, una sola vez mientras el aviso anterior siga sin leer, y no
 * si lo silenciaron.
 */
async function notify(
  c: ChannelWithMembers,
  viewer: Viewer,
  content: string,
  newMentions: string[],
  opts: { directNotice: boolean } = { directNotice: true }
): Promise<void> {
  const names = await namesFor([content]);
  const preview = plainText(content, names);
  const short = escapeHtml(preview.length > 140 ? `${preview.slice(0, 140)}…` : preview);
  const link = channelLink(c.id);
  const where = c.kind === "DIRECT" ? "un mensaje directo" : c.kind === "RECORD" ? `la conversación de ${c.name}` : `#${c.name}`;

  const mentioned = newMentions.filter((id) => id !== viewer.userId);
  const rows: Prisma.NotificationCreateManyInput[] = mentioned.map((userId) => ({
    userId,
    type: "CHANNEL_MENTION",
    title: `${viewer.name} te mencionó en ${where}`,
    message: short,
    link,
  }));

  if (c.kind === "DIRECT" && opts.directNotice) {
    const targets = c.members.filter((m) => m.userId !== viewer.userId && !m.muted && !mentioned.includes(m.userId));
    if (targets.length) {
      const pending = await prisma.notification.findMany({
        where: { userId: { in: targets.map((t) => t.userId) }, type: "CHANNEL_DIRECT", link, read: false },
        select: { userId: true },
      });
      const already = new Set(pending.map((p) => p.userId));
      for (const t of targets) {
        if (already.has(t.userId)) continue;
        rows.push({ userId: t.userId, type: "CHANNEL_DIRECT", title: `Mensaje de ${viewer.name}`, message: short, link });
      }
    }
  }

  if (rows.length) await createNotifications(rows);
}

/**
 * Guarda el mensaje y, si menciona agentes sumados, deja sus respuestas en
 * PENDING. La ruta corre esas respuestas en segundo plano (`replyIds`) con
 * `runAgentReply`, después de contestar.
 */
export async function postMessage(
  channelId: string,
  rawContent: unknown,
  viewer: Viewer
): Promise<{ message: ChannelMessageDto; replies: ChannelMessageDto[]; replyIds: string[] }> {
  const c = await loadVisible(channelId, viewer);
  if (c.archivedAt) throw new ChannelError(409, "El canal está archivado");
  const content = cleanContent(rawContent);
  if (!c.members.some((m) => m.userId === viewer.userId)) {
    if (c.kind !== "RECORD") throw new ChannelError(403, "Uníte al canal para escribir");
    // Escribir en la conversación de un registro es empezar a seguirla.
    await prisma.channelMember.create({ data: { channelId, userId: viewer.userId } });
    c.members.push({ userId: viewer.userId, muted: false, user: { name: viewer.name } });
  }
  const mentions = await validMentions(c, content, viewer);
  if (c.kind === "RECORD") {
    // A quien mencionan en la conversación de un registro, la empieza a seguir: así la ve en /canales,
    // con la mención como lo primero sin leer.
    const nuevos = mentions.userIds.filter((id) => !c.members.some((m) => m.userId === id));
    if (nuevos.length) {
      await prisma.channelMember.createMany({ data: nuevos.map((userId) => ({ channelId, userId, lastReadAt: new Date(Date.now() - 1) })) });
    }
  }

  const now = new Date();
  const [message] = await prisma.$transaction([
    prisma.channelMessage.create({
      data: {
        channelId,
        authorUserId: viewer.userId,
        authorName: viewer.name,
        content,
        mentions: mentionsJson(mentions),
      },
    }),
    prisma.channel.update({ where: { id: channelId }, data: { lastMessageAt: now } }),
    // Escribir es haber leído hasta acá.
    prisma.channelMember.updateMany({ where: { channelId, userId: viewer.userId }, data: { lastReadAt: now } }),
  ]);

  await notify(c, viewer, content, mentions.userIds);
  const replyIds = await queueAgentReplies(c, message, mentions.agentIds, viewer);
  const replies = replyIds.length
    ? await prisma.channelMessage.findMany({ where: { id: { in: replyIds } }, orderBy: { createdAt: "asc" } })
    : [];
  const [dto, ...replyDtos] = await toDtos([message, ...replies], viewer);
  return { message: dto, replies: replyDtos, replyIds };
}

async function loadMessage(channelId: string, messageId: string, viewer: Viewer) {
  const c = await loadVisible(channelId, viewer);
  const m = await prisma.channelMessage.findFirst({ where: { id: messageId, channelId } });
  if (!m) throw new ChannelError(404, "No existe ese mensaje");
  return { c, m };
}

export async function editMessage(
  channelId: string,
  messageId: string,
  rawContent: unknown,
  viewer: Viewer
): Promise<ChannelMessageDto> {
  const { c, m } = await loadMessage(channelId, messageId, viewer);
  if (!canEditMessage(m, viewer.userId)) {
    throw new ChannelError(403, "Solo podés editar tus mensajes, y hasta 15 minutos después de mandarlos");
  }
  const content = cleanContent(rawContent);
  const mentions = await validMentions(c, content, viewer);
  const before = new Set<string>(((m.mentions as { userIds?: string[] } | null)?.userIds) ?? []);
  // Editar no vuelve a llamar a un agente: para eso, un mensaje nuevo.

  const updated = await prisma.channelMessage.update({
    where: { id: m.id },
    data: { content, editedAt: new Date(), mentions: mentionsJson(mentions) ?? Prisma.DbNull },
  });

  // Solo se avisa a los que se sumaron en la edición.
  const added = mentions.userIds.filter((id) => !before.has(id));
  if (added.length) await notify(c, viewer, content, added, { directNotice: false });
  const [dto] = await toDtos([updated], viewer);
  return dto;
}

export async function deleteMessage(channelId: string, messageId: string, viewer: Viewer): Promise<void> {
  const { m } = await loadMessage(channelId, messageId, viewer);
  if (!canDeleteMessage(m, viewer.userId, viewer.role)) {
    throw new ChannelError(403, "Solo podés borrar tus mensajes");
  }
  await prisma.channelMessage.update({ where: { id: m.id }, data: { deletedAt: new Date() } });
}

/** Para las rutas de agentes en canales: el canal visible y si quien mira puede tocar sus agentes. */
export async function channelForAgents(channelId: string, viewer: Viewer): Promise<ChannelWithMembers> {
  const c = await loadVisible(channelId, viewer);
  if (c.archivedAt) throw new ChannelError(409, "El canal está archivado");
  if (c.kind === "RECORD") throw new ChannelError(400, "En la conversación de un registro no se suman agentes: se los menciona directamente");
  const isMember = c.members.some((m) => m.userId === viewer.userId);
  if (!isMember && !canManageChannel(c, viewer.userId, viewer.role)) {
    throw new ChannelError(403, "Uníte a la conversación para sumar o quitar agentes");
  }
  return c;
}

/** Un mensaje, listo para la pantalla (después de reintentar una respuesta). */
export async function messageDto(channelId: string, messageId: string, viewer: Viewer): Promise<ChannelMessageDto> {
  await loadVisible(channelId, viewer);
  const m = await prisma.channelMessage.findFirst({ where: { id: messageId, channelId } });
  if (!m) throw new ChannelError(404, "No existe ese mensaje");
  const [dto] = await toDtos([m], viewer);
  return dto;
}

// ─── Conversaciones de registro (Fase 3) ────────────────────────────────────

async function findRecordChannel(type: RecordType, id: string) {
  return prisma.channel.findFirst({
    where: { kind: "RECORD", recordType: type, recordId: id },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
}

async function checkRecord(type: RecordType, id: string, viewer: Viewer) {
  if (!canSeeRecordType(viewer.role, type)) throw new ChannelError(404, "No existe ese registro");
  const record = await loadRecord(type, id);
  if (!record) throw new ChannelError(404, "No existe ese registro o no tiene conversación");
  return record;
}

/** Para el botón de la ficha: la conversación del registro (si ya existe) y sus no leídos. */
export async function recordConversationStatus(
  type: RecordType,
  id: string,
  viewer: Viewer
): Promise<{ id: string | null; messages: number; unread: number; following: boolean }> {
  await checkRecord(type, id, viewer);
  const found = await findRecordChannel(type, id);
  if (!found) return { id: null, messages: 0, unread: 0, following: false };
  const [messages, member, counts] = await Promise.all([
    prisma.channelMessage.count({ where: { channelId: found.id, deletedAt: null, parentId: null } }),
    prisma.channelMember.findFirst({ where: { channelId: found.id, userId: viewer.userId }, select: { id: true } }),
    unreadByChannel(viewer.userId),
  ]);
  return { id: found.id, messages, unread: counts.get(found.id)?.unread ?? 0, following: Boolean(member) };
}

/**
 * La conversación del registro: la que ya existe o una nueva, sin miembros (se
 * sigue al escribir). Sin índice único (ver el schema): si dos la crean a la vez
 * queda la más vieja y la otra se borra.
 */
export async function openRecordConversation(type: RecordType, id: string, viewer: Viewer): Promise<{ id: string }> {
  const record = await checkRecord(type, id, viewer);
  const found = await findRecordChannel(type, id);
  if (found) {
    await prisma.channel.update({ where: { id: found.id }, data: { name: record.title } });
    return found;
  }
  const created = await prisma.channel.create({
    data: { kind: "RECORD", recordType: type, recordId: id, name: record.title, createdById: viewer.userId },
    select: { id: true },
  });
  const first = await findRecordChannel(type, id);
  if (first && first.id !== created.id) {
    await prisma.channel.delete({ where: { id: created.id } }).catch(() => {});
    return first;
  }
  return created;
}

