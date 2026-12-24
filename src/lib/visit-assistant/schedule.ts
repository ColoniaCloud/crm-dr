import { prisma } from "@/lib/prisma";
import { logOperatorAction } from "@/lib/notifications";
import { createLogger } from "@/lib/logger";
import type { AssistantUser } from "@/lib/visit-assistant/config";
import { contactName, type VisitContact } from "@/lib/visit-assistant/contacts";
import { shortDateTime } from "@/lib/visit-assistant/time";

const log = createLogger("lib/visit-assistant/schedule");

/** A menos de esto de otra visita, se avisa antes de agendar (no se impide). */
const CLASH_MS = 60 * 60 * 1000;

/** Otra visita pendiente de esa persona cerca de ese horario. */
export async function findClash(userId: string, at: Date): Promise<{ at: Date; contact: string } | null> {
  const visit = await prisma.visit.findFirst({
    where: {
      assignedToId: userId,
      completed: false,
      scheduledDate: { gt: new Date(at.getTime() - CLASH_MS), lt: new Date(at.getTime() + CLASH_MS) },
    },
    orderBy: { scheduledDate: "asc" },
    include: { contact: { select: { firstName: true, lastName: true, company: true } } },
  });
  return visit ? { at: visit.scheduledDate, contact: contactName(visit.contact) } : null;
}

/** Crea la visita a nombre de quien la pidió, con el mismo rastro que deja el CRM en la ficha y en la auditoría. */
export async function createVisit(args: {
  user: AssistantUser;
  contact: VisitContact;
  at: Date;
  notes: string | null;
}): Promise<void> {
  const { user, contact, at, notes } = args;
  const visit = await prisma.visit.create({
    data: { contactId: contact.id, assignedToId: user.id, createdById: user.id, scheduledDate: at, notes },
  });

  // La visita ya está: lo que sigue es rastro y no puede hacerla fallar.
  const when = shortDateTime(at);
  await prisma.leadActivity
    .create({
      data: {
        contactId: contact.id,
        userId: user.id,
        type: "VISIT",
        title: "Visita agendada",
        description: `Visita programada para ${when}\nAgendada por WhatsApp · Asignada a: ${user.name}${notes ? `\nNotas: ${notes}` : ""}`,
      },
    })
    .catch((err) => log.error({ err, visitId: visit.id }, "No se pudo anotar la visita en la ficha"));
  await logOperatorAction({
    userId: user.id,
    action: "VISIT_SCHEDULED",
    entityType: "VISIT",
    entityId: visit.id,
    description: `Agendó por WhatsApp una visita con "${contactName(contact)}" para el ${when}`,
    link: "/calendar/visits",
  });
}
