import { prisma } from "@/lib/prisma";
import { ChannelError } from "@/lib/channels/service";
import { withViewer } from "@/lib/channels/route";

/**
 * GET /api/channels/resolve?type=sale|quote&number=123
 *
 * Los mensajes dicen "venta #123" y la ficha se abre por id: esto busca el id y
 * redirige. Los permisos los pone la ficha, como si se entrara por el menú.
 */
export async function GET(req: Request) {
  return withViewer("resolve", async () => {
    const url = new URL(req.url);
    const type = url.searchParams.get("type");
    const number = Number(url.searchParams.get("number"));
    if (!Number.isInteger(number) || number < 1) throw new ChannelError(400, "Número inválido");

    const hit =
      type === "sale"
        ? await prisma.sale.findFirst({ where: { number }, select: { id: true } })
        : type === "quote"
          ? await prisma.quote.findFirst({ where: { number }, select: { id: true } })
          : null;
    if (!hit) {
      // Se llega haciendo clic en un mensaje: una página que se lea, no un JSON.
      const what = type === "sale" ? `la venta #${number}` : `el presupuesto #${number}`;
      return new Response(
        `<!DOCTYPE html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No encontrado</title><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:32rem"><h1 style="font-size:1.25rem">No existe ${what}</h1><p>Puede que el número esté mal escrito en el mensaje.</p><p><a href="javascript:history.back()">Volver</a></p></body></html>`,
        { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }
    // Location relativa: detrás del proxy del VPS, req.url puede traer el host o el
    // protocolo internos del contenedor.
    return new Response(null, {
      status: 303,
      headers: { Location: `/${type === "sale" ? "sales" : "quotes"}/${hit.id}` },
    });
  });
}
