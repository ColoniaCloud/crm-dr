import { readJson, withViewer } from "@/lib/channels/route";
import { isRecordType } from "@/lib/channels/access";
import { ChannelError } from "@/lib/channels/errors";
import { openRecordConversation, recordConversationStatus } from "@/lib/channels/service";

/**
 * La conversación de un registro (Fase 3 de CANALES.md), desde su ficha.
 *
 * GET  ?type=SALE|CONTACT|WARRANTY_CLAIM&id=<id> — si ya existe, su id y no leídos (no la crea).
 * POST { type, id } — la abre: la que existe o una nueva. Devuelve { id }.
 */
function recordParams(type: unknown, id: unknown) {
  if (!isRecordType(type) || typeof id !== "string" || !id) throw new ChannelError(400, "Registro inválido");
  return { type, id };
}

export async function GET(req: Request) {
  return withViewer("record-status", (viewer) => {
    const url = new URL(req.url);
    const { type, id } = recordParams(url.searchParams.get("type"), url.searchParams.get("id"));
    return recordConversationStatus(type, id, viewer);
  });
}

export async function POST(req: Request) {
  return withViewer("record-open", async (viewer) => {
    const body = await readJson(req);
    const { type, id } = recordParams(body.type, body.id);
    return openRecordConversation(type, id, viewer);
  });
}
