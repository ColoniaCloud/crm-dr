import { createLogger } from "@/lib/logger";
import { answerChange, askCrm, repeatChange } from "@/lib/crm-assistant/talk";
import { crmAssistantEnabled, userOf, type AssistantUser } from "@/lib/visit-assistant/config";
import {
  contactAddress,
  contactName,
  contactsById,
  describeContact,
  MAX_OPTIONS,
  searchVisitContacts,
  type VisitContact,
} from "@/lib/visit-assistant/contacts";
import { readMessage } from "@/lib/visit-assistant/parse";
import {
  completeVisit,
  pendingResults,
  quotedResult,
  resultById,
  resultLabel,
  saveResult,
  type ResultNotice,
} from "@/lib/visit-assistant/results";
import { createVisit, findClash } from "@/lib/visit-assistant/schedule";
import { dropSession, loadSession, saveSession, takeSession, type VisitDraft } from "@/lib/visit-assistant/session";
import { arInstant, arTime, longDate } from "@/lib/visit-assistant/time";
import type { WhatsAppInboundMessage } from "@/types/whatsapp";

const log = createLogger("lib/visit-assistant/flow");

/**
 * La conversación del asistente de visitas: recibe un mensaje y
 * devuelve qué contestarle. Lo que no es de una visita lo contesta el asistente
 * del CRM (`src/lib/crm-assistant/`), salvo que esté apagado.
 *
 * Para agendar hacen falta cliente, día y hora. Lo que falta se pregunta, y lo
 * último es siempre confirmar el contacto con un botón: recién con ese toque se
 * crea la visita. Los mensajes muestran la fecha completa porque "el jueves que
 * viene" se puede entender de dos maneras.
 */

export type Reply = { text: string; buttons?: { id: string; title: string }[] };

const HELP =
  "Puedo agendarte visitas. Escribime, por ejemplo: «agendar visita el jueves a las 10 con Juan Pérez».";
const CRM_HELP =
  "También podés preguntarme por contactos, ventas, saldos, stock o garantías, y pedirme que arme un presupuesto o que anote una llamada, una tarea o un pago.";
const EXPIRED = "Ese mensaje ya no está activo. Si querés agendar la visita, escribímela de nuevo.";
/** El tope de WhatsApp para el título de un botón. */
const BUTTON_TITLE = 20;

export type Context = { from: string; now: Date; user: AssistantUser };

/** `null`: no hay nada que contestar (una reacción, por ejemplo). */
export async function answer(message: WhatsAppInboundMessage, now = new Date()): Promise<Reply | null> {
  if (message.type === "reaction") return null;

  const user = await userOf(message.from);
  if (!user) {
    log.error("El usuario de quien le escribe al asistente de visitas no existe en el CRM (ASSISTANT_ALLOWED_SENDERS)");
    return { text: "Todavía no puedo agendar: falta configurar tu usuario del CRM." };
  }
  const ctx: Context = { from: message.from, now, user };

  const button = buttonId(message);
  if (button) return handleButton(button, ctx);

  const shared = sharedContact(message);
  if (shared) return handleSharedContact(shared, ctx);

  const text = textOf(message);
  if (!text) return { text: `Por ahora solo leo texto y contactos compartidos. ${help()}` };
  return handleText(text, message.context?.id, ctx);
}

// ─── Texto ───────────────────────────────────────────────────────────────────

