import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { conArriendo } from "@/lib/lock";
import { createLogger } from "@/lib/logger";
import { sendTemplateMessage, sendTextMessage, WhatsAppApiError } from "@/lib/whatsapp/client";
import { cleanParam } from "@/lib/whatsapp/outbound";
import { assistantConfig, isWindowOpen, noticeTargets, type AssistantUser } from "@/lib/visit-assistant/config";
import { contactAddress, contactName, type VisitContact } from "@/lib/visit-assistant/contacts";
import { VISIT_TEMPLATES, type VisitTemplateKey } from "@/lib/visit-assistant/templates";
import { arDate, arDayRange, arHour, arTime, longDate } from "@/lib/visit-assistant/time";
import type { WhatsAppStatus } from "@/types/whatsapp";

const log = createLogger("lib/visit-assistant/notices");

/**
 * Los mensajes que el asistente manda solo (a quiénes: `noticeTargets`):
 *   - agenda:    a las 9, las visitas del día (o que no tiene);
 *   - previa:    media hora antes de cada visita;
 *   - resultado: una hora después, cómo le fue.
 *
 * Lo dispara el cron cada 5 minutos. En cada vuelta se miran las visitas como
 * están **ahora** en el CRM: una que se movió, se canceló (se borró) o se
 * completó no dispara el aviso viejo. A cada uno le llegan las
 * visitas que tiene asignadas, también las que se cargaron desde el CRM.
 *
 * Cada uno sale como mucho una vez (ver `claim`). Si el cron estuvo caído, un
 * aviso atrasado sale solo si todavía sirve.
 */

const MINUTE_MS = 60 * 1000;
const LEASE_MS = 4 * MINUTE_MS;

const AGENDA_HOUR = 9;
/** A la tarde la agenda "de la mañana" ya no sirve. */
const AGENDA_LAST_HOUR = 12;
const BEFORE_MS = 30 * MINUTE_MS;
const AFTER_MS = 60 * MINUTE_MS;
/** Hasta cuánto después de su hora se pregunta por una visita. */
const AFTER_GRACE_MS = 3 * 60 * MINUTE_MS;

const MAX_ATTEMPTS = 3;
/** Error de Meta: pasaron más de 24 h desde el último mensaje. */
const WINDOW_CLOSED = 131047;
/** Lo que entra de la lista de visitas en una variable de plantilla. */
const MAX_LIST = 600;

const LANGUAGE = "es_AR";

type Notice = {
  key: string;
  kind: "agenda" | "previa" | "resultado";
  /** El texto con la ventana de 24 h abierta. */
  text: string;
  /** La plantilla para cuando está cerrada. */
  template: VisitTemplateKey;
  variables: string[];
  visit?: { id: string; contactId: string; contactName: string; scheduledFor: Date };
};

export type NoticesRun = { enviados: number; fallidos: number };

/** `null`: el asistente está apagado o ya había otra vuelta en curso. */
export async function runVisitNotices(now = new Date()): Promise<NoticesRun | null> {
  const config = assistantConfig();
  if (!config) return null;

  return conArriendo("visit-assistant", LEASE_MS, async () => {
    const targets = await noticeTargets(config);
    if (!targets.length) log.error("Avisos de visitas sin destinatario: el usuario no existe en el CRM");

    const run: NoticesRun = { enviados: 0, fallidos: 0 };
    for (const { user, to } of targets) {
      for (const notice of await dueNotices(user, now)) {
        const sent = await deliver(notice, user, to, config.phoneNumberId, now);
        if (sent === true) run.enviados++;
        if (sent === false) run.fallidos++;
      }
    }
    return run;
  });
}

// ─── Qué toca ────────────────────────────────────────────────────────────────

async function dueNotices(user: AssistantUser, now: Date): Promise<Notice[]> {
  const [agenda, before, after] = await Promise.all([dueAgenda(user, now), dueBefore(user, now), dueAfter(user, now)]);
  return [...agenda, ...before, ...after];
}

