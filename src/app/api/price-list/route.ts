import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { loadPriceList, parseCurrency } from "@/lib/price-list-data";

const log = createLogger("api/price-list");

/** Lo que va a traer el PDF, para verlo en pantalla antes de descargarlo. Todos los roles. */
export async function GET(req: Request) {
  const gate = await requireRole();
  if (!gate.success) return gate.response;

  try {
    const list = await loadPriceList(parseCurrency(new URL(req.url).searchParams.get("currency")));
    return NextResponse.json(list);
  } catch (error) {
    log.error({ err: error }, "Error armando la lista de precios");
    return NextResponse.json({ error: "No se pudo armar la lista de precios" }, { status: 500 });
  }
}