async function handleText(text: string, quoted: string | undefined, ctx: Context): Promise<Reply> {
  const about = await quotedResult(quoted, ctx.user);
  if (about) return storeResult(about, text, ctx);

  const session = await loadSession("visita", ctx.from, ctx.now);
  const waiting = await pendingResults(ctx.user, ctx.now);
  const draft = session?.data ?? null;
  const crm = crmAssistantEnabled();
  if (crm && !draft) {
    // Un "sí" escrito no guarda nada: el cambio se confirma con el botón.
    const repeated = await repeatChange(text, ctx);
    if (repeated) return repeated;
  }
  const read = await readMessage(text, {
    now: ctx.now,
    draft: draft && { client: draft.client, date: draft.date, time: draft.time, notes: draft.notes },
    lastQuestion: draft?.question ?? null,
    awaitingResult: waiting.map(resultLabel),
  });

  switch (read.intent) {
    case "resultado":
      return assignResult(text, waiting, ctx);
    case "cancelar":
      if ((await dropSession("cambio", ctx.from)) && !draft) return { text: "Listo, no guardo nada." };
      if (!draft) return { text: "Las visitas ya agendadas se mueven o se cancelan desde el calendario del CRM." };
      await dropSession("visita", ctx.from);
      return { text: "Listo, no agendo nada." };
    case "agendar": {
      const previous = read.isNew ? null : draft;
      return advance(
        {
          client: read.client ?? previous?.client ?? null,
          date: read.date ?? previous?.date ?? null,
          time: read.time ?? previous?.time ?? null,
          notes: read.notes ?? previous?.notes ?? null,
          options: [],
          question: null,
        },
        ctx
      );
    }
    default: {
      if (!crm) return { text: HELP };
      const reply = await askCrm(text, ctx);
      // Pidió una visita que la primera lectura no vio: sigue el camino de siempre.
      return "visit" in reply ? advance({ ...reply.visit, options: [], question: null }, ctx) : reply;
    }
  }
}

function help(): string {
  return crmAssistantEnabled() ? `${HELP} ${CRM_HELP}` : HELP;
}

/** Con lo que hay de la visita, pregunta lo que falta o pide confirmar el contacto. */
async function advance(draft: VisitDraft, ctx: Context): Promise<Reply> {
  if (!draft.client) return ask(draft, "¿Con quién es la visita?", ctx);

  const contacts = await searchVisitContacts(draft.client);
  if (contacts.length === 0) {
    return ask(
      { ...draft, client: null },
      `No encontré a «${draft.client}» en el CRM. Escribime el nombre como figura en la ficha o el teléfono, o compartime el contacto.`,
      ctx
    );
  }
  if (contacts.length > MAX_OPTIONS) {
    return ask(
      draft,
      `Hay varios contactos que coinciden con «${draft.client}». Escribime el nombre completo, la empresa o el teléfono.`,
      ctx
    );
  }

  if (!draft.date) return ask(draft, "¿Qué día es la visita?", ctx);
  if (!draft.time) return ask(draft, `¿A qué hora, el ${longDate(arInstant(draft.date, "12:00"), true)}?`, ctx);

  const at = arInstant(draft.date, draft.time);
  if (at <= ctx.now) {
    return ask(
      { ...draft, date: null, time: null },
      `El ${longDate(at, true)} a las ${arTime(at)} ya pasó. ¿Qué día y a qué hora es?`,
      ctx
    );
  }
  return confirmContact(draft, contacts, at, ctx);
}

async function ask(draft: VisitDraft, question: string, ctx: Context): Promise<Reply> {
  await saveSession("visita", ctx.from, { ...draft, options: [], question }, ctx.now);
  return { text: question };
}

/** El último paso: qué contacto es. El toque en un contacto agenda la visita. */
async function confirmContact(draft: VisitDraft, contacts: VisitContact[], at: Date, ctx: Context): Promise<Reply> {
  const clash = await findClash(ctx.user.id, at);
  const details = joined([
    `${longDate(at, true)}, ${arTime(at)}`,
    draft.notes ? `Nota: ${draft.notes}` : "",
    clash ? `Ojo: ya tenés una visita con ${clash.contact} a las ${arTime(clash.at)}.` : "",
  ]);
  const single = contacts.length === 1;
  const question = single ? "¿Agendo la visita?" : "¿Con cuál agendo la visita?";
  const token = await saveSession("visita", ctx.from, { ...draft, options: contacts.map((c) => c.id), question }, ctx.now);

  if (single) {
    const address = contactAddress(contacts[0]);
    return {
      text: `${joined([describeContact(contacts[0]), address ? `Dirección: ${address}` : "", details])}\n\n${question}`,
      buttons: [
        { id: `visita:contacto:${token}:0`, title: "Sí, agendar" },
        { id: `visita:cambiar:${token}`, title: "Cambiar" },
        { id: `visita:cancelar:${token}`, title: "Cancelar" },
      ],
    };
  }

  const buttons = contacts.map((c, i) => ({
    id: `visita:contacto:${token}:${i}`,
    title: numbered(i, contactName(c)),
  }));
  // Con tres opciones no queda lugar para un cuarto botón.
  if (buttons.length < 3) buttons.push({ id: `visita:cambiar:${token}`, title: "Ninguno" });
  return {
    text: [
      joined([`Encontré ${contacts.length} contactos para «${draft.client}»:`, ...contacts.map((c, i) => `${i + 1}. ${describeContact(c)}`)]),
      details,
      contacts.length < 3 ? question : `${question} Si no es ninguno, escribime el nombre completo.`,
    ].join("\n\n"),
    buttons,
  };
}

