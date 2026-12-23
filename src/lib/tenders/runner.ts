import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createNotifications } from "@/lib/push";
import { esDemo } from "@/lib/demo-context";
import { createLogger } from "@/lib/logger";
import { notifySuperadmins, notifyUsersExcept } from "@/lib/agents/notify";
import { PortalSession } from "@/lib/tenders/http";
import { fetchDetailFresh, listUpcoming, searchByName } from "@/lib/tenders/readers/comprar";
import { searchTucuman, tucumanAwards } from "@/lib/tenders/readers/tucuman";
import { searchWordpress } from "@/lib/tenders/readers/wordpress";
import { boletinDetail, chubutDetail, listChubut, listLaRioja, searchBoletin } from "@/lib/tenders/readers/simple";
import type { FoundProcess } from "@/lib/tenders/readers/types";
import { jurisdictionByCode } from "@/lib/tenders/jurisdictions";
import { announceRunToAgent } from "@/lib/tenders/agent-bridge";
import { NOISY_TERMS, SEARCH_TERMS, cleanExtraTerms, looksRelevant } from "@/lib/tenders/keywords";
import { classifyProcesses, type ClassifyInput } from "@/lib/tenders/classify";
import { classifyStatus, type TenderStatus } from "@/lib/tenders/status";
import { getTenderConfig } from "@/lib/tenders/config";
import { firstRunFrom, isArWeekend, nextRunAfter } from "@/lib/tenders/dates";

const log = createLogger("lib/tenders/runner");

/**
 * Una pasada de la vigía de licitaciones:
 *
 *   1. Lee cada portal elegido en la configuración (los que tienen lector).
 *   2. Se queda con lo que el nombre dice que *puede* ser de láminas.
 *   3. Lo nuevo lo clasifica la IA; lo que ya estaba solo se actualiza.
 *   4. De lo que vale la pena abre el detalle: link estable, lugar y, si se
 *      resolvió, a quién se adjudicó y por cuánto.
 *   5. Avisa a los SUPERADMIN si apareció algo abierto.
 *
 * Solo lee portales públicos: no inicia sesión, no descarga pliegos, no
 * manda nada a nadie de afuera.
 */

/** Una corrida colgada (el proceso se reinició a la mitad) deja de bloquear después de esto. */
const STALE_RUN_MS = 2 * 60 * 60 * 1000;
const MAX_DETAILS_PER_RUN = 80;
/** Largo de la columna `processNumber` en `tender_opportunities` (schema.prisma). */
const PROCESS_NUMBER_MAX = 120;
const normalizeProcessNumber = (raw: string) => raw.slice(0, PROCESS_NUMBER_MAX);
/**
 * Hasta dónde para atrás se guardan los procesos resueltos. El buscador de
 * COMPR.AR trae procesos de 2016 en adelante: para saber quién compra láminas
 * y a qué precio alcanza con el último año y medio.
 */
const HISTORY_MS = 548 * 24 * 60 * 60 * 1000;

/** Lo que agrega abrir el detalle de un proceso. */
type Detail = Partial<FoundProcess> & { participants?: number | null; offers?: number | null };

type Candidate = FoundProcess & {
  jurisdiction: string;
  status: TenderStatus;
  /** Abre el detalle. Solo lo tienen los lectores donde el detalle aporta algo. */
  loadDetail?: () => Promise<Detail | null>;
};

/** El Boletín Oficial se mira para atrás menos que los portales: cada aviso se publica varias veces. */
const BOLETIN_DAYS = 120;

type SourceResult = { code: string; name: string; ok: boolean; scanned: number; error?: string };

let runningHere = false;

export type StartResult = { started: true; runId: string } | { started: false; reason: string; runId?: string };

/** Hay una corrida en curso (en este proceso o, según la base, en otro). */
async function activeRun() {
  return prisma.tenderRun.findFirst({
    where: { status: "RUNNING", startedAt: { gt: new Date(Date.now() - STALE_RUN_MS) } },
    orderBy: { startedAt: "desc" },
  });
}

/**
 * Arranca una corrida y devuelve enseguida: la búsqueda tarda minutos (cada
 * portal se lee con pausas) y el botón "Buscar ahora" no puede esperarla. La
 * pantalla sigue el avance leyendo la fila de `TenderRun`.
 */
