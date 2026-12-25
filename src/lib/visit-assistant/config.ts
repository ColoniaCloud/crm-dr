import { prisma } from "@/lib/prisma";
import { peerKey, peerVariants } from "@/lib/whatsapp/peer";

/**
 * Configuración del asistente de visitas. Se lee del entorno en cada llamada.
 *
 *   ASSISTANT_PHONE_NUMBER_ID  id en la Cloud API del número del asistente
 *   ASSISTANT_ALLOWED_SENDERS  números que le hablan, separados por coma. Cada
 *                              uno puede llevar su usuario del CRM después de
 *                              dos puntos: `5491100000000,59899000000:ana@…`
 *   ASSISTANT_USER_EMAIL       (opcional) usuario de los números que no lo llevan
 *   ASSISTANT_NOTIFY_TO        (opcional) qué números reciben los avisos
 *   ASSISTANT_CRM              (opcional) `off` deja solo las visitas
 *
 * Sin las dos primeras el asistente está apagado.
 */

/** El gerente de hoy; el mismo criterio que `factura-notify.ts`. */
const DEFAULT_USER_EMAIL = "carlos@kristallfilm.com";

type Sender = { number: string; email: string };

export type AssistantConfig = {
  phoneNumberId: string;
  /** Los números habilitados, por su clave normalizada (`peerKey`). */
  senders: Map<string, Sender>;
};

export function assistantConfig(): AssistantConfig | null {
  const phoneNumberId = (process.env.ASSISTANT_PHONE_NUMBER_ID ?? "").trim();
  const senders = new Map<string, Sender>();
  for (const entry of (process.env.ASSISTANT_ALLOWED_SENDERS ?? "").split(",")) {
    const [rawNumber, email = ""] = entry.split(":");
    const number = digits(rawNumber);
    if (number) senders.set(peerKey(number), { number, email: email.trim().toLowerCase() || defaultEmail() });
  }
  if (!phoneNumberId || senders.size === 0) return null;
  return { phoneNumberId, senders };
}

/** Quien carga la variable puede escribir "+54 9 11 ...". */
const digits = (value: string) => value.replace(/\D/g, "");

function defaultEmail(): string {
  return (process.env.ASSISTANT_USER_EMAIL?.trim() || DEFAULT_USER_EMAIL).toLowerCase();
}

/** ¿Contesta también lo que no es una visita? (ver `src/lib/crm-assistant/`) */
export function crmAssistantEnabled(): boolean {
  return process.env.ASSISTANT_CRM?.trim().toLowerCase() !== "off";
}

export type AssistantUser = { id: string; name: string; role: string };

/**
 * El usuario del CRM de quien escribe desde ese número: a su nombre quedan las
 * visitas y las notas. `null` si no existe; nunca se cae al de otra persona.
 */
export async function userOf(from: string): Promise<AssistantUser | null> {
  const sender = assistantConfig()?.senders.get(peerKey(from));
  return sender ? findUser(sender.email) : null;
}

function findUser(email: string): Promise<AssistantUser | null> {
  return prisma.user.findFirst({ where: { email, deletedAt: null }, select: { id: true, name: true, role: true } });
}

export type NoticeTarget = { user: AssistantUser; to: string };

/**
 * A quiénes les llegan los avisos automáticos, cada uno con sus propias visitas.
 *
 * Con `ASSISTANT_NOTIFY_TO`, a esos números (uno por usuario). Sin ella, solo al
 * usuario por defecto, en el último número desde el que escribió: sumar a
 * alguien al asistente no lo suscribe a los avisos.
 */
export async function noticeTargets(config: AssistantConfig): Promise<NoticeTarget[]> {
  const chosen = (process.env.ASSISTANT_NOTIFY_TO ?? "")
    .split(",")
    // Un número sin habilitar no sirve: su respuesta no volvería al asistente.
    .flatMap((n) => config.senders.get(peerKey(n)) ?? []);
  const senders = chosen.length ? chosen : await defaultSender(config);

  const targets = new Map<string, NoticeTarget>();
  for (const { number, email } of senders) {
    const user = await findUser(email);
    if (user && !targets.has(user.id)) targets.set(user.id, { user, to: number });
  }
  return [...targets.values()];
}

async function defaultSender(config: AssistantConfig): Promise<Sender[]> {
  const email = defaultEmail();
  const own = [...config.senders].filter(([, sender]) => sender.email === email);
  if (own.length <= 1) return own.map(([, sender]) => sender);

  const last = await prisma.whatsAppAssistantMessage.findFirst({
    where: { from: { in: own.flatMap(([key]) => peerVariants(key)) } },
    orderBy: { timestamp: "desc" },
    select: { from: true },
  });
  return [last ? { number: last.from, email } : own[0][1]];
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