// ─── Contacto compartido ─────────────────────────────────────────────────────

/** Sirve para empezar una visita o para decir de quién es la que está en curso. */
async function handleSharedContact(client: string, ctx: Context): Promise<Reply> {
  const draft = (await loadSession("visita", ctx.from, ctx.now))?.data;
  return advance(
    {
      client,
      date: draft?.date ?? null,
      time: draft?.time ?? null,
      notes: draft?.notes ?? null,
      options: [],
      question: null,
    },
    ctx
  );
}

// ─── Botones ─────────────────────────────────────────────────────────────────

async function handleButton(id: string, ctx: Context): Promise<Reply> {
  const [prefix, action, key = "", index = ""] = id.split(":");
  if (prefix === "cambio" && crmAssistantEnabled()) return answerChange(action, key, ctx);
  if (prefix !== "visita") return { text: help() };

  switch (action) {
    case "contacto":
      return pickContact(key, Number(index), ctx);
    case "cambiar":
      return changeDraft(key, ctx);
    case "cancelar":
      return (await takeSession("visita", ctx.from, key, ctx.now)) ? { text: "Listo, no agendo nada." } : { text: EXPIRED };
    case "resultado":
      return pickResult(key, Number(index), ctx);
    case "completar": {
      const notice = await resultById(key, ctx.user);
      const done = notice && (await completeVisit(notice, ctx.user, ctx.now));
      return { text: done ? "Listo, la marqué como completada." : "Esa visita ya estaba completada o no está más en el CRM." };
    }
    case "pendiente":
      return { text: "Dale, la dejo pendiente." };
    default:
      return { text: help() };
  }
}

async function pickContact(token: string, index: number, ctx: Context): Promise<Reply> {
  const draft = await takeSession("visita", ctx.from, token, ctx.now);
  if (!draft?.date || !draft.time) return { text: EXPIRED };

  const [contact] = await contactsById([draft.options[index]].filter(Boolean));
  if (!contact) return ask({ ...draft, client: null }, "Esa ficha ya no está en el CRM. ¿Con quién es la visita?", ctx);

  const at = arInstant(draft.date, draft.time);
  if (at <= ctx.now) {
    return ask({ ...draft, client: contactName(contact), date: null, time: null }, "Ese horario ya pasó. ¿Qué día y a qué hora es?", ctx);
  }

  await createVisit({ user: ctx.user, contact, at, notes: draft.notes });
  const address = contactAddress(contact);
  return {
    text: joined([
      `Listo, agendé la visita con ${contactName(contact)} para el ${longDate(at, true)} a las ${arTime(at)}.`,
      address ? `Dirección: ${address}` : "",
    ]),
  };
}

async function changeDraft(token: string, ctx: Context): Promise<Reply> {
  const draft = await takeSession("visita", ctx.from, token, ctx.now);
  if (!draft) return { text: EXPIRED };
  // "Ninguno" también llega acá: si había varias fichas, el nombre no sirvió.
  const several = draft.options.length > 1;
  return ask(
    { ...draft, client: several ? null : draft.client },
    several
      ? "Escribime el nombre completo, la empresa o el teléfono, o compartime el contacto."
      : "Decime qué cambio: el cliente, el día o la hora.",
    ctx
  );
}

