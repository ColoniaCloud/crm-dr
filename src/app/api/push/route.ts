import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { vapidPublicKey, pushToUsers } from "@/lib/push";
import { createLogger } from "@/lib/logger";

const log = createLogger("api/push");

/**
 * Avisos push de este dispositivo (ver src/lib/push.ts).
 *
 *   GET    — la clave pública VAPID y si este usuario tiene algún dispositivo
 *   POST   — guarda (o renueva) la suscripción del dispositivo; `test: true`
 *            además le manda un aviso de prueba
 *   DELETE — da de baja la suscripción del dispositivo
 */

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1024).startsWith("https://"),
  keys: z.object({
    p256dh: z.string().min(1).max(255),
    auth: z.string().min(1).max(255),
  }),
});

const postSchema = z.object({
  subscription: subscriptionSchema,
  test: z.boolean().optional(),
});

const deleteSchema = z.object({ endpoint: z.string().max(1024) });

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const devices = await prisma.pushSubscription.count({ where: { userId: session.user.id } });
  return NextResponse.json({ publicKey: vapidPublicKey(), devices });
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!vapidPublicKey()) {
    return NextResponse.json({ error: "Los avisos al celular no están configurados en el servidor" }, { status: 503 });
  }

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Suscripción inválida" }, { status: 400 });
  const { subscription, test } = parsed.data;
  const userId = session.user.id;
  const userAgent = req.headers.get("user-agent")?.slice(0, 255) ?? null;

  try {
    // Un endpoint es un dispositivo. Si en ese celular entró otra persona,
    // la suscripción pasa a ser de quien está ahora: borrar y crear, sin
    // @unique (ver el modelo).
    await prisma.$transaction([
      prisma.pushSubscription.deleteMany({ where: { endpoint: subscription.endpoint } }),
      prisma.pushSubscription.create({
        data: {
          userId,
          endpoint: subscription.endpoint,
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
          userAgent,
        },
      }),
    ]);
  } catch (err) {
    log.error({ err }, "No se pudo guardar la suscripción push");
    return NextResponse.json({ error: "No se pudo guardar" }, { status: 500 });
  }

  if (test) {
    pushToUsers([
      {
        userId,
        type: "PUSH_TEST",
        title: "Avisos activados",
        message: "Así te van a llegar los avisos del CRM a este dispositivo.",
        link: "/notifications",
      },
    ]);
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = deleteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });

  await prisma.pushSubscription.deleteMany({
    where: { endpoint: parsed.data.endpoint, userId: session.user.id },
  });
  return NextResponse.json({ ok: true });
}
