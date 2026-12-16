import { readJson, withViewer } from "@/lib/channels/route";
import { deleteMessage, editMessage } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string; messageId: string }> };

/** PATCH — editar el propio mensaje (hasta 15 minutos). */
export async function PATCH(req: Request, { params }: Params) {
  const { id, messageId } = await params;
  return withViewer("edit", async (viewer) => {
    const body = await readJson(req);
    return editMessage(id, messageId, body.content, viewer);
  });
}

/** DELETE — borrar (queda "mensaje eliminado"). El autor o un SUPERADMIN. */
export async function DELETE(_req: Request, { params }: Params) {
  const { id, messageId } = await params;
  return withViewer("delete", async (viewer) => {
    await deleteMessage(id, messageId, viewer);
    return { ok: true };
  });
}