// ─── Cómo te fue ─────────────────────────────────────────────────────────────

/** Un resultado sin citar la pregunta: si hay más de una visita posible, no se adivina. */
async function assignResult(text: string, waiting: ResultNotice[], ctx: Context): Promise<Reply> {
  if (waiting.length === 0) {
    return { text: "No tengo ninguna visita esperando resultado. Podés cargarlo como nota en la ficha, desde el CRM." };
  }
  if (waiting.length === 1) return storeResult(waiting[0], text, ctx);

  const options = waiting.slice(0, 3);
  const token = await saveSession("resultado", ctx.from, { text, noticeIds: options.map((n) => n.id) }, ctx.now);
  return {
    text: ["¿De qué visita me contás?", ...options.map((n, i) => `${i + 1}. ${resultLabel(n)}`)].join("\n"),
    buttons: options.map((n, i) => ({
      id: `visita:resultado:${token}:${i}`,
      title: numbered(i, n.contactName ?? "Visita"),
    })),
  };
}

async function pickResult(token: string, index: number, ctx: Context): Promise<Reply> {
  const pending = await takeSession("resultado", ctx.from, token, ctx.now);
  const notice = pending?.noticeIds[index] ? await resultById(pending.noticeIds[index], ctx.user) : null;
  if (!pending || !notice) return { text: "Ese mensaje ya no está activo. Contame de nuevo cómo te fue." };
  return storeResult(notice, pending.text, ctx);
}

async function storeResult(notice: ResultNotice, text: string, ctx: Context): Promise<Reply> {
  const saved = await saveResult(notice, text, ctx.user, ctx.now);
  if (!saved) return { text: "No pude guardarlo: esa ficha ya no está en el CRM." };
  const done = `Lo guardé como nota en la ficha de ${saved.contact}.`;
  if (!saved.canComplete) return { text: done };
  return {
    text: `${done} ¿Marco la visita como completada?`,
    buttons: [
      { id: `visita:completar:${notice.id}`, title: "Sí, completada" },
      { id: `visita:pendiente:${notice.id}`, title: "Dejarla pendiente" },
    ],
  };
}

// ─── Leer el mensaje ─────────────────────────────────────────────────────────

/** Los mensajes vienen de afuera: se leen a mano, sin confiar en la forma. */
type Loose = {
  type?: string;
  text?: { body?: unknown };
  button?: { payload?: unknown };
  interactive?: { button_reply?: { id?: unknown } };
  contacts?: { name?: { formatted_name?: unknown }; phones?: { phone?: unknown; wa_id?: unknown }[] }[];
};

function textOf(message: WhatsAppInboundMessage): string {
  const body = (message as Loose).text?.body;
  return message.type === "text" && typeof body === "string" ? body.trim() : "";
}

function buttonId(message: WhatsAppInboundMessage): string | null {
  const m = message as Loose;
  const id = m.type === "interactive" ? m.interactive?.button_reply?.id : null;
  return typeof id === "string" ? id : null;
}

/** El teléfono de un contacto compartido (identifica mejor que el nombre) o, si no trae, el nombre. */
function sharedContact(message: WhatsAppInboundMessage): string | null {
  const m = message as Loose;
  if (m.type !== "contacts") return null;
  const card = m.contacts?.[0];
  const phone = card?.phones?.map((p) => p.wa_id ?? p.phone).find((p) => typeof p === "string" && p);
  const name = card?.name?.formatted_name;
  return typeof phone === "string" ? phone : typeof name === "string" ? name : null;
}

/** Una línea por dato, sin las vacías. */
function joined(lines: string[]): string {
  return lines.filter(Boolean).join("\n");
}

/** El número adelante hace que dos nombres iguales no den dos botones iguales (Meta los rechaza). */
function numbered(index: number, name: string): string {
  const title = `${index + 1}. ${name}`;
  return title.length > BUTTON_TITLE ? `${title.slice(0, BUTTON_TITLE - 1)}…` : title;
}
