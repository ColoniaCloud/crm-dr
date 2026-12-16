import { after } from "next/server";
import { withViewer } from "@/lib/channels/route";
import { prepareRetry, runAgentReply } from "@/lib/channels/agents";
import { messageDto } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string; messageId: string }> };

/**
 * POST /api/channels/:id/messages/:messageId/retry — vuelve a pedir una
 * respuesta de agente que falló (decisión 12). Devuelve el mensaje en PENDING.
 */
export async function POST(_req: Request, { params }: Params) {
  const { id, messageId } = await params;
  return withViewer("retry", async (viewer) => {
    const dto = await messageDto(id, messageId, viewer); // 404 si no se ve el canal
    await prepareRetry(id, dto.id, viewer);
    after(() => runAgentReply(dto.id));
    return messageDto(id, messageId, viewer);
  });
}
