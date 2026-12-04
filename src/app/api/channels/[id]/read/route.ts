import { withViewer } from "@/lib/channels/route";
import { markRead } from "@/lib/channels/service";

type Params = { params: Promise<{ id: string }> };

/** POST /api/channels/:id/read — leído hasta ahora. */
export async function POST(_req: Request, { params }: Params) {
  const { id } = await params;
  return withViewer("read", async (viewer) => {
    await markRead(id, viewer);
    return { ok: true };
  });
}
