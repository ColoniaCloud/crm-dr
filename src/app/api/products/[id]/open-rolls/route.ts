import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";
import { logOperatorAction } from "@/lib/notifications";
import { validateBody } from "@/lib/api-validation";
import { abrirRollo, cerrarRollo, metrosQueQuedan } from "@/lib/rollo-cortes";

/**
 * Venta por metro de un producto (src/lib/rollo-cortes.ts).
 *
 * GET: los rollos abiertos con los metros que les quedan, y los rollos enteros
 * en stock que se pueden abrir. Lo pide la ficha del producto y el formulario
 * de venta (para elegir de qué rollo se corta).
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { id } = await params;

  const [abiertos, cerrados] = await Promise.all([
    prisma.warrantyRoll.findMany({
      where: { productId: id, status: "OPEN" },
      select: { id: true, fullRollCode: true, lengthM: true, openedAt: true, _count: { select: { cuts: true } } },
      orderBy: { openedAt: "asc" },
    }),
    prisma.warrantyRoll.findMany({
      where: { productId: id, status: "IN_STOCK", saleItemId: null, parentRollId: null },
      select: { id: true, fullRollCode: true, currentLocation: { select: { name: true } } },
      orderBy: [{ createdAt: "asc" }, { fullRollCode: "asc" }],
    }),
  ]);
  const quedan = await metrosQueQuedan(prisma, abiertos.map((r) => r.id));

  return NextResponse.json({
    abiertos: abiertos.map((r) => ({
      id: r.id,
      fullRollCode: r.fullRollCode,
      lengthM: r.lengthM,
      quedanM: quedan.get(r.id) ?? 0,
      cortes: r._count.cuts,
      openedAt: r.openedAt,
    })),
    cerrados: cerrados.map((r) => ({ id: r.id, fullRollCode: r.fullRollCode, ubicacion: r.currentLocation?.name ?? null })),
  });
}

const schema = z.object({ action: z.enum(["open", "close"]), rollId: z.string().min(1) });

/** POST { action: "open" | "close", rollId }: abre un rollo entero o cierra uno abierto. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { session } = gate;
  const { id } = await params;
  const parsed = validateBody(schema, await request.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  const { action, rollId } = parsed.data;

  const r = await prisma.$transaction((tx) =>
    action === "open" ? abrirRollo(tx, rollId, id, session.user.id) : cerrarRollo(tx, rollId, id)
  );
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });

  const roll = await prisma.warrantyRoll.findUnique({ where: { id: rollId }, select: { fullRollCode: true } });
  const merma = "merma" in r ? r.merma : undefined;
  await logOperatorAction({
    userId: session.user.id,
    action: action === "open" ? "ROLL_OPENED" : "ROLL_CLOSED",
    entityType: "PRODUCT",
    entityId: id,
    description:
      action === "open"
        ? `Abrió el rollo ${roll?.fullRollCode} para vender por metro`
        : `Cerró el rollo ${roll?.fullRollCode}${merma ? ` (${merma} m de merma)` : ""}`,
    link: `/products/${id}`,
  });
  return NextResponse.json({ ok: true, merma });
}
