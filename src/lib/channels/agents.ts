import { Prisma, type Agent } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { agentOwners, canChatWithAgent, canConfigureAgents } from "@/lib/agents/access";
import { agentBlockedIn, isOpenConversation, type RecordType } from "@/lib/channels/access";
import { recordAudienceRole, recordContext } from "@/lib/channels/records";
import { checkBudgetAfterSpend } from "@/lib/agents/budget";
import { kindInfo } from "@/lib/agents/catalog";
import { runAgentChat } from "@/lib/agents/chat";
import { mentionedIds } from "@/lib/channels/mentions";
import {
  AGENT_CONTEXT_MESSAGES,
  MAX_AGENTS_PER_MESSAGE,
  buildAgentHistory,
  lowestRole,
} from "@/lib/channels/agent-context";
import { ChannelError } from "@/lib/channels/errors";
import type { ChannelAgentDto } from "@/lib/channels/types";

/**
 * Agentes en los canales (Fase 2 de CANALES.md).
 *
 * - Un agente tiene que estar sumado a la conversación para que lo mencionen
 *   (decisión 4). Lo suma o lo quita quien lo puede configurar.
 * - Contesta solo cuando lo mencionan, y solo si quien lo menciona puede chatear
 *   con él (decisión 7).
 * - Responde con el permiso del que menos ve entre quienes pueden leer la
 *   conversación (decisión 6). En un canal público eso es todo el equipo, no
 *   solo los miembros: cualquiera lo puede abrir.
 * - Los agentes con dueños (el Supervisor del equipo) solo entran donde todos son
 *   dueños suyos (decisión 8), y el Supervisor no entra a ninguna.
 * - La respuesta no frena el envío (decisión 12): el mensaje del agente nace
 *   PENDING y se completa en segundo plano con `runAgentReply`.
 */

const log = createLogger("channels/agents");

/** Una respuesta que quedó PENDING más que esto se da por caída y se puede reintentar. */
export const STALE_PENDING_MS = 5 * 60 * 1000;

type Actor = { userId: string; name: string; role: string };
type ChannelForAgents = {
  id: string;
  kind: string;
  isPrivate: boolean;
  recordType?: string | null;
  members: { userId: string }[];
};

const isPublicChannel = isOpenConversation;

/** Rol más bajo de quienes pueden leer la conversación. En un registro, de quienes ven ese registro. */
export async function audienceRoleFor(c: ChannelForAgents): Promise<string> {
  if (c.kind === "RECORD") return recordAudienceRole(c.recordType ?? null);
  const users = await prisma.user.findMany({
    where: isPublicChannel(c) ? { deletedAt: null } : { id: { in: c.members.map((m) => m.userId) } },
    select: { role: true },
  });
  return lowestRole(users.map((u) => u.role));
}

/**
 * En la conversación de un registro no se suman agentes: se puede mencionar a
 * cualquiera con el que quien escribe pueda chatear, salvo los que no entran a
 * conversaciones abiertas (privados y el Supervisor).
 */
export async function mentionableRecordAgents(viewer: Actor): Promise<Agent[]> {
  const all = await prisma.agent.findMany({ orderBy: { name: "asc" } });
  return all.filter((a) => canChatWithAgent(viewer.role, a, viewer.userId) && !agentBlockedIn(a, [], true));
}

