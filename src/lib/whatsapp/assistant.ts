import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { assistantConfig } from "@/lib/visit-assistant/config";
import type { Reply } from "@/lib/visit-assistant/flow";
import { sendReplyButtons, sendTextMessage, WhatsAppApiError } from "@/lib/whatsapp/client";
import { peerKey } from "@/lib/whatsapp/peer";
import type { WhatsAppInboundMessage, WhatsAppMetadata } from "@/types/whatsapp";

const log = createLogger("lib/whatsapp/assistant");

/**
 * Puerta de entrada del asistente de visitas por WhatsApp. La conversación y los
 * avisos viven en `src/lib/visit-assistant/`, y lo que no es de una visita lo
 * contesta el asistente del CRM (`src/lib/crm-assistant/`). Acá se decide qué
 * mensajes son para él y se contesta una sola vez.
 *
 * El gerente (y quien más esté en la lista) le escribe a un número del negocio
 * (hoy, WPP Nati) como si fuera su asistente. Ese número también lo usan algunos clientes, así que la regla es
 * estrecha: un mensaje va al asistente **solo** si llegó al número del
 * asistente **y** lo mandó alguien de la lista (ver `visit-assistant/config.ts`).
 * Todo lo demás sigue el camino de siempre (bandeja, ficha, avisos), y sin
 * configurar el asistente está apagado.
 *
 * Lo que entra por acá no se guarda como conversación ni crea fichas: quien
 * escribe es del equipo, no un lead. Queda en `whatsapp_assistant_messages`, que además sirve para
 * no procesar dos veces el mismo `wamid` cuando Meta reintenta.
 */

const FAILED: Reply = { text: "Tuve un problema y no pude hacerlo. Probá de nuevo en un rato." };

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
 * Atiende un mensaje para el asistente. Idempotente por `wamid`: la fila se crea antes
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

  const reply = await replyTo(message);
  if (!reply) return true;

  try {
    const sent = reply.buttons?.length
      ? await sendReplyButtons(message.from, reply.text, reply.buttons, metadata.phone_number_id)
      : await sendTextMessage(message.from, reply.text, metadata.phone_number_id);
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

/** Que algo falle no puede dejar a quien escribió sin respuesta: creería que quedó agendado. */
async function replyTo(message: WhatsAppInboundMessage): Promise<Reply | null> {
  try {
    // Import dinámico: arrastra la IA, que el resto del webhook no usa.
    const { answer } = await import("@/lib/visit-assistant/flow");
    return await answer(message);
  } catch (err) {
    log.error({ err, wamid: message.id }, "El asistente de visitas falló");
    return FAILED;
  }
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
