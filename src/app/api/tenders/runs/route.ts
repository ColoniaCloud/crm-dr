import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { TENDER_ROLES } from "@/lib/tenders/access";
import { startTenderRun } from "@/lib/tenders/runner";

const log = createLogger("api/tenders/runs");

/** Las últimas búsquedas, la más reciente primero. */
export async function GET() {
  const gate = await requireRole(TENDER_ROLES);
  if (!gate.success) return gate.response;
  try {
    const runs = await prisma.tenderRun.findMany({ orderBy: { startedAt: "desc" }, take: 30 });
    return NextResponse.json({ runs });
  } catch (err) {
    log.error({ err }, "No se pudieron listar las búsquedas");
    return NextResponse.json({ error: "No se pudo cargar el historial" }, { status: 500 });
  }
}

/** "Buscar ahora": arranca una búsqueda fuera de programa. No mueve la fecha de la próxima. */
export async function POST() {
  const gate = await requireRole(TENDER_ROLES);
  if (!gate.success) return gate.response;
  try {
    const res = await startTenderRun({ trigger: "MANUAL", userId: gate.session.user.id });
    if (!res.started) return NextResponse.json({ error: res.reason, runId: res.runId }, { status: 409 });
    await logOperatorAction({
      userId: gate.session.user.id,
      action: "TENDER_RUN_STARTED",
      entityType: "TenderRun",
      entityId: res.runId,
      description: "Lanzó una búsqueda de licitaciones",
      link: "/licitaciones",
    });
    return NextResponse.json({ runId: res.runId }, { status: 202 });
  } catch (err) {
    log.error({ err }, "No se pudo arrancar la búsqueda");
    return NextResponse.json({ error: "No se pudo arrancar la búsqueda" }, { status: 500 });
  }
}
