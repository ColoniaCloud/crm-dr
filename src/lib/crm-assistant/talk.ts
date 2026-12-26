import { runAssistant, type AssistantResult } from "@/lib/assistant-core";
import { applyChange, ChangeRefused, planChange } from "@/lib/crm-assistant/changes";
import { clip, toWhatsApp } from "@/lib/crm-assistant/format";
import { createLogger } from "@/lib/logger";
import type { Context, Reply } from "@/lib/visit-assistant/flow";
import { loadSession, saveSession, takeSession, type Talk, type VisitDraft } from "@/lib/visit-assistant/session";
import { arDate, arTime, readDateTime } from "@/lib/visit-assistant/time";

const log = createLogger("lib/crm-assistant/talk");

/**
 * El asistente del CRM por WhatsApp: el mismo de la web (`assistant-core.ts`),
 * con los permisos del usuario de quien escribe.
 *
 * Consultar contesta directo. Guardar, nunca: el cambio vuelve propuesto, se
 * muestra con lo que se va a guardar y recién se hace con el toque en «Sí,
 * guardar». El botón lleva una llave que vale una sola vez, para ese número, por
 * una hora y solo para el último cambio propuesto.
 */

/** Tope de Meta para el texto de un mensaje con botones. */
const MAX_BUTTON_TEXT = 1024;
const MAX_TURNS = 12;
/** Consultas intermedias por mensaje: alcanza para buscar un cliente y algunos productos. */
const MAX_STEPS = 4;
const MAX_TURN_TEXT = 1500;
const QUESTION = "¿Lo guardo? Contestá con el botón.";
const EXPIRED = "Ese mensaje ya no está activo, así que no guardé nada. Si todavía lo querés, pedímelo de nuevo.";
const YES = /^(s[ií]|sip|dale|ok|okay|listo|confirmo|confirmar|guardalo|guardar|(s[ií],? )?(dale|guardar|guardalo))[\s.!]*$/i;

/** Lo que hace falta para seguir con la visita en `flow.ts`. */
type VisitRequest = { visit: Pick<VisitDraft, "client" | "date" | "time" | "notes"> };

export async function askCrm(text: string, ctx: Context): Promise<Reply | VisitRequest> {
  const { user, from, now } = ctx;
  const history = (await loadSession("charla", from, now))?.data.turns ?? [];
  const { data, proposed } = await think(text, history, user);

  if (proposed?.tool === "schedule_visit") return { visit: visitOf(proposed.input) };
  const reply = proposed ? await propose(proposed, ctx) : { text: toWhatsApp(data) || "¿Me lo decís de otra manera?" };
  await remember(text, reply.text, ctx);
  return reply;
}

/** Le deja al modelo hacer consultas intermedias antes de contestar o de proponer un cambio. */
async function think(message: string, history: Talk["turns"], user: Context["user"]): Promise<AssistantResult> {
  const previousSteps: NonNullable<Parameters<typeof runAssistant>[0]["previousSteps"]> = [];
  for (;;) {
    const result = await runAssistant({
      message,
      history,
      actor: { userId: user.id, role: user.role },
      internalFetchHeaders: {},
      readOnly: true,
      previousSteps,
    });
    if (result.status !== 200) throw new Error(`El asistente del CRM contestó ${result.status}: ${result.data.error ?? ""}`);
    // Con los pasos agotados se muestra lo último que encontró.
    if (!result.step || previousSteps.length >= MAX_STEPS) return result;
    previousSteps.push({ ...result.step, result: toWhatsApp(result.data) });
  }
}

async function propose(
  { tool, input, more }: { tool: string; input: Record<string, unknown>; more: boolean },
  ctx: Context
): Promise<Reply> {
  const plan = await planChange(tool, input, ctx.user, ctx.now);
  if ("ask" in plan) return { text: clip(plan.ask, 4000) };

  const summary = more ? `${plan.summary}\n\nVamos de a un cambio: después pedime el siguiente.` : plan.summary;
  const text = `${summary}\n\n${QUESTION}`;
  // Recortarlo sería pedir un sí para algo que no se ve entero.
  if (text.length > MAX_BUTTON_TEXT) {
    return { text: "Es demasiado largo para mostrártelo entero acá. Mandámelo más corto o cargalo desde el CRM. No guardé nada." };
  }
  const token = await saveSession("cambio", ctx.from, { change: plan.change, summary, userId: ctx.user.id }, ctx.now);
  return { text, buttons: confirmButtons(token) };
}

function confirmButtons(token: string): Reply["buttons"] {
  return [
    { id: `cambio:si:${token}`, title: "Sí, guardar" },
    { id: `cambio:no:${token}`, title: "No guardar" },
  ];
}

/** Contestó "sí" por escrito con un cambio esperando: se le vuelve a mostrar con sus botones. */
export async function repeatChange(text: string, ctx: Context): Promise<Reply | null> {
  if (!YES.test(text)) return null;
  const pending = await loadSession("cambio", ctx.from, ctx.now);
  if (!pending || pending.data.userId !== ctx.user.id) return null;
  return { text: `${pending.data.summary}\n\n${QUESTION}`, buttons: confirmButtons(pending.token) };
}

export async function answerChange(action: string, token: string, ctx: Context): Promise<Reply> {
  // Tomarlo lo borra: de dos toques seguidos, uno solo llega más allá de acá.
  const pending = await takeSession("cambio", ctx.from, token, ctx.now);
  if (!pending || pending.userId !== ctx.user.id) return { text: EXPIRED };

  const saving = action === "si";
  const text = saving ? await save(pending.change, token, ctx) : "Listo, no guardo nada.";
  await remember(saving ? "Sí, guardar" : "No guardar", text, ctx);
  return { text };
}

async function save(change: Parameters<typeof applyChange>[0], token: string, ctx: Context): Promise<string> {
  try {
    return await applyChange(change, ctx.user, ctx.now, token);
  } catch (err) {
    if (err instanceof ChangeRefused) return err.message;
    // Pudo fallar antes o después de guardar: no se le dice ni que sí ni que no.
    log.error({ err, kind: change.kind }, "Falló un cambio confirmado por WhatsApp");
    return "Tuve un problema al guardarlo y no sé si quedó. Miralo en el CRM antes de pedírmelo de nuevo.";
  }
}

/** Que no se pueda anotar la charla no cambia lo que ya se contestó o se guardó. */
async function remember(said: string, answered: string, { from, now }: Context): Promise<void> {
  try {
    const turns = (await loadSession("charla", from, now))?.data.turns ?? [];
    turns.push(
      { role: "user", content: clip(said, MAX_TURN_TEXT) },
      { role: "assistant", content: clip(answered, MAX_TURN_TEXT) }
    );
    await saveSession("charla", from, { turns: turns.slice(-MAX_TURNS) }, now);
  } catch (err) {
    log.error({ err }, "No se pudo anotar la charla del asistente del CRM");
  }
}

function visitOf(input: Record<string, unknown>): VisitRequest["visit"] {
  const when = readDateTime(input.scheduled_date);
  const text = (value: unknown) => (typeof value === "string" && value.trim()) || null;
  return {
    client: text(input.contact_search),
    date: when ? arDate(when.at) : null,
    time: when?.hasTime ? arTime(when.at) : null,
    notes: text(input.notes),
  };
}
