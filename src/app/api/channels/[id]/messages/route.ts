import { after } from "next/server";
import { dateParam, readJson, withViewer } from "@/lib/channels/route";
import { runAgentReply } from "@/lib/channels/agents";
import { listMessages, postMessage } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string }> };

/**
 * GET /api/channels/:id/messages
 *   sin parámetros  — los últimos 50
 *   ?before=<iso>   — los 50 anteriores
 *   ?since=<iso>    — lo creado, editado o borrado desde entonces (la consulta periódica)
 */
export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("messages", (viewer) => {
    const url = new URL(req.url);
    return listMessages(id, viewer, {
      before: dateParam(url.searchParams.get("before")),
      since: dateParam(url.searchParams.get("since")),
    });
  });
}

/**
 * POST /api/channels/:id/messages — { content } con las menciones como <@id>.
 * Devuelve { message, replies }: `replies` son las respuestas de los agentes
 * mencionados, todavía PENDING; se completan después de contestar (`after`) y la
 * pantalla las ve cambiar en la consulta periódica.
 */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("post", async (viewer) => {
    const body = await readJson(req);
    const { message, replies, replyIds } = await postMessage(id, body.content, viewer);
    if (replyIds.length) {
      after(async () => {
        // De a uno: dos agentes en el mismo mensaje no se pisan el gasto ni el orden.
        for (const replyId of replyIds) await runAgentReply(replyId);
      });
    }
    return { message, replies };
  });
}
