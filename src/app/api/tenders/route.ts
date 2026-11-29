import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { TENDER_ROLES } from "@/lib/tenders/access";
import { CLOSED_STATUSES } from "@/lib/tenders/status";

const log = createLogger("api/tenders");

/**
 * Licitaciones encontradas — solo SUPERADMIN.
 *
 *   GET /api/tenders?view=open|closed&province=Mendoza&q=texto&all=1
 *
 * `view=open` son las que reciben ofertas, de la apertura más próxima a la más
 * lejana; `view=closed` las que ya cerraron (en evaluación, adjudicadas o sin
 * efecto), de la más reciente a la más vieja. Por defecto se ocultan las que la
 * IA descartó y las que alguien marcó como descartadas; `all=1` las muestra.
 */
export async function GET(request: Request) {
  const gate = await requireRole(TENDER_ROLES);
  if (!gate.success) return gate.response;

  const { searchParams } = new URL(request.url);
  const view = searchParams.get("view") === "closed" ? "closed" : "open";
  const province = searchParams.get("province")?.trim();
  const q = searchParams.get("q")?.trim();
  const all = searchParams.get("all") === "1";

  const where: Prisma.TenderOpportunityWhereInput = {
    status: view === "open" ? "OPEN" : { in: CLOSED_STATUSES },
    ...(all ? {} : { relevance: { not: "NO" }, dismissed: false }),
    ...(province ? (province === "_none" ? { province: null } : { province }) : {}),
    ...(q
      ? {
          OR: [
            { title: { contains: q } },
            { buyer: { contains: q } },
            { buyerGroup: { contains: q } },
            { processNumber: { contains: q } },
          ],
        }
      : {}),
  };

  try {
    const items = await prisma.tenderOpportunity.findMany({
      where,
      orderBy: view === "open" ? [{ openingAt: "asc" }] : [{ openingAt: "desc" }],
      take: 300,
    });
    const counts = await prisma.tenderOpportunity.groupBy({
      by: ["status"],
      where: { relevance: { not: "NO" }, dismissed: false },
      _count: { _all: true },
    });
    const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
    return NextResponse.json({
      items,
      counts: {
        open: byStatus.OPEN ?? 0,
        closed: CLOSED_STATUSES.reduce((a, s) => a + (byStatus[s] ?? 0), 0),
      },
    });
  } catch (err) {
    log.error({ err }, "No se pudieron listar las licitaciones");
    return NextResponse.json({ error: "No se pudieron cargar las licitaciones" }, { status: 500 });
  }
}
