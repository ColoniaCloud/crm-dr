import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { listWebLines } from "@/lib/web-lines";

const log = createLogger("api/products/web-lines");

/**
 * Las líneas del catálogo web que ya usa algún producto, con el estado de su
 * logo, para el desplegable «Línea» del modal de producto. Elegir de la lista
 * evita que una misma línea quede escrita de dos formas («Keram X» / «KeramX»)
 * y se parta en dos en la web.
 */
export async function GET() {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;

  try {
    return NextResponse.json({ lines: await listWebLines() });
  } catch (error) {
    log.error({ err: error }, "Error listando líneas web");
    return NextResponse.json({ error: "Error listando líneas" }, { status: 500 });
  }
}
