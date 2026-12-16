import type { Agent, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { canConfigureAgents } from "@/lib/agents/access";
import { kindImpl } from "@/lib/agents/kinds";
import { agentBlockedIn, canManageChannel, isOpenConversation } from "@/lib/channels/access";
import { roleAbove } from "@/lib/channels/agent-context";
import { audienceRoleFor } from "@/lib/channels/agents";
import { ChannelError } from "@/lib/channels/errors";

/**
 * Los agentes publican (Fase 4 de CANALES.md): un agente puede tener un canal de
 * avisos donde deja el parte de cada ronda y lo que hoy manda a la campanita.
 *
 * - Lo elige quien configura el agente, entre los canales donde está (o que
 *   administra).
 * - El canal tiene que poder leer lo que el agente publica: si lo lee alguien con
 *   un rol más bajo que `noticeMinRole` del tipo (un OPERATOR en el canal de
 *   Cobranzas), no se puede elegir. Si eso cambia después (entra un OPERATOR, se
 *   archiva), el parte no se publica y los avisos vuelven a la campanita.
 * - Al elegirlo, el agente queda sumado al canal: así se le puede preguntar ahí
 *   mismo por lo que publicó.
 */

const log = createLogger("channels/agent-posts");

type Actor = { userId: string; role: string };

export interface NoticeChannelOption {
  id: string;
  title: string;
  isPrivate: boolean;
  /** Por qué no se puede elegir, o null si se puede. */
  blocked: string | null;
}

const ROLE_LABEL: Record<string, string> = { OPERATOR: "un OPERATOR", ADMIN: "un ADMIN", SUPERADMIN: "un SUPERADMIN" };

const channelInclude = { members: { select: { userId: true } } } satisfies Prisma.ChannelInclude;
type ChannelWithMembers = Prisma.ChannelGetPayload<{ include: typeof channelInclude }>;

/** Por qué el agente no puede publicar en este canal, o null si puede. */
export async function noticeBlock(agent: Pick<Agent, "kind" | "visibleToUserIds">, c: ChannelWithMembers): Promise<string | null> {
  if (c.kind !== "CHANNEL") return "Solo se publica en canales.";
  if (c.archivedAt) return "El canal está archivado.";
  const blocked = agentBlockedIn(agent, c.members.map((m) => m.userId), isOpenConversation(c));
  if (blocked) return blocked;
  const minRole = kindImpl(agent.kind).noticeMinRole ?? "SUPERADMIN";
  const audience = await audienceRoleFor(c);
  if (roleAbove(minRole, audience)) {
    return `Lo lee ${ROLE_LABEL[audience] ?? audience}${isOpenConversation(c) ? " (es público)" : ""}, y lo que publica este agente lo puede leer solo ${minRole} para arriba.`;
  }
  return null;
}

/** Los canales que quien configura el agente puede elegir, con el motivo si alguno no sirve. */
export async function noticeChannelOptions(agent: Agent, actor: Actor): Promise<NoticeChannelOption[]> {
  const channels = await prisma.channel.findMany({
    where: { kind: "CHANNEL", archivedAt: null },
    include: channelInclude,
    orderBy: { name: "asc" },
  });
  const mine = channels.filter(
    (c) => c.members.some((m) => m.userId === actor.userId) || canManageChannel(c, actor.userId, actor.role)
  );
  // El actual va siempre, aunque quien mira ya no esté: si no, no lo podría sacar.
  const current = agent.noticeChannelId ? channels.find((c) => c.id === agent.noticeChannelId) : undefined;
  if (current && !mine.includes(current)) mine.push(current);
  return Promise.all(
    mine.map(async (c) => ({ id: c.id, title: c.name ?? "canal", isPrivate: c.isPrivate, blocked: await noticeBlock(agent, c) }))
  );
}

/** Elige (o saca, con null) el canal de avisos. Suma al agente al canal. */
export async function setNoticeChannel(agent: Agent, channelId: string | null, actor: Actor): Promise<void> {
  if (!canConfigureAgents(actor.role, agent, actor.userId)) throw new ChannelError(403, "No podés configurar este agente");
  if (channelId === null) {
    await prisma.agent.update({ where: { id: agent.id }, data: { noticeChannelId: null } });
    return;
  }
  const options = await noticeChannelOptions(agent, actor);
  const option = options.find((o) => o.id === channelId);
  if (!option) throw new ChannelError(404, "No existe ese canal o no estás en él");
  if (option.blocked) throw new ChannelError(400, option.blocked);
  await prisma.$transaction(async (tx) => {
    await tx.agent.update({ where: { id: agent.id }, data: { noticeChannelId: channelId } });
    const linked = await tx.channelAgent.findFirst({ where: { channelId, agentId: agent.id }, select: { id: true } });
    if (!linked) await tx.channelAgent.create({ data: { channelId, agentId: agent.id, addedById: actor.userId } });
  });
}

export interface AgentPost {
  content: string;
  cards?: Prisma.InputJsonValue[];
}

/**
 * Publica en el canal de avisos del agente. Devuelve los miembros del canal (los
 * que ya se enteran por ahí y no necesitan además la campanita), o null si no
 * publicó: sin canal, o el canal ya no sirve.
 */
export async function postToNoticeChannel(agent: Agent, post: AgentPost): Promise<string[] | null> {
  if (!agent.noticeChannelId) return null;
  try {
    const c = await prisma.channel.findUnique({ where: { id: agent.noticeChannelId }, include: channelInclude });
    if (!c) return null;
    const blocked = await noticeBlock(agent, c);
    if (blocked) {
      log.warn({ agentId: agent.id, channelId: c.id, blocked }, "El canal de avisos ya no sirve; los avisos van a la campanita");
      return null;
    }
    const now = new Date();
    await prisma.$transaction([
      prisma.channelMessage.create({
        data: {
          channelId: c.id,
          authorAgentId: agent.id,
          authorName: agent.name,
          content: post.content,
          status: "DONE",
          audienceRole: await audienceRoleFor(c),
          attachments: post.cards?.length ? (post.cards as Prisma.InputJsonValue) : undefined,
        },
      }),
      prisma.channel.update({ where: { id: c.id }, data: { lastMessageAt: now } }),
    ]);
    return c.members.map((m) => m.userId);
  } catch (err) {
    // Que falle publicar no tumba la ronda: los avisos salen por la campanita.
    log.error({ err, agentId: agent.id }, "No se pudo publicar en el canal de avisos");
    return null;
  }
}

/** El parte de una ronda como mensaje de canal: resumen y, abajo, cada aviso con su detalle. */
export function roundPostContent(params: {
  trigger: "SCHEDULE" | "MANUAL";
  summary: string;
  notices: { title: string; message: string; detail?: string[] }[];
}): string {
  const parts = [`**Ronda ${params.trigger === "MANUAL" ? "manual" : "programada"}** — ${params.summary}`];
  for (const n of params.notices) {
    const detail = n.detail?.length ? `\n${n.detail.slice(0, 25).map((d) => `• ${d}`).join("\n")}` : "";
    parts.push(`**${n.title}**\n${n.message}${detail}`);
  }
  return parts.join("\n\n");
}