async function visitsOf(user: AssistantUser, scheduledDate: Prisma.DateTimeFilter) {
  return prisma.visit.findMany({
    where: { assignedToId: user.id, completed: false, scheduledDate },
    orderBy: { scheduledDate: "asc" },
    include: { contact: true },
  });
}

async function dueAgenda(user: AssistantUser, now: Date): Promise<Notice[]> {
  const hour = arHour(now);
  if (hour < AGENDA_HOUR || hour >= AGENDA_LAST_HOUR) return [];

  const today = arDate(now);
  const { start, end } = arDayRange(today);
  const visits = await visitsOf(user, { gte: start, lt: end });
  const name = user.name.trim().split(/\s+/)[0];
  const day = longDate(now);
  const base = { key: `agenda:${user.id}:${today}`, kind: "agenda" as const };

  if (!visits.length) {
    return [
      {
        ...base,
        text: `Buen día, ${name}. Hoy, ${day}, no tenés visitas agendadas.`,
        template: "agendaEmpty",
        variables: [name, day],
      },
    ];
  }

  const lines = visits.map((v) => [`${arTime(v.scheduledDate)} ${contactName(v.contact)}`, v.contact.city?.trim()].filter(Boolean).join(", "));
  return [
    {
      ...base,
      text: `Buen día, ${name}. Hoy, ${day}, tenés ${visits.length === 1 ? "1 visita" : `${visits.length} visitas`}:\n\n${lines.join("\n")}`,
      template: "agenda",
      variables: [name, day, joinLines(lines)],
    },
  ];
}

