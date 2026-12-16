import { logOperatorAction } from "@/lib/notifications";
import { readJson, stringList, withViewer } from "@/lib/channels/route";
import { getChannel, updateChannel } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string }> };

/** GET /api/channels/:id — el canal con sus miembros. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("get", (viewer) => getChannel(id, viewer));
}

/**
 * PATCH /api/channels/:id — renombrar, descripción, sumar o quitar gente, archivar.
 * Solo quien lo creó o un SUPERADMIN.
 */
export async function PATCH(req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("update", async (viewer) => {
    const body = await readJson(req);
    await updateChannel(
      id,
      {
        name: typeof body.name === "string" ? body.name : undefined,
        description:
          typeof body.description === "string" ? body.description : body.description === null ? null : undefined,
        addMemberIds: stringList(body.addMemberIds),
        removeMemberIds: stringList(body.removeMemberIds),
        archived: typeof body.archived === "boolean" ? body.archived : undefined,
      },
      viewer
    );
    if (typeof body.archived === "boolean") {
      await logOperatorAction({
        userId: viewer.userId,
        action: body.archived ? "CHANNEL_ARCHIVED" : "CHANNEL_UNARCHIVED",
        entityType: "Channel",
        entityId: id,
        description: body.archived ? "Archivó un canal" : "Desarchivó un canal",
        link: `/canales?c=${id}`,
      });
    }
    return getChannel(id, viewer);
  });
}
