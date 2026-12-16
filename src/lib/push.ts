import webpush from "web-push";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { esDemo } from "@/lib/demo-context";
import { createLogger } from "@/lib/logger";

const log = createLogger("push");

/**
 * Avisos push al celular (y a cualquier navegador donde el usuario los prendió).
 *
 * Regla: **todo aviso de la campanita se crea con `createNotifications()`**, no
 * con `prisma.notification.create*` directo. Así cada aviso sale también al
 * celular y ninguno queda solo en la campanita. La prueba
 * src/lib/__tests__/push-unico-camino.test.ts falla si aparece un create
 * directo fuera de este archivo.
 *
 * Variables (runtime, no hace falta rebuild):
 *   VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY  — `npx web-push generate-vapid-keys`
 *   VAPID_SUBJECT                         — mailto: de contacto (lo pide el estándar)
 * Sin ellas los avisos se guardan igual y simplemente no salen al celular.
 */

type Vapid = { publicKey: string; privateKey: string; subject: string };

let configurado: Vapid | null | undefined;

function vapid(): Vapid | null {
  if (configurado !== undefined) return configurado;
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:noresponder@kristallfilm.com";
  if (!publicKey || !privateKey) {
    configurado = null;
    return null;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    configurado = { publicKey, privateKey, subject };
  } catch (err) {
    log.error({ err }, "Claves VAPID inválidas: los avisos no salen al celular");
    configurado = null;
  }
  return configurado;
}

/** La clave pública que necesita el navegador para suscribirse. */
export function vapidPublicKey(): string | null {
  return vapid()?.publicKey ?? null;
}

export type PushItem = {
  userId: string;
  type: string;
  title: string;
  message: string;
  link?: string | null;
};

/**
 * Algunos avisos (visitas y llamadas asignadas) traen HTML armado para la
 * campanita y el mail. En la notificación del sistema solo entra texto.
 */
function aTexto(html: string, max = 180): string {
  const texto = html
    .replace(/<(br|\/p|\/div|\/li|\/tr)[^>]*>/gi, " · ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s*(·\s*)+/g, " · ")
    .replace(/\s+/g, " ")
    .replace(/^ · | · $/g, "")
    .trim();
  return texto.length > max ? `${texto.slice(0, max - 1)}…` : texto;
}

/** Solo rutas internas: el link sale de nuestro código, pero no cuesta asegurarlo. */
function linkInterno(link: string | null | undefined): string {
  return link && link.startsWith("/") && !link.startsWith("//") ? link : "/notifications";
}

async function enviar(items: PushItem[]): Promise<void> {
  const userIds = [...new Set(items.map((i) => i.userId))];
  const subs = await prisma.pushSubscription.findMany({
    where: { userId: { in: userIds } },
    select: { id: true, userId: true, endpoint: true, p256dh: true, auth: true },
  });
  if (!subs.length) return;

  const muertas: string[] = [];
  const usadas: string[] = [];

  await Promise.all(
    items.flatMap((item) => {
      const payload = JSON.stringify({
        title: aTexto(item.title, 90),
        body: aTexto(item.message),
        link: linkInterno(item.link),
        // Mismo tag = el aviso nuevo reemplaza al anterior en vez de apilarse
        // (cinco mensajes del mismo chat son una sola notificación).
        tag: `${item.type}:${linkInterno(item.link)}`,
      });
      return subs
        .filter((s) => s.userId === item.userId)
        .map(async (s) => {
          try {
            await webpush.sendNotification(
              { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
              payload,
              { TTL: 60 * 60 * 24, urgency: "high", timeout: 10_000 },
            );
            usadas.push(s.id);
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            // 404/410: el navegador dio de baja la suscripción (desinstaló la
            // app, borró datos, revocó el permiso). No vuelve: se borra.
            if (status === 404 || status === 410) muertas.push(s.id);
            else log.warn({ status, err: (err as Error).message }, "Falló un aviso push");
          }
        });
    }),
  );

  if (muertas.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: muertas } } });
  if (usadas.length) {
    await prisma.pushSubscription.updateMany({
      where: { id: { in: [...new Set(usadas)] } },
      data: { lastUsedAt: new Date() },
    });
  }
}

/**
 * Manda los avisos a los dispositivos de cada usuario. No espera la red: el
 * que guardó el aviso no tiene por qué quedarse esperando a Google o Apple.
 * El CRM corre como servidor Node propio, así que la promesa termina igual
 * después de contestar el request.
 */
export function pushToUsers(items: PushItem[]): void {
  if (!items.length || esDemo() || !vapid()) return;
  void enviar(items).catch((err) => log.error({ err }, "No se pudieron mandar los avisos push"));
}

/**
 * Crea avisos de la campanita y los manda al celular. Reemplaza a
 * `prisma.notification.create` / `createMany` en todo el CRM.
 */
export async function createNotifications(rows: Prisma.NotificationCreateManyInput[]): Promise<void> {
  if (!rows.length) return;
  await prisma.notification.createMany({ data: rows });
  pushToUsers(
    rows.map((r) => ({ userId: r.userId, type: r.type, title: r.title, message: r.message, link: r.link })),
  );
}
