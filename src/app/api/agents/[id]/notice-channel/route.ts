import { NextResponse } from "next/server";
import { canConfigureAgents } from "@/lib/agents/access";
import { forbidden, loadAgentFor, requireActor } from "@/lib/agents/api";
import { logAgentAudit } from "@/lib/agents/notify";
import { noticeChannelOptions, setNoticeChannel } from "@/lib/channels/agent-posts";
import { ChannelError } from "@/lib/channels/errors";
import { createLogger } from "@/lib/logger";

const log = createLogger("api/agents/notice-channel");

/**
 * El canal de avisos del agente (Fase 4 de CANALES.md): dónde publica el parte de
 * cada ronda. Solo para quien lo configura.
 *
 * GET — el actual y los que se pueden elegir (con el motivo si alguno no sirve).
 * PUT { channelId: string | null } — lo elige o lo saca.
 */
async function gate(id: string) {
  const g = await requireActor();
  if (!g.ok) return g;
  const found = await loadAgentFor(g.value, id);
  if (!found.ok) return found;
  if (!canConfigureAgents(g.value.role, found.value, g.value.userId)) return { ok: false as const, response: forbidden() };
  return { ok: true as const, actor: g.value, agent: found.value };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(id);
  if (!g.ok) return g.response;
  const options = await noticeChannelOptions(g.agent, g.actor);
  return NextResponse.json({ current: g.agent.noticeChannelId, options });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const g = await gate(id);
  if (!g.ok) return g.response;
  const body = (await req.json().catch(() => ({}))) as { channelId?: unknown };
  const channelId = typeof body.channelId === "string" && body.channelId ? body.channelId : null;
  try {
    await setNoticeChannel(g.agent, channelId, g.actor);
  } catch (err) {
    if (err instanceof ChannelError) return NextResponse.json({ error: err.message }, { status: err.status });
    log.error({ err }, "No se pudo cambiar el canal de avisos");
    return NextResponse.json({ error: "Error inesperado" }, { status: 500 });
  }
  const options = await noticeChannelOptions({ ...g.agent, noticeChannelId: channelId }, g.actor);
  const name = options.find((o) => o.id === channelId)?.title;
  await logAgentAudit({
    userId: g.actor.userId,
    action: "AGENT_UPDATED",
    entityType: "Agent",
    entityId: id,
    description: channelId
      ? `El agente "${g.agent.name}" publica sus rondas en #${name ?? "canal"}.`
      : `El agente "${g.agent.name}" dejó de publicar sus rondas en un canal.`,
    link: `/agents/${id}`,
  });
  return NextResponse.json({ current: channelId, options });
}
