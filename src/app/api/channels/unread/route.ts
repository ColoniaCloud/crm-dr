import { withViewer } from "@/lib/channels/route";
import { unreadTotals } from "@/lib/channels/service";

/** GET /api/channels/unread — totales para el menú: no leídos y menciones. */
export async function GET() {
  return withViewer("unread", (viewer) => unreadTotals(viewer.userId));
}
