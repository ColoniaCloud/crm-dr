import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";
import { validateBody } from "@/lib/api-validation";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { TENDER_ROLES } from "@/lib/tenders/access";
import { CONFIG_ID, MAX_INTERVAL_DAYS, MIN_INTERVAL_DAYS, getTenderConfig } from "@/lib/tenders/config";
import { JURISDICTIONS, PRIVATE_PORTALS, READER_SCOPE, cleanJurisdictions } from "@/lib/tenders/jurisdictions";
import { cleanExtraTerms } from "@/lib/tenders/keywords";
import { firstRunFrom, nextRunAfter } from "@/lib/tenders/dates";

const log = createLogger("api/tenders/config");

/** La configuración y el catálogo de jurisdicciones (con qué tiene lector y qué no). */
export async function GET() {
  const gate = await requireRole(TENDER_ROLES);
  if (!gate.success) return gate.response;
  try {
    const config = await getTenderConfig();
    return NextResponse.json({
      config,
      jurisdictions: JURISDICTIONS.map((j) => ({
        code: j.code,
        name: j.name,
        portalUrl: j.portalUrl,
        hasReader: Boolean(j.reader),
        onlyUpcoming: j.reader ? READER_SCOPE[j.reader.kind] === "upcoming" : false,
        note: j.note ?? null,
      })),
      privatePortals: PRIVATE_PORTALS,
      limits: { minIntervalDays: MIN_INTERVAL_DAYS, maxIntervalDays: MAX_INTERVAL_DAYS },
    });
  } catch (err) {
    log.error({ err }, "No se pudo leer la configuración de licitaciones");
    return NextResponse.json({ error: "No se pudo cargar la configuración" }, { status: 500 });
  }
}

const putSchema = z.object({
  enabled: z.boolean(),
  intervalDays: z.number().int().min(MIN_INTERVAL_DAYS).max(MAX_INTERVAL_DAYS),
  jurisdictions: z.array(z.string()).max(40),
  extraTerms: z.array(z.string()).max(40),
  notifyByEmail: z.boolean(),
});

/**
 * Guarda la configuración y recalcula la próxima búsqueda:
 *   - al pausar, queda sin fecha;
 *   - al reanudar (o si no tenía), la primera es hoy a las 7 o el próximo día hábil;
 *   - si cambia el intervalo, se cuenta desde la última búsqueda.
 */
export async function PUT(request: Request) {
  const gate = await requireRole(TENDER_ROLES);
  if (!gate.success) return gate.response;

  const body = await request.json().catch(() => null);
  const parsed = validateBody(putSchema, body);
  if (!parsed.success) return parsed.response;
  const data = parsed.data;

  try {
    const prev = await getTenderConfig();
    const now = new Date();
    let nextRunAt: Date | null = prev.nextRunAt;
    if (!data.enabled) nextRunAt = null;
    else if (!prev.enabled || !prev.nextRunAt) nextRunAt = firstRunFrom(now);
    else if (data.intervalDays !== prev.intervalDays) {
      const candidate = prev.lastRunAt ? nextRunAfter(prev.lastRunAt, data.intervalDays) : firstRunFrom(now);
      nextRunAt = candidate.getTime() < now.getTime() ? firstRunFrom(now) : candidate;
    }

    const jurisdictions = cleanJurisdictions(data.jurisdictions);
    const extraTerms = cleanExtraTerms(data.extraTerms);
    await prisma.tenderWatchConfig.update({
      where: { id: CONFIG_ID },
      data: {
        enabled: data.enabled,
        intervalDays: data.intervalDays,
        jurisdictions,
        extraTerms,
        notifyByEmail: data.notifyByEmail,
        nextRunAt,
        updatedById: gate.session.user.id,
      },
    });

    const changes = [
      prev.enabled !== data.enabled ? (data.enabled ? "la reanudó" : "la pausó") : null,
      prev.intervalDays !== data.intervalDays ? `intervalo ${prev.intervalDays} → ${data.intervalDays} días` : null,
      prev.jurisdictions.join() !== jurisdictions.join() ? `jurisdicciones: ${jurisdictions.join(", ") || "ninguna"}` : null,
    ].filter(Boolean);
    await logOperatorAction({
      userId: gate.session.user.id,
      action: "TENDER_CONFIG_UPDATED",
      entityType: "TenderWatchConfig",
      entityId: CONFIG_ID,
      description: `Configuró la búsqueda de licitaciones${changes.length ? ` (${changes.join("; ")})` : ""}`,
      link: "/licitaciones",
    });

    return NextResponse.json({ config: await getTenderConfig() });
  } catch (err) {
    log.error({ err }, "No se pudo guardar la configuración de licitaciones");
    return NextResponse.json({ error: "No se pudo guardar la configuración" }, { status: 500 });
  }
}
