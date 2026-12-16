import { readJson, withViewer } from "@/lib/channels/route";
import { ChannelError, joinChannel, leaveChannel, setMuted } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string }> };

/** POST — unirse a un canal público. */
export async function POST(_req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("join", async (viewer) => {
    await joinChannel(id, viewer);
    return { ok: true };
  });
}

/** DELETE — salir de un canal. */
export async function DELETE(_req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("leave", async (viewer) => {
    await leaveChannel(id, viewer);
    return { ok: true };
  });
}

/** PATCH — { muted }: silenciar o no. */
export async function PATCH(req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("mute", async (viewer) => {
    const body = await readJson(req);
    if (typeof body.muted !== "boolean") throw new ChannelError(400, "Falta muted");
    await setMuted(id, body.muted, viewer);
    return { ok: true };
  });
}