export type StartOptions = {
  trigger: "SCHEDULED" | "MANUAL";
  userId?: string;
  /**
   * Búsqueda específica (la que se le pide a Tomás): solo estas fuentes. Sin
   * esto, las elegidas en la configuración.
   */
  jurisdictions?: string[];
  /** Solo estas palabras, en vez de las de siempre más las extra de la configuración. */
  terms?: string[];
  /** Tomás la pidió desde una conversación: ahí avisa cuando termina. */
  agentId?: string;
  replyChannelId?: string;
};

export async function startTenderRun(opts: StartOptions): Promise<StartResult> {
  if (runningHere) return { started: false, reason: "Ya hay una búsqueda en curso." };
  const active = await activeRun();
  if (active) return { started: false, reason: "Ya hay una búsqueda en curso.", runId: active.id };

  const config = await getTenderConfig();
  const wanted = opts.jurisdictions?.length ? opts.jurisdictions : config.jurisdictions;
  const codes = wanted.filter((c) => jurisdictionByCode(c)?.reader);
  if (!codes.length) {
    return {
      started: false,
      reason: opts.jurisdictions?.length
        ? "Ninguna de esas fuentes tiene lector."
        : "No hay ninguna jurisdicción con lector elegida en la configuración.",
    };
  }
  const terms = opts.terms?.length ? cleanExtraTerms(opts.terms) : null;
  if (opts.terms?.length && !terms?.length) return { started: false, reason: "Las palabras a buscar no son válidas." };

  runningHere = true;
  const run = await prisma.tenderRun.create({
    data: {
      trigger: opts.trigger,
      status: "RUNNING",
      jurisdictions: codes,
      startedById: opts.userId ?? null,
      terms: terms ?? undefined,
      agentId: opts.agentId ?? null,
      replyChannelId: opts.replyChannelId ?? null,
    },
  });

  // Una búsqueda específica no cuenta como la búsqueda automática ni corre la fecha de la próxima.
  const specific = Boolean(opts.jurisdictions?.length || terms);
  if (specific) {
    // nada que reprogramar
  } else if (opts.trigger === "SCHEDULED") {
    // Se reprograma al arrancar y no al terminar: si la corrida se cae a la
    // mitad, el cron no la repite cada hora hasta que alguien se dé cuenta.
    await prisma.tenderWatchConfig.update({
      where: { id: config.id },
      data: { lastRunAt: run.startedAt, nextRunAt: nextRunAfter(run.startedAt, config.intervalDays) },
    });
  } else {
    await prisma.tenderWatchConfig.update({ where: { id: config.id }, data: { lastRunAt: run.startedAt } });
  }

  void executeRun(run.id, codes, terms ? { only: terms } : { extra: config.extraTerms }, config.notifyByEmail)
    .catch(async (err) => {
      log.error({ err, runId: run.id }, "La búsqueda de licitaciones falló");
      await prisma.tenderRun
        .update({
          where: { id: run.id },
          data: { status: "FAILED", finishedAt: new Date(), error: err instanceof Error ? err.message : String(err) },
        })
        .catch(() => {});
      await announceRunToAgent(run.id).catch(() => {});
    })
    .finally(() => {
      runningHere = false;
    });

  return { started: true, runId: run.id };
}

/**
 * Lo que llama el cron. Corre solo si la búsqueda está activa, ya llegó la
 * fecha programada y no es fin de semana en Argentina.
 */
export async function runTendersIfDue(now = new Date()): Promise<{ ran: boolean; reason: string; runId?: string }> {
  const config = await getTenderConfig();
  if (!config.enabled) return { ran: false, reason: "pausada" };
  if (!config.nextRunAt) {
    const next = firstRunFrom(now);
    await prisma.tenderWatchConfig.update({ where: { id: config.id }, data: { nextRunAt: next } });
    return { ran: false, reason: `programada para ${next.toISOString()}` };
  }
  if (config.nextRunAt.getTime() > now.getTime()) return { ran: false, reason: "todavía no toca" };
  if (isArWeekend(now)) return { ran: false, reason: "fin de semana" };

  const res = await startTenderRun({ trigger: "SCHEDULED" });
  return res.started ? { ran: true, reason: "arrancó", runId: res.runId } : { ran: false, reason: res.reason, runId: res.runId };
}

type Terms = { only: string[] } | { extra: string[] };

