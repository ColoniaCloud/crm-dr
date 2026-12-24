import { prisma } from "@/lib/prisma";
import { peerKey, peerVariants } from "@/lib/whatsapp/peer";

/**
 * Configuración del asistente de visitas. Se lee del entorno en cada llamada.
 *
 *   ASSISTANT_PHONE_NUMBER_ID  id en la Cloud API del número del asistente
 *   ASSISTANT_ALLOWED_SENDERS  números que le hablan, separados por coma
 *   ASSISTANT_USER_EMAIL       (opcional) usuario del CRM dueño de las visitas
 *   ASSISTANT_NOTIFY_TO        (opcional) cuál de los números recibe los avisos
 *
 * Sin las dos primeras el asistente está apagado.
 */

/** El gerente de hoy; el mismo criterio que `factura-notify.ts`. */
const DEFAULT_USER_EMAIL = "carlos@kristallfilm.com";

export type AssistantConfig = {
  phoneNumberId: string;
  /** Los números habilitados, normalizados con `peerKey`. */
  senders: Set<string>;
};

export function assistantConfig(): AssistantConfig | null {
  const phoneNumberId = (process.env.ASSISTANT_PHONE_NUMBER_ID ?? "").trim();
  const senders = new Set(allowedNumbers().map(peerKey));
  if (!phoneNumberId || senders.size === 0) return null;
  return { phoneNumberId, senders };
}

/** Solo dígitos: quien carga la variable puede escribir "+54 9 11 ...". */
function allowedNumbers(): string[] {
  return (process.env.ASSISTANT_ALLOWED_SENDERS ?? "")
    .split(",")
    .map((n) => n.replace(/\D/g, ""))
    .filter(Boolean);
}

export type AssistantUser = { id: string; name: string };

/** El usuario del CRM a nombre de quien se agenda y de quien son las visitas que se avisan. */
export async function assistantUser(): Promise<AssistantUser | null> {
  const email = process.env.ASSISTANT_USER_EMAIL?.trim() || DEFAULT_USER_EMAIL;
  return prisma.user.findFirst({ where: { email, deletedAt: null }, select: { id: true, name: true } });
}

/**
 * A qué número van los avisos automáticos: el configurado (si está habilitado:
 * si no, su respuesta no volvería al asistente) o el último que escribió.
 */
export async function noticeNumber(config: AssistantConfig): Promise<string | null> {
  const chosen = (process.env.ASSISTANT_NOTIFY_TO ?? "").replace(/\D/g, "");
  if (chosen && config.senders.has(peerKey(chosen))) return chosen;

  const last = await prisma.whatsAppAssistantMessage.findFirst({
    where: { from: { in: [...config.senders].flatMap(peerVariants) } },
    orderBy: { timestamp: "desc" },
    select: { from: true },
  });
  return last?.from ?? allowedNumbers()[0] ?? null;
}

const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Margen para no mandar texto libre justo cuando se cierra la ventana. */
const WINDOW_MARGIN_MS = 5 * 60 * 1000;

/**
 * ¿Se le puede escribir libre a este número? Meta lo permite hasta 24 h después
 * de su último mensaje; fuera de eso, solo con una plantilla aprobada.
 */
export async function isWindowOpen(to: string, now: Date): Promise<boolean> {
  const last = await prisma.whatsAppAssistantMessage.findFirst({
    where: { from: { in: peerVariants(peerKey(to)) } },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  });
  return Boolean(last && now.getTime() - last.timestamp.getTime() < WINDOW_MS - WINDOW_MARGIN_MS);
}
