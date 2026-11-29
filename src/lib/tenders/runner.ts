import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { esDemo } from "@/lib/demo-context";
import { createLogger } from "@/lib/logger";
import { notifySuperadmins } from "@/lib/agents/notify";
import { PortalSession } from "@/lib/tenders/http";
import { fetchDetailFresh, listUpcoming, searchByName, type RawProcess } from "@/lib/tenders/readers/comprar";
import { jurisdictionByCode } from "@/lib/tenders/jurisdictions";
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
/**
 * Hasta dónde para atrás se guardan los procesos resueltos. El buscador de
 * COMPR.AR trae procesos de 2016 en adelante: para saber quién compra láminas
 * y a qué precio alcanza con el último año y medio.
 */
const HISTORY_MS = 548 * 24 * 60 * 60 * 1000;

type Candidate = RawProcess & { jurisdiction: string; session: PortalSession; status: TenderStatus };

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
export async function startTenderRun(opts: { trigger: "SCHEDULED" | "MANUAL"; userId?: string }): Promise<StartResult> {
  if (runningHere) return { started: false, reason: "Ya hay una búsqueda en curso." };
  const active = await activeRun();
  if (active) return { started: false, reason: "Ya hay una búsqueda en curso.", runId: active.id };

  const config = await getTenderConfig();
  const codes = config.jurisdictions.filter((c) => jurisdictionByCode(c)?.reader);
  if (!codes.length) return { started: false, reason: "No hay ninguna jurisdicción con lector elegida en la configuración." };

  runningHere = true;
  const run = await prisma.tenderRun.create({
    data: { trigger: opts.trigger, status: "RUNNING", jurisdictions: codes, startedById: opts.userId ?? null },
  });

  if (opts.trigger === "SCHEDULED") {
    // Se reprograma al arrancar y no al terminar: si la corrida se cae a la
    // mitad, el cron no la repite cada hora hasta que alguien se dé cuenta.
    await prisma.tenderWatchConfig.update({
      where: { id: config.id },
      data: { lastRunAt: run.startedAt, nextRunAt: nextRunAfter(run.startedAt, config.intervalDays) },
    });
  } else {
    await prisma.tenderWatchConfig.update({ where: { id: config.id }, data: { lastRunAt: run.startedAt } });
  }

  void executeRun(run.id, codes, config.extraTerms, config.notifyByEmail)
    .catch(async (err) => {
      log.error({ err, runId: run.id }, "La búsqueda de licitaciones falló");
      await prisma.tenderRun
        .update({
          where: { id: run.id },
          data: { status: "FAILED", finishedAt: new Date(), error: err instanceof Error ? err.message : String(err) },
        })
        .catch(() => {});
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

async function readSource(code: string, extraTerms: string[]): Promise<{ result: SourceResult; candidates: Candidate[] }> {
  const j = jurisdictionByCode(code)!;
  const session = new PortalSession();
  const byNumber = new Map<string, RawProcess>();
  let scanned = 0;

  try {
    if (j.reader!.kind === "comprar-busqueda") {
      const terms = [...SEARCH_TERMS, ...extraTerms];
      const failures: string[] = [];
      for (const term of terms) {
        try {
          const rows = await searchByName(session, j.reader!.url, term, NOISY_TERMS.has(term) ? 2 : 5);
          scanned += rows.length;
          // La primera aparición gana: su página es la que sirve para abrir el detalle.
          for (const r of rows) if (!byNumber.has(r.processNumber)) byNumber.set(r.processNumber, r);
        } catch (err) {
          failures.push(`«${term}»: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (failures.length === terms.length) throw new Error(failures[0]);
    } else {
      const rows = await listUpcoming(session, j.reader!.url);
      scanned = rows.length;
      for (const r of rows) if (!byNumber.has(r.processNumber)) byNumber.set(r.processNumber, r);
    }
  } catch (err) {
    return {
      result: { code, name: j.name, ok: false, scanned, error: err instanceof Error ? err.message : String(err) },
      candidates: [],
    };
  }

  const now = new Date();
  const oldest = now.getTime() - HISTORY_MS;
  const candidates = [...byNumber.values()]
    .filter((r) => !r.openingAt || r.openingAt.getTime() >= oldest)
    .filter((r) => looksRelevant(r.title, extraTerms))
    .map((r) => ({ ...r, jurisdiction: code, session, status: classifyStatus(r.statusRaw, r.openingAt, now) }));
  return { result: { code, name: j.name, ok: true, scanned }, candidates };
}

const keyOf = (jurisdiction: string, processNumber: string) => `${jurisdiction}|${processNumber}`;
const needsReclassify = (note: string | null) => !note || note.startsWith("Sin clasificar");

async function executeRun(runId: string, codes: string[], extraRaw: unknown, notifyByEmail: boolean): Promise<void> {
  const extraTerms = cleanExtraTerms(extraRaw);
  const sources: SourceResult[] = [];
  const candidates: Candidate[] = [];

  // Una fuente por vez: son pocas y así ningún portal recibe dos sesiones juntas.
  for (const code of codes) {
    const { result, candidates: found } = await readSource(code, extraTerms);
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

  for (const c of candidates) {
    const key = keyOf(c.jurisdiction, c.processNumber);
    const prev = existingByKey.get(key);
    const verdict = verdicts.get(key);
    const relevance = verdict?.relevance ?? prev?.relevance ?? "MAYBE";
    const statusChanged = !prev || prev.status !== c.status;

    // El detalle se abre cuando aporta algo: la primera vez que se ve algo que
    // vale la pena, y cuando cambia de estado (para leer la adjudicación).
    let detail = null;
    // Solo los portales con buscador permiten reabrir un proceso por número;
    // en las listas de próxima apertura el link es el del portal.
    const reader = jurisdictionByCode(c.jurisdiction)?.reader;
    const wantsDetail =
      relevance !== "NO" &&
      reader?.kind === "comprar-busqueda" &&
      details < MAX_DETAILS_PER_RUN &&
      (!prev?.detailFetchedAt || (statusChanged && c.status !== "OPEN"));
    if (wantsDetail) {
      details++;
      detail = await fetchDetailFresh(c.session, reader.url, c).catch((err) => {
        log.warn({ err, processNumber: c.processNumber }, "No se pudo abrir el detalle");
        return null;
      });
    }

    const common = {
      expediente: c.expediente,
      title: c.title,
      processType: c.processType,
      buyer: c.buyer?.slice(0, 255) ?? null,
      buyerGroup: c.buyerGroup?.slice(0, 255) ?? null,
      openingAt: c.openingAt,
      statusRaw: c.statusRaw?.slice(0, 80) ?? null,
      status: c.status,
      lastSeenAt: now,
      ...(detail
        ? {
            url: detail.url,
            place: detail.place?.slice(0, 255) ?? null,
            participantsCount: detail.participants,
            offersCount: detail.offers,
            awards: detail.awards.length ? (detail.awards as unknown as Prisma.InputJsonValue) : undefined,
            detailFetchedAt: now,
          }
        : {}),
    };
    const fromVerdict = verdict
      ? {
          relevance: verdict.relevance,
          category: verdict.category,
          aiNote: verdict.note,
          ...(verdict.province ? { province: verdict.province } : {}),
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
          province: verdict?.province ?? (c.jurisdiction !== "NACION" ? j?.name ?? null : null),
          statusChangedAt: now,
          ...common,
          ...fromVerdict,
        },
      });
      created++;
      if (relevance !== "NO" && c.status === "OPEN") newlyOpen.push(`${c.processNumber} — ${c.title.slice(0, 120)}`);
    } else {
      await prisma.tenderOpportunity.update({
        where: { id: prev.id },
        data: { ...common, ...fromVerdict, ...(statusChanged ? { statusChangedAt: now } : {}) },
      });
      updated++;
      if (statusChanged && !prev.dismissed && prev.relevance !== "NO" && (c.status === "AWARDED" || c.status === "CANCELLED")) {
        newlyResolved.push(`${c.processNumber} — ${c.title.slice(0, 120)}`);
      }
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
    },
  });

  await notifyResults(newlyOpen, newlyResolved, sources, notifyByEmail);
}

async function notifyResults(open: string[], resolved: string[], sources: SourceResult[], byEmail: boolean) {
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

  if (byEmail) {
    await notifySuperadmins(payload);
    return;
  }
  try {
    const users = await prisma.user.findMany({ where: { role: "SUPERADMIN", deletedAt: null }, select: { id: true } });
    if (users.length) {
      await prisma.notification.createMany({
        data: users.map((u) => ({ userId: u.id, type: payload.type, title: payload.title, message: payload.message, link: payload.link })),
      });
    }
  } catch (err) {
    log.error({ err }, "No se pudo avisar de las licitaciones nuevas");
  }
}
