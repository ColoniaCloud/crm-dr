import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { planWebCatalogImport, runWebCatalogImport } from "@/lib/web-catalog-import";

const log = createLogger("api/products/import-web");

/**
 * Carga única de la ficha técnica desde la planilla del catálogo web (ver
 * lib/web-catalog-import.ts). GET = vista previa, POST = la aplica. Solo
 * SUPERADMIN: da de alta catálogo y decide qué publica la web.
 */
async function requireSuperAdmin() {
  const session = await auth();
  if (!session?.user?.id) return { error: NextResponse.json({ error: "No autorizado" }, { status: 401 }) };
  if (session.user.role !== "SUPERADMIN") return { error: NextResponse.json({ error: "Sin permisos" }, { status: 403 }) };
  return { userId: session.user.id };
}

function summarize(plan: Awaited<ReturnType<typeof planWebCatalogImport>>) {
  return {
    catalogGeneratedAt: plan.catalogGeneratedAt,
    totalInWeb: plan.totalInWeb,
    upToDate: plan.upToDate,
    toUpdate: plan.toUpdate.map(({ sku, name, fields, publish }) => ({ sku, name, fields, publish })),
    missing: plan.missing.map((m) => ({
      sku: m.sku,
      name: m.data.name,
      category: m.data.category,
    })),
  };
}

export async function GET() {
  const guard = await requireSuperAdmin();
  if (guard.error) return guard.error;
  try {
    return NextResponse.json(summarize(await planWebCatalogImport()));
  } catch (err) {
    log.error({ err }, "Error planning web catalog import");
    return NextResponse.json({ error: "No se pudo comparar con la planilla" }, { status: 500 });
  }
}

export async function POST() {
  const guard = await requireSuperAdmin();
  if (guard.error) return guard.error;
  try {
    const { created, updated } = await runWebCatalogImport();
    for (const p of created) {
      await logOperatorAction({
        userId: guard.userId,
        action: "CREATE_PRODUCT",
        entityType: "PRODUCT",
        entityId: p.id,
        description: `Creó "${p.name}" (${p.sku}) desde la planilla del catálogo web: inactivo, sin precio y publicado en la web`,
        link: `/products/${p.id}`,
      });
    }
    for (const p of updated) {
      await logOperatorAction({
        userId: guard.userId,
        action: "UPDATE_PRODUCT",
        entityType: "PRODUCT",
        entityId: p.id,
        description: `Completó la ficha web de "${p.name}" (${p.sku}) desde la planilla del catálogo`,
        link: `/products/${p.id}`,
      });
    }
    return NextResponse.json({ created, updated });
  } catch (err) {
    log.error({ err }, "Error importing web catalog");
    return NextResponse.json({ error: "No se pudo cargar la ficha técnica" }, { status: 500 });
  }
}