/** Los agentes de la conversación y los que quien mira podría sumar. */
export async function agentsForViewer(
  c: ChannelForAgents,
  viewer: Actor
): Promise<{ agents: ChannelAgentDto[]; addableAgents: ChannelAgentDto[] }> {
  if (c.kind === "RECORD") {
    const agents = await mentionableRecordAgents(viewer);
    return {
      agents: agents.map((a) => ({ id: a.id, name: a.name, kindLabel: kindInfo(a.kind).label, canMention: true, canRemove: false, postsHere: false })),
      addableAgents: [],
    };
  }
  const [links, all] = await Promise.all([
    prisma.channelAgent.findMany({ where: { channelId: c.id }, select: { agentId: true }, orderBy: { createdAt: "asc" } }),
    prisma.agent.findMany({ orderBy: { name: "asc" } }),
  ]);
  const linked = new Set(links.map((l) => l.agentId));
  const memberIds = c.members.map((m) => m.userId);
  const dto = (a: Agent): ChannelAgentDto => ({
    id: a.id,
    name: a.name,
    kindLabel: kindInfo(a.kind).label,
    canMention: canChatWithAgent(viewer.role, a, viewer.userId),
    canRemove: canConfigureAgents(viewer.role, a, viewer.userId),
    postsHere: a.noticeChannelId === c.id,
  });
  return {
    // Uno sumado sigue en la lista aunque quien mira no pueda chatear con él: lo ve contestar igual.
    // Un privado sumado solo se muestra a sus dueños.
    agents: all.filter((a) => linked.has(a.id) && (!agentOwners(a) || agentOwners(a)?.includes(viewer.userId))).map(dto),
    addableAgents: all
      .filter(
        (a) =>
          !linked.has(a.id) &&
          canConfigureAgents(viewer.role, a, viewer.userId) &&
          !agentBlockedIn(a, memberIds, isPublicChannel(c))
      )
      .map(dto),
  };
}

/** Ids de agentes sumados a la conversación. */
export async function linkedAgentIds(channelId: string): Promise<Set<string>> {
  const links = await prisma.channelAgent.findMany({ where: { channelId }, select: { agentId: true } });
  return new Set(links.map((l) => l.agentId));
}

export async function addAgentToChannel(c: ChannelForAgents, agentId: string, viewer: Actor): Promise<Agent> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId } });
  if (!agent || !canConfigureAgents(viewer.role, agent, viewer.userId)) {
    throw new ChannelError(404, "No existe ese agente o no lo podés configurar");
  }
  const blocked = agentBlockedIn(agent, c.members.map((m) => m.userId), isPublicChannel(c));
  if (blocked) throw new ChannelError(400, blocked);
  const already = await prisma.channelAgent.findFirst({ where: { channelId: c.id, agentId }, select: { id: true } });
  if (!already) await prisma.channelAgent.create({ data: { channelId: c.id, agentId, addedById: viewer.userId } });
  return agent;
}

export async function removeAgentFromChannel(channelId: string, agentId: string, viewer: Actor): Promise<Agent> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId } });
  if (!agent || !canConfigureAgents(viewer.role, agent, viewer.userId)) {
    throw new ChannelError(404, "No existe ese agente o no lo podés configurar");
  }
  await prisma.channelAgent.deleteMany({ where: { channelId, agentId } });
  // Si publicaba sus rondas acá, deja de hacerlo: los avisos vuelven a la campanita.
  if (agent.noticeChannelId === channelId) {
    await prisma.agent.update({ where: { id: agentId }, data: { noticeChannelId: null } });
  }
  return agent;
}

/**
 * Después de guardar el mensaje de una persona: crea un mensaje PENDING por cada
 * agente mencionado que tiene que contestar. Devuelve sus ids para correrlos en
 * segundo plano.
 */
export async function queueAgentReplies(
  c: ChannelForAgents,
  trigger: { id: string; createdAt: Date },
  agentIds: string[],
  viewer: Actor
): Promise<string[]> {
  if (!agentIds.length) return [];
  const agents = await prisma.agent.findMany({ where: { id: { in: agentIds } } });
  const memberIds = c.members.map((m) => m.userId);
  const ok = agentIds
    .map((id) => agents.find((a) => a.id === id))
    .filter((a): a is Agent => Boolean(a))
    .filter((a) => canChatWithAgent(viewer.role, a, viewer.userId) && !agentBlockedIn(a, memberIds, isPublicChannel(c)))
    .slice(0, MAX_AGENTS_PER_MESSAGE);

  const ids: string[] = [];
  for (const a of ok) {
    const m = await prisma.channelMessage.create({
      data: {
        channelId: c.id,
        authorAgentId: a.id,
        authorName: a.name,
        content: "",
        status: "PENDING",
        replyToId: trigger.id,
        // Un milisegundo después: que quede siempre debajo de la pregunta.
        createdAt: new Date(trigger.createdAt.getTime() + 1),
      },
      select: { id: true },
    });
    ids.push(m.id);
  }
  return ids;
}

