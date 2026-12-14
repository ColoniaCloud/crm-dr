import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { loadPriceList, parseCurrency } from "@/lib/price-list-data";
import { buildPriceListPdf, priceListFilename } from "@/lib/price-list-pdf";

const log = createLogger("api/price-list/pdf");

/**
 * El PDF de la lista de precios, para cualquier usuario del CRM.
 * `?currency=ARS` la saca en pesos; `?download=1` la baja en vez de mostrarla.
 */
export async function GET(req: Request) {
  const gate = await requireRole();
  if (!gate.success) return gate.response;

  const params = new URL(req.url).searchParams;
  try {
    const list = await loadPriceList(parseCurrency(params.get("currency")));
    const disposition = params.get("download") === "1" ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(buildPriceListPdf(list)), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${disposition}; filename="${priceListFilename(list)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    log.error({ err: error }, "Error generando el PDF de la lista de precios");
    return NextResponse.json({ error: "No se pudo generar el PDF" }, { status: 500 });
  }
}
