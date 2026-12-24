import { prisma } from "@/lib/prisma";
import { logOperatorAction } from "@/lib/notifications";
import { contactName, contactsById } from "@/lib/visit-assistant/contacts";
import type { AssistantUser } from "@/lib/visit-assistant/config";
import { shortDateTime } from "@/lib/visit-assistant/time";

/**
 * Lo que cada uno cuenta después de una visita, guardado donde corresponde. Todo
 * se busca por usuario: lo que contesta uno nunca puede quedar en la visita de otro.
 */

/** Pasado este tiempo, un mensaje suelto ya no se toma como respuesta (citando la pregunta, sí). */
const ANSWER_WINDOW_MS = 48 * 60 * 60 * 1000;

export type ResultNotice = {
  id: string;
  visitId: string | null;
  contactId: string | null;
  contactName: string | null;
  scheduledFor: Date | null;
};

/** Las preguntas de "cómo te fue" que siguen sin respuesta, la más nueva primero. */
export async function pendingResults(user: AssistantUser, now: Date): Promise<ResultNotice[]> {
  return prisma.whatsAppAssistantNotice.findMany({
    where: {
      kind: "resultado",
      userId: user.id,
      status: "SENT",
      answeredAt: null,
      sentAt: { gte: new Date(now.getTime() - ANSWER_WINDOW_MS) },
    },
    orderBy: { sentAt: "desc" },
  });
}

/** La pregunta que está citando, si citó una. Vale aunque ya la haya contestado: suma otra nota. */
export async function quotedResult(wamid: string | undefined, user: AssistantUser): Promise<ResultNotice | null> {
  if (!wamid) return null;
  return prisma.whatsAppAssistantNotice.findFirst({ where: { wamid, kind: "resultado", userId: user.id } });
}

export async function resultById(id: string, user: AssistantUser): Promise<ResultNotice | null> {
  return prisma.whatsAppAssistantNotice.findFirst({ where: { id, kind: "resultado", userId: user.id } });
}

/** "Vidriería Sur, 31/12/2026 10:00" */
export function resultLabel(n: ResultNotice): string {
  return [n.contactName ?? "Visita", n.scheduledFor ? shortDateTime(n.scheduledFor) : ""].filter(Boolean).join(", ");
}

/**
 * Guarda el resultado como nota en la ficha del contacto y en la visita.
 * Devuelve `null` si la ficha ya no existe. No la marca como completada: eso se
 * lo pregunta aparte, porque el resultado puede ser que no se hizo.
 */
export async function saveResult(
  notice: ResultNotice,
  text: string,
  user: AssistantUser,
  now: Date
): Promise<{ contact: string; canComplete: boolean } | null> {
  const visit = notice.visitId ? await prisma.visit.findUnique({ where: { id: notice.visitId } }) : null;
  const contactId = visit?.contactId ?? notice.contactId;
  const [contact] = contactId ? await contactsById([contactId]) : [];
  if (!contact) return null;

  const when = notice.scheduledFor ? ` del ${shortDateTime(notice.scheduledFor)}` : "";
  await prisma.leadActivity.create({
    data: {
      contactId: contact.id,
      userId: user.id,
      type: "NOTE",
      title: `Resultado de la visita${when}`,
      description: text,
    },
  });
  await prisma.whatsAppAssistantNotice.update({ where: { id: notice.id }, data: { answeredAt: now } });
  if (visit) {
    await prisma.visit.updateMany({
      where: { id: visit.id },
      data: { result: [visit.result, text].filter(Boolean).join("\n\n") },
    });
  }
  await logOperatorAction({
    userId: user.id,
    action: "VISIT_RESULT",
    entityType: "VISIT",
    entityId: visit?.id,
    description: `Contó por WhatsApp el resultado de la visita${when} con "${contactName(contact)}"`,
    link: "/calendar/visits",
  });
  return { contact: contactName(contact), canComplete: Boolean(visit && !visit.completed) };
}

/** Marca la visita como completada. Devuelve `false` si ya lo estaba o ya no existe. */
export async function completeVisit(notice: ResultNotice, user: AssistantUser, now: Date): Promise<boolean> {
  if (!notice.visitId) return false;
  const { count } = await prisma.visit.updateMany({
    where: { id: notice.visitId, completed: false },
    data: { completed: true, completedDate: now },
  });
  if (count === 0) return false;
  await logOperatorAction({
    userId: user.id,
    action: "UPDATE_VISIT",
    entityType: "VISIT",
    entityId: notice.visitId,
    description: `Completó por WhatsApp la visita con "${notice.contactName ?? "un contacto"}"`,
    link: "/calendar/visits",
  });
  return true;
}
