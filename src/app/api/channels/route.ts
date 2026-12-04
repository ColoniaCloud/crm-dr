import { logOperatorAction } from "@/lib/notifications";
import { readJson, stringList, withViewer } from "@/lib/channels/route";
import { ChannelError, createChannel, listChannels, openDirect } from "@/lib/channels/service";

/** GET /api/channels — los canales y directos de quien mira, más los públicos para unirse. */
export async function GET() {
  return withViewer("list", async (viewer) => ({ channels: await listChannels(viewer) }));
}

/**
 * POST /api/channels
 *   { kind: "CHANNEL", name, description?, isPrivate?, memberIds? } — canal nuevo (ADMIN+)
 *   { kind: "DIRECT", userIds }                                     — abre (o encuentra) un directo
 */
export async function POST(req: Request) {
  return withViewer("create", async (viewer) => {
    const body = await readJson(req);
    if (body.kind === "DIRECT") {
      const others = stringList(body.userIds);
      if (!others.length) throw new ChannelError(400, "Elegí con quién");
      return openDirect(others, viewer);
    }
    if (body.kind !== "CHANNEL") throw new ChannelError(400, "Tipo inválido");
    const created = await createChannel(
      {
        name: typeof body.name === "string" ? body.name : "",
        description: typeof body.description === "string" ? body.description : null,
        isPrivate: body.isPrivate === true,
        memberIds: stringList(body.memberIds),
      },
      viewer
    );
    await logOperatorAction({
      userId: viewer.userId,
      action: "CHANNEL_CREATED",
      entityType: "Channel",
      entityId: created.id,
      description: `Creó el canal #${created.name}${body.isPrivate === true ? " (privado)" : ""}`,
      link: `/canales?c=${created.id}`,
    });
    return created;
  });
}