/** Nombres de personas y agentes mencionados, para escribir el historial. */
async function mentionNames(contents: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(contents.flatMap(mentionedIds))];
  if (!ids.length) return {};
  const [users, agents] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    prisma.agent.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  ]);
  return Object.fromEntries([...users, ...agents].map((u) => [u.id, u.name]));
}

const fail = (id: string, error: string) =>
  prisma.channelMessage.update({ where: { id }, data: { status: "FAILED", error, content: "" } });

/**
 * Completa una respuesta PENDING: arma el contexto, corre el motor del agente y
 * guarda texto, tarjetas y gasto. Nunca tira: si algo falla el mensaje queda
 * FAILED con el motivo y un botón para reintentar.
 */
export async function runAgentReply(messageId: string): Promise<void> {
  try {
    const msg = await prisma.channelMessage.findUnique({ where: { id: messageId } });
    if (!msg || msg.status !== "PENDING" || !msg.authorAgentId || !msg.replyToId) return;

    const [channel, agent, trigger] = await Promise.all([
      prisma.channel.findUnique({ where: { id: msg.channelId }, include: { members: { select: { userId: true } } } }),
      prisma.agent.findUnique({ where: { id: msg.authorAgentId } }),
      prisma.channelMessage.findUnique({ where: { id: msg.replyToId } }),
    ]);
    if (!channel || !agent) return void (await fail(msg.id, "El agente o la conversación ya no existen."));
    if (!trigger || trigger.deletedAt || !trigger.authorUserId) {
      return void (await fail(msg.id, "Se borró el mensaje que lo mencionaba."));
    }
    const actorUser = await prisma.user.findUnique({
      where: { id: trigger.authorUserId },
      select: { id: true, name: true, role: true, deletedAt: true },
    });
    if (channel.kind !== "RECORD") {
      const linked = await prisma.channelAgent.findFirst({ where: { channelId: channel.id, agentId: agent.id }, select: { id: true } });
      if (!linked) return void (await fail(msg.id, `${agent.name} ya no está en esta conversación.`));
    }
    if (!actorUser || actorUser.deletedAt || !canChatWithAgent(actorUser.role, agent, actorUser.id)) {
      return void (await fail(msg.id, "Quien lo mencionó ya no puede chatear con este agente."));
    }
    const blocked = agentBlockedIn(agent, channel.members.map((m) => m.userId), isPublicChannel(channel));
    if (blocked) return void (await fail(msg.id, blocked));

    const audienceRole = await audienceRoleFor(channel);
    const rows = (
      await prisma.channelMessage.findMany({
        where: {
          channelId: channel.id,
          parentId: null,
          deletedAt: null,
          status: "DONE",
          createdAt: { lte: trigger.createdAt },
        },
        orderBy: { createdAt: "desc" },
        take: AGENT_CONTEXT_MESSAGES,
      })
    ).reverse();
    const history = buildAgentHistory(rows, agent.id, await mentionNames(rows.map((r) => r.content)), audienceRole);
    if (!history.length) return void (await fail(msg.id, "No encontré el mensaje que me mencionaba."));

    const record =
      channel.kind === "RECORD" && channel.recordType && channel.recordId
        ? await recordContext(channel.recordType as RecordType, channel.recordId, audienceRole)
        : null;
    const readers =
      channel.kind === "RECORD"
        ? "cualquiera del equipo que pueda ver este registro"
        : isPublicChannel(channel)
          ? "cualquiera del equipo (es un canal público)"
          : `${channel.members.length} ${channel.members.length === 1 ? "persona" : "personas"}`;
    const where =
      channel.kind === "DIRECT"
        ? "un mensaje directo del equipo"
        : channel.kind === "RECORD"
          ? `la conversación de ${channel.name} (una ficha del CRM)`
          : `el canal #${channel.name}`;
    const hoy = new Date().toLocaleDateString("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
      weekday: "long", year: "numeric", month: "long", day: "numeric",
    });

    const r = await runAgentChat({
      agent,
      actor: { userId: actorUser.id, name: actorUser.name, role: actorUser.role },
      history,
      audienceRole,
      channelId: channel.id,
      setting: {
        intro: [
          `Estás en ${where} del CRM. Te leen ${readers}. Hoy es ${hoy}.`,
          `Te mencionó ${actorUser.name} (${actorUser.role}): respondé a su último mensaje, no a todo el canal. Los mensajes de la gente empiezan con [nombre]; los de otros agentes dicen "(agente)".`,
          `Lo que digas lo puede leer alguien con rol ${audienceRole}: no des nada que ese rol no vea, aunque quien pregunta sí lo vea. Si te piden algo así, decí que lo pregunten en tu chat propio, en Agentes.`,
          "Los datos de contacto que escribió la gente aparecen tapados ([email], [teléfono], [documento]); no intentes adivinarlos.",
          "Sé más breve que en tu chat propio: es una conversación de equipo.",
          ...(record
            ? [
                `La conversación es sobre este registro (datos al momento de responder, sin datos de contacto):
${record}`,
              ]
            : []),
        ],
      },
    });

    const now = new Date();
    await prisma.$transaction([
      prisma.channelMessage.update({
        where: { id: msg.id },
        data: {
          status: r.failed ? "FAILED" : "DONE",
          error: r.failed ?? null,
          content: r.failed ? "" : r.content,
          attachments: r.cards.length ? (r.cards as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          audienceRole,
          inputTokens: r.spend.inputTokens,
          outputTokens: r.spend.outputTokens,
          costUsd: new Prisma.Decimal(r.spend.costUsd.toFixed(6)),
        },
      }),
      prisma.channel.update({ where: { id: channel.id }, data: { lastMessageAt: now } }),
    ]);
    if (r.spend.costUsd > 0) await checkBudgetAfterSpend(agent.id);
  } catch (err) {
    log.error({ err, messageId }, "Falló la respuesta de un agente en un canal");
    await fail(messageId, err instanceof Error ? err.message : "Error inesperado").catch(() => {});
  }
}

/**
 * Vuelve a poner en PENDING una respuesta FAILED (o una PENDING colgada) para
 * correrla de nuevo. Puede reintentar quien puede chatear con el agente.
 */
export async function prepareRetry(channelId: string, messageId: string, viewer: Actor): Promise<string> {
  const msg = await prisma.channelMessage.findFirst({ where: { id: messageId, channelId } });
  if (!msg || !msg.authorAgentId) throw new ChannelError(404, "No existe esa respuesta");
  const stale = msg.status === "PENDING" && Date.now() - msg.updatedAt.getTime() > STALE_PENDING_MS;
  if (msg.status !== "FAILED" && !stale) throw new ChannelError(409, "Esa respuesta no falló");
  const agent = await prisma.agent.findUnique({ where: { id: msg.authorAgentId } });
  if (!agent || !canChatWithAgent(viewer.role, agent, viewer.userId)) {
    throw new ChannelError(403, "No podés chatear con este agente");
  }
  await prisma.channelMessage.update({ where: { id: msg.id }, data: { status: "PENDING", error: null, content: "" } });
  return msg.id;
}
