import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";
import { validateBody } from "@/lib/api-validation";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { TENDER_ROLES } from "@/lib/tenders/access";

const log = createLogger("api/tenders/[id]");

const patchSchema = z.object({
  dismissed: z.boolean().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

/** Descartar / recuperar una licitación, o anotarle algo. Solo SUPERADMIN. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireRole(TENDER_ROLES);
  if (!gate.success) return gate.response;
  const { id } = await params;

  const body = await request.json().catch(() => null);
  const parsed = validateBody(patchSchema, body);
  if (!parsed.success) return parsed.response;

  try {
    const current = await prisma.tenderOpportunity.findUnique({ where: { id } });
    if (!current) return NextResponse.json({ error: "No existe esa licitación" }, { status: 404 });

    const item = await prisma.tenderOpportunity.update({
      where: { id },
      data: {
        ...(parsed.data.dismissed !== undefined ? { dismissed: parsed.data.dismissed } : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes?.trim() || null } : {}),
      },
    });

    if (parsed.data.dismissed !== undefined && parsed.data.dismissed !== current.dismissed) {
      await logOperatorAction({
        userId: gate.session.user.id,
        action: parsed.data.dismissed ? "TENDER_DISMISSED" : "TENDER_RESTORED",
        entityType: "TenderOpportunity",
        entityId: id,
        description: `${parsed.data.dismissed ? "Descartó" : "Recuperó"} la licitación ${current.processNumber}`,
        link: "/licitaciones",
      });
    }
    return NextResponse.json(item);
  } catch (err) {
    log.error({ err, id }, "No se pudo actualizar la licitación");
    return NextResponse.json({ error: "No se pudo guardar" }, { status: 500 });
  }
}
