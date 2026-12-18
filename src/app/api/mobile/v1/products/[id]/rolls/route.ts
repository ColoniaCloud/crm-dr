import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireMobileAuth } from "@/lib/mobile-auth";
import { withMobileCors, mobileCorsPreflight } from "@/lib/mobile-cors";
import { validateBody } from "@/lib/api-validation";
import { logOperatorAction } from "@/lib/notifications";
import { abrirRollo, metrosQueQuedan } from "@/lib/rollo-cortes";
import { createLogger } from "@/lib/logger";

const log = createLogger("api/mobile/v1/products/[id]/rolls");

export function OPTIONS() {
  return mobileCorsPreflight();
}

/**
 * Venta por metro desde el POS (src/lib/rollo-cortes.ts).
 *
 * GET: los rollos abiertos del producto con los metros que le quedan a cada uno,
 * cuántos rollos enteros hay para abrir y si quien pregunta puede abrirlos.
 * Es lo que el POS necesita para elegir de qué rollo se corta.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireMobileAuth(request);
  if (!gate.success) return withMobileCors(gate.response);
  const { id } = await params;

  try {
    const [producto, abiertos, cerrados] = await Promise.all([
      prisma.product.findUnique({ where: { id }, select: { length: true } }),
      prisma.warrantyRoll.findMany({
        where: { productId: id, status: "OPEN" },
        select: { id: true, fullRollCode: true, lengthM: true },
        orderBy: { openedAt: "asc" },
      }),
      prisma.warrantyRoll.count({
        where: { productId: id, status: "IN_STOCK", saleItemId: null, parentRollId: null },
      }),
    ]);
    const quedan = await metrosQueQuedan(prisma, abiertos.map((r) => r.id));

    return withMobileCors(
      NextResponse.json({
        abiertos: abiertos
          .map((r) => ({
            id: r.id,
            fullRollCode: r.fullRollCode,
            lengthM: r.lengthM,
            quedanM: quedan.get(r.id) ?? 0,
          }))
          // Un rollo sin metros no sirve para cortar: queda abierto hasta que
          // alguien lo cierre desde el CRM, pero el vendedor no lo necesita ver.
          .filter((r) => r.quedanM > 0),
        cerrados,
        /** Los metros de un rollo entero, para decirle al vendedor qué va a abrir. */
        largoRolloM: producto?.length ? Math.floor(Number(producto.length)) : null,
        // Abrir un rollo mueve stock: es de ADMIN+, igual que en la ficha del producto.
        puedeAbrir: gate.user.role === "ADMIN" || gate.user.role === "SUPERADMIN",
      })
    );
  } catch (error) {
    log.error({ err: error }, "Error leyendo los rollos del producto");
    return withMobileCors(NextResponse.json({ error: "No se pudieron leer los rollos" }, { status: 500 }));
  }
}

const schema = z.object({ action: z.literal("open") });

/**
 * POST { action: "open" }: abre el rollo entero más viejo que haya en stock, para
 * poder cortarlo. Solo ADMIN/SUPERADMIN (lo mismo que POST /api/products/:id/open-rolls).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireMobileAuth(request, ["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return withMobileCors(gate.response);
  const { id } = await params;
  const parsed = validateBody(schema, await request.json().catch(() => null));
  if (!parsed.success) return withMobileCors(parsed.response);

  try {
    const siguiente = await prisma.warrantyRoll.findFirst({
      where: { productId: id, status: "IN_STOCK", saleItemId: null, parentRollId: null },
      select: { id: true, fullRollCode: true },
      orderBy: [{ createdAt: "asc" }, { fullRollCode: "asc" }],
    });
    if (!siguiente) {
      return withMobileCors(NextResponse.json({ error: "No hay rollos enteros en stock para abrir." }, { status: 400 }));
    }

    const r = await prisma.$transaction((tx) => abrirRollo(tx, siguiente.id, id, gate.user.sub));
    if (!r.ok) return withMobileCors(NextResponse.json({ error: r.error }, { status: 400 }));

    await logOperatorAction({
      userId: gate.user.sub,
      action: "ROLL_OPENED",
      entityType: "PRODUCT",
      entityId: id,
      description: `Abrió el rollo ${siguiente.fullRollCode} para vender por metro (app móvil)`,
      link: `/products/${id}`,
    });
    return withMobileCors(NextResponse.json({ ok: true, rollId: siguiente.id, fullRollCode: siguiente.fullRollCode }));
  } catch (error) {
    log.error({ err: error }, "Error abriendo un rollo");
    return withMobileCors(NextResponse.json({ error: "No se pudo abrir el rollo" }, { status: 500 }));
  }
}
