import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";

const log = createLogger("api/products/web-lines");

/**
 * Las líneas del catálogo web que ya usa algún producto, para el desplegable
 * «Línea» del modal de producto. Elegir de la lista evita que una misma línea
 * quede escrita de dos formas («Keram X» / «KeramX») y se parta en dos en la web.
 */
export async function GET() {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;

  try {
    const rows = await prisma.product.groupBy({
      by: ["webLine"],
      where: { webLine: { not: null } },
      _count: { _all: true },
    });
    const lines = rows
      .filter((r): r is typeof r & { webLine: string } => !!r.webLine?.trim())
      .map((r) => ({ name: r.webLine, products: r._count._all }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
    return NextResponse.json({ lines });
  } catch (error) {
    log.error({ err: error }, "Error listando líneas web");
    return NextResponse.json({ error: "Error listando líneas" }, { status: 500 });
  }
}
