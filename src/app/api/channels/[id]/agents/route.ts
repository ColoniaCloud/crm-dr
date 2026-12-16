import { logOperatorAction } from "@/lib/notifications";
import { readJson, withViewer } from "@/lib/channels/route";
import { addAgentToChannel, removeAgentFromChannel } from "@/lib/channels/agents";
import { ChannelError } from "@/lib/channels/errors";
import { channelForAgents, getChannel } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string }> };

async function agentIdFrom(req: Request): Promise<string> {
  const body = await readJson(req);
  if (typeof body.agentId !== "string" || !body.agentId) throw new ChannelError(400, "Falta el agente");
  return body.agentId;
}

/** POST /api/channels/:id/agents — { agentId }: suma un agente a la conversación. Devuelve el canal. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("agents-add", async (viewer) => {
    const agentId = await agentIdFrom(req);
    const c = await channelForAgents(id, viewer);
    const agent = await addAgentToChannel(c, agentId, viewer);
    await logOperatorAction({
      userId: viewer.userId,
      action: "CHANNEL_AGENT_ADDED",
      entityType: "Channel",
      entityId: id,
      description: `Sumó al agente "${agent.name}" a ${c.kind === "DIRECT" ? "un mensaje directo" : `#${c.name}`}`,
      link: `/canales?c=${id}`,
    });
    return getChannel(id, viewer);
  });
}

/** DELETE /api/channels/:id/agents — { agentId }: lo quita. Devuelve el canal. */
export async function DELETE(req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("agents-remove", async (viewer) => {
    const agentId = await agentIdFrom(req);
    const c = await channelForAgents(id, viewer);
    const agent = await removeAgentFromChannel(id, agentId, viewer);
    await logOperatorAction({
      userId: viewer.userId,
      action: "CHANNEL_AGENT_REMOVED",
      entityType: "Channel",
      entityId: id,
      description: `Quitó al agente "${agent.name}" de ${c.kind === "DIRECT" ? "un mensaje directo" : `#${c.name}`}`,
      link: `/canales?c=${id}`,
    });
    return getChannel(id, viewer);
  });
}