async function dueBefore(user: AssistantUser, now: Date): Promise<Notice[]> {
  const visits = await visitsOf(user, { gt: now, lte: new Date(now.getTime() + BEFORE_MS) });
  return visits
    // Agendada con menos de media hora: la acaba de cargar, no hace falta recordársela.
    .filter((v) => v.createdAt.getTime() <= v.scheduledDate.getTime() - BEFORE_MS)
    .map((v) => {
      const name = contactName(v.contact);
      const hour = arTime(v.scheduledDate);
      const address = contactAddress(v.contact);
      const phone = phoneOf(v.contact);
      return {
        key: visitKey("previa", v),
        kind: "previa",
        text: [
          `A las ${hour} tenés la visita con ${name}.`,
          address ? `Dirección: ${address}` : "",
          phone ? `Teléfono: ${phone}` : "",
          v.notes ? `Nota: ${v.notes}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        template: "before",
        variables: [hour, name, address || "sin cargar", phone || "sin cargar"],
        visit: { id: v.id, contactId: v.contactId, contactName: name, scheduledFor: v.scheduledDate },
      };
    });
}

async function dueAfter(user: AssistantUser, now: Date): Promise<Notice[]> {
  const due = now.getTime() - AFTER_MS;
  const visits = await visitsOf(user, { gt: new Date(due - AFTER_GRACE_MS), lte: new Date(due) });
  return visits
    // Cargada con una fecha que ya había pasado: se está anotando algo viejo.
    .filter((v) => v.createdAt < v.scheduledDate)
    .map((v) => {
      const name = contactName(v.contact);
      const when = `${longDate(v.scheduledDate)} a las ${arTime(v.scheduledDate)}`;
      return {
        key: visitKey("resultado", v),
        kind: "resultado",
        text: `¿Cómo te fue en la visita con ${name} del ${when}? Contame por acá y lo guardo como nota en su ficha.`,
        template: "after",
        variables: [name, when],
        visit: { id: v.id, contactId: v.contactId, contactName: name, scheduledFor: v.scheduledDate },
      };
    });
}

/** Con el horario adentro: si la visita se mueve, el aviso del horario nuevo es otro. */
function visitKey(kind: string, v: { id: string; scheduledDate: Date }): string {
  return `${kind}:${v.id}:${v.scheduledDate.toISOString()}`;
}

function phoneOf(c: Pick<VisitContact, "phone" | "whatsapp">): string {
  return c.phone?.trim() || c.whatsapp?.trim() || "";
}

/** Las visitas en una sola línea; las que no entran se cuentan. */
function joinLines(lines: string[]): string {
  let out = lines[0].slice(0, MAX_LIST);
  for (let i = 1; i < lines.length; i++) {
    const next = `${out}; ${lines[i]}`;
    if (next.length > MAX_LIST) return `${out}; y ${lines.length - i} más`;
    out = next;
  }
  return out;
}

// ─── Mandar una sola vez ─────────────────────────────────────────────────────

/** `null`: no le tocaba a esta vuelta (ya salió, o no se sabe si salió). */
async function deliver(
  notice: Notice,
  user: AssistantUser,
  to: string,
  phoneNumberId: string,
  now: Date
): Promise<boolean | null> {
  if (!(await claim(notice, user, to))) return null;

  const done = (data: Prisma.WhatsAppAssistantNoticeUpdateInput) =>
    prisma.whatsAppAssistantNotice.update({ where: { key: notice.key }, data });
  try {
    const wamid = await send(notice, to, phoneNumberId, now);
    await done({ status: "SENT", wamid, sentAt: now, error: null });
    return true;
  } catch (err) {
    // Si Meta contestó que no, no salió y se puede reintentar. Un corte de red o
    // un 5xx no dicen si salió: ante la duda no se manda de nuevo.
    const rejected = err instanceof WhatsAppApiError && err.httpStatus >= 400 && err.httpStatus < 500;
    const reason = err instanceof WhatsAppApiError ? `${err.httpStatus} ${err.code ?? ""} ${err.message}` : String(err);
    log.error({ err, key: notice.key, template: VISIT_TEMPLATES[notice.template].name }, "No salió un aviso de visitas");
    await done({ status: rejected ? "FAILED" : "UNKNOWN", error: reason.slice(0, 500) });
    return false;
  }
}

/** Reserva el aviso antes de mandarlo. Solo se vuelve a reservar uno que Meta rechazó. */
async function claim(notice: Notice, user: AssistantUser, to: string): Promise<boolean> {
  const { key, kind, visit } = notice;
  try {
    await prisma.whatsAppAssistantNotice.create({
      data: {
        key,
        kind,
        userId: user.id,
        to,
        visitId: visit?.id,
        contactId: visit?.contactId,
        contactName: visit?.contactName.slice(0, 190),
        scheduledFor: visit?.scheduledFor,
      },
    });
    return true;
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
  }
  const existing = await prisma.whatsAppAssistantNotice.findUnique({ where: { key } });
  if (!existing || existing.status !== "FAILED" || existing.attempts >= MAX_ATTEMPTS) return false;
  const { count } = await prisma.whatsAppAssistantNotice.updateMany({
    where: { key, status: "FAILED", attempts: existing.attempts },
    data: { status: "PENDING", attempts: existing.attempts + 1, to },
  });
  return count === 1;
}

/** Texto libre si la ventana está abierta (es gratis hasta cierto volumen); si no, la plantilla. */
async function send(notice: Notice, to: string, phoneNumberId: string, now: Date): Promise<string | null> {
  if (await isWindowOpen(to, now)) {
    try {
      const sent = await sendTextMessage(to, notice.text, phoneNumberId);
      return sent.messages?.[0]?.id ?? null;
    } catch (err) {
      if (!(err instanceof WhatsAppApiError && err.code === WINDOW_CLOSED)) throw err;
    }
  }
  const sent = await sendTemplateMessage(
    to,
    VISIT_TEMPLATES[notice.template].name,
    LANGUAGE,
    [{ type: "body", parameters: notice.variables.map((v) => ({ type: "text", text: cleanParam(v) })) }],
    phoneNumberId
  );
  return sent.messages?.[0]?.id ?? null;
}

/** Meta puede aceptar un mensaje y avisar después que no lo entregó: ese se reintenta. */
export async function noteDeliveryFailure(status: WhatsAppStatus): Promise<void> {
  if (status.status !== "failed") return;
  const error = status.errors?.[0];
  await prisma.whatsAppAssistantNotice.updateMany({
    where: { wamid: status.id, status: "SENT" },
    data: { status: "FAILED", error: `${error?.code ?? ""} ${error?.title ?? "Meta no lo entregó"}`.trim().slice(0, 500) },
  });
}
