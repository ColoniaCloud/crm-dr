import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { sendTextMessage, WhatsAppApiError } from "@/lib/whatsapp/client";
import { peerKey } from "@/lib/whatsapp/peer";
import type { WhatsAppInboundMessage, WhatsAppMetadata } from "@/types/whatsapp";

const log = createLogger("lib/whatsapp/assistant");

/**
 * Asistente de visitas por WhatsApp (primer paso: solo el filtro).
 *
 * El gerente le escribe a un número del negocio (hoy, WPP Nati) como si fuera su
 * asistente. Ese número también lo usan algunos clientes, así que la regla es
 * estrecha: un mensaje va al asistente **solo** si llegó al número del
 * asistente **y** lo mandó alguien de la lista. Todo lo demás sigue el camino de
 * siempre (bandeja, ficha, avisos).
 *
 * Variables de entorno (si falta cualquiera de las dos, el asistente está
 * apagado y el webhook se comporta exactamente como antes):
 *   ASSISTANT_PHONE_NUMBER_ID  id del número en la Cloud API (no el número en sí)
 *   ASSISTANT_ALLOWED_SENDERS  números que le hablan al asistente, separados por
 *                              coma, con código de país (ej. 5491112345678)
 *
 * Lo que entra por acá no se guarda como conversación ni crea fichas: el gerente
 * no es un lead. Queda en `whatsapp_assistant_messages`, que además sirve para
 * no procesar dos veces el mismo `wamid` cuando Meta reintenta.
 *
 * Por ahora la respuesta es un "Recibido" fijo, para probar el circuito. Es
 * texto libre: anda porque el gerente escribe primero (ventana de 24 h abierta).
 */

export const ASSISTANT_ACK_TEXT = "Recibido";

type AssistantConfig = { phoneNumberId: string; senders: Set<string> };

/** Se lee en cada llamada: así un cambio de entorno no pide reiniciar nada más que el proceso. */
function assistantConfig(): AssistantConfig | null {
  const phoneNumberId = (process.env.ASSISTANT_PHONE_NUMBER_ID ?? "").trim();
  const senders = new Set(
    (process.env.ASSISTANT_ALLOWED_SENDERS ?? "")
      .split(",")
      // Solo dígitos y el móvil argentino sin el 9 (Meta manda `549…` en los
      // mensajes y `54…` en los estados): quien carga la variable puede
      // escribir cualquiera de las dos formas.
      .map((n) => peerKey(n.trim()))
      .filter(Boolean)
  );
  if (!phoneNumberId || senders.size === 0) return null;
  return { phoneNumberId, senders };
}

/**
 * ¿Este intercambio es entre el número del asistente y alguien de la lista?
 * `peer` es el otro lado: el `from` de un mensaje entrante, el `recipient_id` de
 * un estado o el `to` de un eco.
 */
export function isAssistantPeer(phoneNumberId: string | null | undefined, peer: string | null | undefined): boolean {
  const config = assistantConfig();
  if (!config || !phoneNumberId || phoneNumberId !== config.phoneNumberId) return false;
  const number = peerKey(peer ?? "");
  return Boolean(number) && config.senders.has(number);
}

/**
 * Atiende un mensaje del gerente. Idempotente por `wamid`: la fila se crea antes
 * de responder, así que un reintento de Meta (o dos entregas simultáneas) choca
 * con la clave única y no responde dos veces.
 *
 * Devuelve si lo procesó (false = ya estaba).
 */
export async function handleAssistantMessage(
  wabaId: string,
  metadata: WhatsAppMetadata,
  message: WhatsAppInboundMessage
): Promise<boolean> {
  const claimed = await claim({
    wamid: message.id,
    phoneNumberId: metadata.phone_number_id,
    wabaId,
    from: message.from,
    type: message.type,
    content: message as unknown as Prisma.InputJsonValue,
    timestamp: fromEpochSeconds(message.timestamp),
  });
  if (!claimed) {
    log.info({ wamid: message.id }, "Mensaje del asistente repetido, se ignora");
    return false;
  }

  try {
    const sent = await sendTextMessage(message.from, ASSISTANT_ACK_TEXT, metadata.phone_number_id);
    await prisma.whatsAppAssistantMessage.update({
      where: { wamid: message.id },
      data: { replyWamid: sent.messages?.[0]?.id ?? null, repliedAt: new Date() },
    });
  } catch (err) {
    // No se reintenta: Meta ya recibió su 200 y reenviar el webhook no lo
    // arreglaría. Queda anotado en la fila y en el log.
    const reason = err instanceof WhatsAppApiError ? `${err.httpStatus} ${err.code ?? ""} ${err.message}` : String(err);
    log.error({ err, wamid: message.id }, "El asistente no pudo responder");
    await prisma.whatsAppAssistantMessage
      .update({ where: { wamid: message.id }, data: { replyError: reason.slice(0, 500) } })
      .catch(() => undefined);
  }
  return true;
}

async function claim(data: {
  wamid: string;
  phoneNumberId: string;
  wabaId: string;
  from: string;
  type: string;
  content: Prisma.InputJsonValue;
  timestamp: Date;
}): Promise<boolean> {
  try {
    await prisma.whatsAppAssistantMessage.create({ data });
    return true;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
    throw err;
  }
}

/** Meta manda el epoch en segundos, como string. */
function fromEpochSeconds(value: string): Date {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
}