async function readSource(code: string, terms: Terms): Promise<{ result: SourceResult; candidates: Candidate[] }> {
  const j = jurisdictionByCode(code)!;
  const reader = j.reader!;
  const session = new PortalSession();
  const byNumber = new Map<string, FoundProcess & { loadDetail?: Candidate["loadDetail"] }>();
  const now = new Date();
  const since = new Date(now.getTime() - HISTORY_MS);
  const extraTerms = "only" in terms ? terms.only : terms.extra;
  const searchTerms = "only" in terms ? terms.only : [...SEARCH_TERMS, ...terms.extra];
  let scanned = 0;
  // La primera aparición gana: en COMPR.AR su página es la que sirve para abrir el detalle.
  const add = (rows: (FoundProcess & { loadDetail?: Candidate["loadDetail"] })[]) => {
    scanned += rows.length;
    for (const r of rows) {
      // El número se recorta una sola vez, acá: así la búsqueda en la base, el
      // guardado y la corrida siguiente usan siempre el mismo valor. El detalle
      // de COMPR.AR sigue comparando contra el número completo del portal.
      const processNumber = normalizeProcessNumber(r.processNumber);
      if (!byNumber.has(processNumber)) byNumber.set(processNumber, { ...r, processNumber });
    }
  };

  /** Una búsqueda por palabra, tolerando que fallen algunas palabras pero no todas. */
  const perTerm = async (fn: (term: string) => Promise<(FoundProcess & { loadDetail?: Candidate["loadDetail"] })[]>) => {
    const failures: string[] = [];
    for (const term of searchTerms) {
      try {
        add(await fn(term));
      } catch (err) {
        failures.push(`«${term}»: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failures.length === searchTerms.length) throw new Error(failures[0]);
  };

  try {
    switch (reader.kind) {
      case "comprar-busqueda":
        await perTerm(async (term) =>
          (await searchByName(session, reader.url, term, NOISY_TERMS.has(term) ? 2 : 5)).map((r) => ({
            ...r,
            loadDetail: async () => {
              const d = await fetchDetailFresh(session, reader.url, r);
              return d
                ? { url: d.url, place: d.place, awards: d.awards, participants: d.participants, offers: d.offers }
                : null;
            },
          }))
        );
        break;
      case "comprar-proxima":
        add(await listUpcoming(session, reader.url));
        break;
      case "tucuman":
        await perTerm(async (term) =>
          (await searchTucuman(session, term)).map((r) => ({
            ...r,
            loadDetail:
              r.statusRaw && /adjudicad/i.test(r.statusRaw) && r.url
                ? async () => ({ awards: await tucumanAwards(session, r.url!) })
                : undefined,
          }))
        );
        break;
      case "wordpress":
        await perTerm((term) => searchWordpress(session, reader.url, term, since));
        break;
      case "chubut":
        add(
          (await listChubut(session, reader.url, since)).map((r) => ({
            ...r,
            loadDetail: r.url ? () => chubutDetail(session, r.url!) : undefined,
          }))
        );
        break;
      case "larioja":
        add(await listLaRioja(session, reader.url));
        break;
      case "boletin": {
        const boSince = new Date(now.getTime() - BOLETIN_DAYS * 86_400_000);
        await perTerm(async (term) =>
          (await searchBoletin(session, term, boSince)).map((r) => ({
            ...r,
            loadDetail: r.url ? () => boletinDetail(session, r.url!) : undefined,
          }))
        );
        break;
      }
    }
  } catch (err) {
    return {
      result: { code, name: j.name, ok: false, scanned, error: err instanceof Error ? err.message : String(err) },
      candidates: [],
    };
  }

  const oldest = now.getTime() - HISTORY_MS;
  const candidates = [...byNumber.values()]
    .filter((r) => !r.openingAt || r.openingAt.getTime() >= oldest)
    .filter((r) => looksRelevant(`${r.title} ${r.searchText ?? ""}`, extraTerms))
    .map((r) => ({ ...r, jurisdiction: code, status: classifyStatus(r.statusRaw, r.openingAt, now) }));
  return { result: { code, name: j.name, ok: true, scanned }, candidates };
}

const keyOf = (jurisdiction: string, processNumber: string) => `${jurisdiction}|${processNumber}`;
const needsReclassify = (note: string | null) => !note || note.startsWith("Sin clasificar");

async function executeRun(runId: string, codes: string[], terms: Terms, notifyByEmail: boolean): Promise<void> {
  const sources: SourceResult[] = [];
  const candidates: Candidate[] = [];

  // Una fuente por vez: son pocas y así ningún portal recibe dos sesiones juntas.
  for (const code of codes) {
    const { result, candidates: found } = await readSource(code, terms);
    sources.push(result);
    candidates.push(...found);
    await prisma.tenderRun.update({
      where: { id: runId },
      data: { sources: sources as unknown as Prisma.InputJsonValue, scanned: sources.reduce((a, s) => a + s.scanned, 0) },
    });
  }

  const existing = candidates.length
    ? await prisma.tenderOpportunity.findMany({
        where: { OR: candidates.map((c) => ({ jurisdiction: c.jurisdiction, processNumber: c.processNumber })) },
      })
    : [];
  const existingByKey = new Map(existing.map((e) => [keyOf(e.jurisdiction, e.processNumber), e]));

  // A la IA van solo los nuevos (y los que quedaron sin clasificar otra vez).
  const toClassify: ClassifyInput[] = candidates
    .filter((c) => {
      const e = existingByKey.get(keyOf(c.jurisdiction, c.processNumber));
      return !e || needsReclassify(e.aiNote);
    })
    .map((c) => ({ key: keyOf(c.jurisdiction, c.processNumber), title: c.title, buyer: c.buyer, buyerGroup: c.buyerGroup, place: null }));
  const verdicts = await classifyProcesses(toClassify);

  const now = new Date();
  let created = 0;
  let updated = 0;
  let details = 0;
  const newlyOpen: string[] = [];
  const newlyResolved: string[] = [];

  const saveFailures: string[] = [];

  for (const c of candidates) {
    try {
      const outcome = await saveCandidate(c);
      if (outcome === "created") created++;
      else updated++;
    } catch (err) {
      // Un proceso que no se puede guardar no frena al resto de la corrida.
      log.error({ err, runId, processNumber: c.processNumber, jurisdiction: c.jurisdiction }, "No se pudo guardar una licitación");
      saveFailures.push(`${c.jurisdiction} ${c.processNumber.slice(0, 80)}: ${err instanceof Error ? err.message.split("\n").filter(Boolean).pop() : String(err)}`);
    }
  }

  async function saveCandidate(c: Candidate): Promise<"created" | "updated"> {
    const key = keyOf(c.jurisdiction, c.processNumber);
    const prev = existingByKey.get(key);
    const verdict = verdicts.get(key);
    const relevance = verdict?.relevance ?? prev?.relevance ?? "MAYBE";
    const statusChanged = !prev || prev.status !== c.status;

    // El detalle se abre cuando aporta algo: la primera vez que se ve algo que
    // vale la pena, y cuando cambia de estado (para leer la adjudicación).
    let detail: Detail | null = null;
    const wantsDetail =
      relevance !== "NO" &&
      Boolean(c.loadDetail) &&
      details < MAX_DETAILS_PER_RUN &&
      (!prev?.detailFetchedAt || (statusChanged && c.status !== "OPEN"));
    if (wantsDetail) {
      details++;
      detail = await c.loadDetail!().catch((err) => {
        log.warn({ err, processNumber: c.processNumber }, "No se pudo abrir el detalle");
        return null;
      });
      // El detalle puede traer la fecha de apertura (Chubut, Boletín Oficial): el estado se recalcula.
      if (detail?.openingAt || detail?.statusRaw) {
        c.openingAt = detail.openingAt ?? c.openingAt;
        c.statusRaw = detail.statusRaw ?? c.statusRaw;
        c.status = classifyStatus(c.statusRaw, c.openingAt, now);
      }
    }
    const awards = detail?.awards?.length ? detail.awards : c.awards?.length ? c.awards : null;
    const finalStatusChanged = !prev || prev.status !== c.status;

    const common = {
      expediente: c.expediente?.slice(0, 120) ?? null,
      title: c.title,
      processType: c.processType?.slice(0, 120) ?? null,
      buyer: c.buyer?.slice(0, 255) ?? null,
      buyerGroup: c.buyerGroup?.slice(0, 255) ?? null,
      openingAt: c.openingAt,
      statusRaw: c.statusRaw?.slice(0, 80) ?? null,
      status: c.status,
      lastSeenAt: now,
      ...(c.url ? { url: c.url.slice(0, 512) } : {}),
      ...(c.place ? { place: c.place.slice(0, 255) } : {}),
      ...(awards ? { awards: awards as unknown as Prisma.InputJsonValue } : {}),
      ...(detail
        ? {
            ...(detail.url ? { url: detail.url.slice(0, 512) } : {}),
            ...(detail.place ? { place: detail.place.slice(0, 255) } : {}),
            ...(detail.participants !== undefined ? { participantsCount: detail.participants } : {}),
            ...(detail.offers !== undefined ? { offersCount: detail.offers } : {}),
            detailFetchedAt: now,
          }
        : {}),
    };
    const fromVerdict = verdict
      ? {
          relevance: verdict.relevance,
          category: verdict.category,
          aiNote: verdict.note,
          // La provincia de un portal provincial es la del portal; la IA ubica solo los nacionales.
          ...(verdict.province && !jurisdictionByCode(c.jurisdiction)?.province ? { province: verdict.province } : {}),
        }
      : {};

    if (!prev) {
      const j = jurisdictionByCode(c.jurisdiction);
      await prisma.tenderOpportunity.create({
        data: {
          jurisdiction: c.jurisdiction,
          processNumber: c.processNumber,
          relevance,
          // Los portales provinciales son de su provincia; los nacionales los ubica la IA.
          province: j?.province ?? verdict?.province ?? null,
          statusChangedAt: now,
          ...common,
          ...fromVerdict,
        },
      });
      if (relevance !== "NO" && c.status === "OPEN") newlyOpen.push(`${c.processNumber} — ${c.title.slice(0, 120)}`);
      return "created";
    } else {
      await prisma.tenderOpportunity.update({
        where: { id: prev.id },
        data: { ...common, ...fromVerdict, ...(finalStatusChanged ? { statusChangedAt: now } : {}) },
      });
      if (finalStatusChanged && !prev.dismissed && prev.relevance !== "NO" && (c.status === "AWARDED" || c.status === "CANCELLED")) {
        newlyResolved.push(`${c.processNumber} — ${c.title.slice(0, 120)}`);
      }
      return "updated";
    }
  }

  // Lo que estaba abierto y ya pasó su fecha de apertura, aunque esta vez no
  // haya aparecido (las listas de próxima apertura lo sacan apenas abre).
  await prisma.tenderOpportunity.updateMany({
    where: { status: "OPEN", openingAt: { lt: now } },
    data: { status: "EVALUATION", statusChangedAt: now },
  });

  await prisma.tenderRun.update({
    where: { id: runId },
    data: {
      status: "DONE",
      finishedAt: new Date(),
      candidates: candidates.length,
      created,
      updated,
      sources: sources as unknown as Prisma.InputJsonValue,
      error: saveFailures.length
        ? `No se ${saveFailures.length === 1 ? "pudo guardar 1 proceso" : `pudieron guardar ${saveFailures.length} procesos`}: ${saveFailures.slice(0, 5).join("; ")}`
        : null,
    },
  });

  // Una búsqueda que pidió Tomás la contesta él en la conversación; el aviso general es para las de siempre.
  const announced = await announceRunToAgent(runId, { newlyOpen, newlyResolved });
  if (announced !== "answered") {
    await notifyResults(newlyOpen, newlyResolved, sources, notifyByEmail, announced?.readers ?? []);
  }
}

/** `alreadyRead`: quienes ya lo leyeron en el canal de Tomás y no necesitan además la campanita. */
async function notifyResults(open: string[], resolved: string[], sources: SourceResult[], byEmail: boolean, alreadyRead: string[]) {
  if (esDemo() || (!open.length && !resolved.length)) return;
  const parts = [
    open.length ? `${open.length} ${open.length === 1 ? "licitación abierta nueva" : "licitaciones abiertas nuevas"}` : null,
    resolved.length ? `${resolved.length} ${resolved.length === 1 ? "se resolvió" : "se resolvieron"}` : null,
  ].filter(Boolean);
  const failed = sources.filter((s) => !s.ok).map((s) => s.name);
  const payload = {
    type: "TENDERS_FOUND",
    title: "Licitaciones de láminas",
    message: `${parts.join(" y ")}.${failed.length ? ` No se pudo leer: ${failed.join(", ")}.` : ""}`,
    link: "/licitaciones",
    detail: [...open.map((o) => `Abierta: ${o}`), ...resolved.map((r) => `Resuelta: ${r}`)].slice(0, 20),
  };

  if (byEmail && !alreadyRead.length) {
    await notifySuperadmins(payload);
    return;
  }
  if (byEmail) {
    await notifyUsersExcept(payload, alreadyRead);
    return;
  }
  try {
    const users = await prisma.user.findMany({
      where: { role: "SUPERADMIN", deletedAt: null, id: { notIn: alreadyRead } },
      select: { id: true },
    });
    if (users.length) {
      await createNotifications(
        users.map((u) => ({ userId: u.id, type: payload.type, title: payload.title, message: payload.message, link: payload.link })),
      );
    }
  } catch (err) {
    log.error({ err }, "No se pudo avisar de las licitaciones nuevas");
  }
}
