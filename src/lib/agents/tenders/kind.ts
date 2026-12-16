import type Anthropic from "@anthropic-ai/sdk";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { NO_SPEND } from "@/lib/agents/models";
import { logAgentAudit } from "@/lib/agents/notify";
import { formatLocalDateTime } from "@/lib/agents/schedule";
import { NOT_HANDLED, type AgentKindImpl, type AgentNotice, type ToolContext } from "@/lib/agents/kinds/types";
import {
  defaultTenderScoutConfig,
  readTenderScoutConfig,
  tenderScoutConfigSchema,
} from "@/lib/agents/tenders/config";
import { getTenderConfig, MAX_INTERVAL_DAYS, MIN_INTERVAL_DAYS } from "@/lib/tenders/config";
import { JURISDICTIONS, PRIVATE_PORTALS, READER_SCOPE, jurisdictionByCode } from "@/lib/tenders/jurisdictions";
import { SEARCH_TERMS, cleanExtraTerms } from "@/lib/tenders/keywords";
import { CLOSED_STATUSES, STATUS_LABEL, type TenderStatus } from "@/lib/tenders/status";
import { CATEGORY_LABEL, type TenderCategory } from "@/lib/tenders/categories";
import { startTenderRun } from "@/lib/tenders/runner";

/**
 * Tomás, el agente de licitaciones (TENDER_SCOUT).
 *
 * Trabaja sobre la vigía de /licitaciones: ve su estado, consulta lo
 * encontrado y, cuando se lo piden, lanza una búsqueda general o específica
 * (solo lee portales públicos: no manda nada a nadie). Cambiar la configuración
 * de la vigía, descartar o anotar una licitación lo propone con una tarjeta y
 * lo aplica un SUPERADMIN con un clic (decisión del 2026-12-05).
 *
 * Todo esto lo ve solo un SUPERADMIN: con nadie más chatea, y en un canal que
 * lee alguien de rol más bajo sus herramientas no responden.
 */

const TOOLS: Anthropic.Tool[] = [
  {
    name: "ver_estado",
    description:
      "Estado de la búsqueda automática de licitaciones: si está activa o en pausa, cada cuántos días corre, la próxima y la última, qué fuentes están elegidas, las palabras extra, y las últimas búsquedas con su resultado por fuente (incluida una en curso).",
    input_schema: { type: "object", properties: { busquedas: { type: "integer", description: "Cuántas búsquedas recientes (1-10). Por defecto 5." } } },
  },
  {
    name: "ver_fuentes",
    description:
      "Todas las fuentes (Nación, Boletín Oficial, cada provincia y portales extra): cuáles tienen lector, qué traen (abiertas y resueltas o solo abiertas), cuáles están elegidas y por qué las otras se revisan a mano. También los portales de llamados privados conocidos.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "consultar_licitaciones",
    description:
      "Busca entre las licitaciones guardadas. Devuelve número, título, organismo, provincia, estado, apertura, adjudicación, nota interna y link.",
    input_schema: {
      type: "object",
      properties: {
        estado: { type: "string", enum: ["abiertas", "cerradas", "todas"], description: "Por defecto abiertas." },
        texto: { type: "string", description: "Palabra en el título, organismo o número (opcional)." },
        provincia: { type: "string", description: "Nombre de la provincia (opcional)." },
        incluir_descartadas: { type: "boolean", description: "Incluir las descartadas y las que la IA marcó como no relevantes." },
        cantidad: { type: "integer", description: "1-30. Por defecto 15." },
      },
    },
  },
  {
    name: "ver_licitacion",
    description: "Todo lo guardado de una licitación por su id (el que devuelve consultar_licitaciones).",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "buscar_ahora",
    description:
      "Lanza una búsqueda YA, sin botón. Sin parámetros es la búsqueda general (las fuentes elegidas y las palabras de siempre). Con fuentes y/o palabras es una búsqueda específica: solo esas fuentes, solo esas palabras. Tarda unos minutos; cuando termina, avisás el resultado en esta misma conversación. No mueve la fecha de la búsqueda automática.",
    input_schema: {
      type: "object",
      properties: {
        fuentes: {
          type: "array",
          items: { type: "string" },
          description: "Códigos (NACION, BORA, TUC…) o nombres (\"Tucumán\", \"Boletín Oficial\"). Solo fuentes con lector.",
        },
        palabras: { type: "array", items: { type: "string" }, description: "Palabras a buscar en lugar de las de siempre (por ejemplo [\"blindaje\", \"PPF\"])." },
      },
    },
  },
  {
    name: "proponer_configuracion",
    description:
      "Propone un cambio en la búsqueda automática (pausar o reanudar, cada cuántos días, sumar o sacar fuentes, palabras extra, avisos por mail) y muestra un botón Aplicar. No cambia nada por sí mismo.",
    input_schema: {
      type: "object",
      properties: {
        activa: { type: "boolean" },
        cada_dias: { type: "integer", description: `${MIN_INTERVAL_DAYS}-${MAX_INTERVAL_DAYS}` },
        sumar_fuentes: { type: "array", items: { type: "string" } },
        sacar_fuentes: { type: "array", items: { type: "string" } },
        palabras_extra: { type: "array", items: { type: "string" }, description: "Reemplaza la lista de palabras extra entera." },
        aviso_por_mail: { type: "boolean" },
        explicacion: { type: "string", description: "Qué cambia y por qué, en una frase." },
      },
      required: ["explicacion"],
    },
  },
  {
    name: "proponer_marca",
    description: "Propone descartar o recuperar una licitación, o dejarle una nota interna, y muestra un botón Aplicar. No cambia nada por sí mismo.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        descartar: { type: "boolean", description: "true descarta, false recupera." },
        nota: { type: "string", description: "Nota interna (reemplaza la actual)." },
        explicacion: { type: "string" },
      },
      required: ["id", "explicacion"],
    },
  },
];

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** "Tucumán", "tuc", "boletin oficial", "nación" → código. */
function resolveSource(raw: string): string | null {
  const q = norm(raw);
  if (!q) return null;
  const byCode = JURISDICTIONS.find((j) => norm(j.code) === q);
  if (byCode) return byCode.code;
  if (/^(nacion|nacional|comprar|organismos nacionales)/.test(q)) return "NACION";
  if (/boletin/.test(q)) return "BORA";
  if (/osep/.test(q)) return "MZA-OSEP";
  const exact = JURISDICTIONS.find((j) => norm(j.name) === q || norm(j.province ?? "") === q);
  if (exact) return exact.code;
  return JURISDICTIONS.find((j) => norm(j.name).includes(q))?.code ?? null;
}

function resolveSources(list: unknown): { codes: string[]; unknown: string[]; withoutReader: string[] } {
  const codes: string[] = [];
  const unknown: string[] = [];
  const withoutReader: string[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const code = typeof raw === "string" ? resolveSource(raw) : null;
    if (!code) unknown.push(String(raw));
    else if (!jurisdictionByCode(code)?.reader) withoutReader.push(jurisdictionByCode(code)!.name);
    else if (!codes.includes(code)) codes.push(code);
  }
  return { codes, unknown, withoutReader };
}

const when = (d: Date | null | undefined) => (d ? `${formatLocalDateTime(d)} (hora de Buenos Aires)` : null);

function tenderOut(t: Prisma.TenderOpportunityGetPayload<object>, full = false) {
  const awards = (t.awards as { supplier: string; cuit: string | null; amount: number | null; currency: string | null }[] | null) ?? [];
  return {
    id: t.id,
    fuente: jurisdictionByCode(t.jurisdiction)?.name ?? t.jurisdiction,
    numero: t.processNumber,
    titulo: full ? t.title : t.title.slice(0, 220),
    tipo: t.processType,
    organismo: [t.buyer, t.buyerGroup].filter(Boolean).join(" · ") || null,
    provincia: t.province,
    estado: STATUS_LABEL[t.status as TenderStatus] ?? t.status,
    estado_en_portal: t.statusRaw,
    apertura: when(t.openingAt),
    relevancia: t.relevance === "HIGH" ? "láminas seguro" : t.relevance === "MAYBE" ? "puede incluir láminas" : "descartada por la IA",
    rubro: t.category ? CATEGORY_LABEL[t.category as TenderCategory] ?? t.category : null,
    nota_ia: t.aiNote,
    adjudicacion: awards.length ? awards.map((a) => ({ proveedor: a.supplier, cuit: a.cuit, monto: a.amount, moneda: a.currency })) : null,
    competencia: t.participantsCount != null || t.offersCount != null ? { miraron_pliego: t.participantsCount, ofertaron: t.offersCount } : null,
    nota_interna: t.notes,
    descartada: t.dismissed,
    link: t.url,
    ...(full ? { expediente: t.expediente, lugar: t.place, encontrada: when(t.firstSeenAt), vista_por_ultima_vez: when(t.lastSeenAt) } : {}),
  };
}

async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  switch (name) {
    case "ver_estado": {
      const n = Math.min(10, Math.max(1, Number(input.busquedas) || 5));
      const [config, runs, counts] = await Promise.all([
        getTenderConfig(),
        prisma.tenderRun.findMany({ orderBy: { startedAt: "desc" }, take: n }),
        prisma.tenderOpportunity.groupBy({ by: ["status"], where: { dismissed: false, relevance: { not: "NO" } }, _count: true }),
      ]);
      return {
        busqueda_automatica: config.enabled ? "activa" : "en pausa",
        cada_dias: config.intervalDays,
        proxima: config.enabled ? when(config.nextRunAt) : null,
        ultima: when(config.lastRunAt),
        fuentes_elegidas: config.jurisdictions.map((c) => jurisdictionByCode(c)?.name ?? c),
        palabras_de_siempre: SEARCH_TERMS,
        palabras_extra: config.extraTerms,
        aviso_por_mail: config.notifyByEmail,
        guardadas: Object.fromEntries(counts.map((c) => [STATUS_LABEL[c.status as TenderStatus] ?? c.status, c._count])),
        busquedas: runs.map((r) => ({
          id: r.id,
          inicio: when(r.startedAt),
          fin: when(r.finishedAt),
          tipo: r.trigger === "SCHEDULED" ? "automática" : "manual",
          especifica: Array.isArray(r.terms) || undefined,
          palabras: Array.isArray(r.terms) ? r.terms : undefined,
          estado: r.status === "RUNNING" ? "en curso" : r.status === "DONE" ? "terminada" : "falló",
          procesos_leidos: r.scanned,
          pasaron_el_filtro: r.candidates,
          nuevas: r.created,
          actualizadas: r.updated,
          fuentes: ((r.sources as { name: string; ok: boolean; scanned: number; error?: string }[] | null) ?? []).map((s) => ({
            fuente: s.name,
            ok: s.ok,
            leidos: s.scanned,
            ...(s.error ? { error: s.error.slice(0, 200) } : {}),
          })),
          error: r.error,
        })),
      };
    }

    case "ver_fuentes": {
      const config = await getTenderConfig();
      return {
        fuentes: JURISDICTIONS.map((j) => ({
          codigo: j.code,
          nombre: j.name,
          elegida: config.jurisdictions.includes(j.code),
          lector: j.reader ? (READER_SCOPE[j.reader.kind] === "all" ? "abiertas y resueltas" : "solo abiertas") : "sin lector (se revisa a mano)",
          portal: j.portalUrl,
          nota: j.note ?? null,
        })),
        portales_privados: PRIVATE_PORTALS.map((p) => ({ ...p, lector: "ninguno: piden cuenta" })),
      };
    }

    case "consultar_licitaciones": {
      const estado = typeof input.estado === "string" ? input.estado : "abiertas";
      const texto = typeof input.texto === "string" ? input.texto.trim() : "";
      const todas = input.incluir_descartadas === true;
      const where: Prisma.TenderOpportunityWhereInput = {
        ...(estado === "abiertas" ? { status: "OPEN" } : estado === "cerradas" ? { status: { in: CLOSED_STATUSES } } : {}),
        ...(todas ? {} : { dismissed: false, relevance: { not: "NO" } }),
        ...(typeof input.provincia === "string" && input.provincia.trim() ? { province: { contains: input.provincia.trim() } } : {}),
        ...(texto
          ? { OR: [{ title: { contains: texto } }, { buyer: { contains: texto } }, { processNumber: { contains: texto } }, { notes: { contains: texto } }] }
          : {}),
      };
      const [items, total] = await Promise.all([
        prisma.tenderOpportunity.findMany({
          where,
          orderBy: estado === "abiertas" ? [{ openingAt: "asc" }] : [{ statusChangedAt: "desc" }],
          take: Math.min(30, Math.max(1, Number(input.cantidad) || 15)),
        }),
        prisma.tenderOpportunity.count({ where }),
      ]);
      return { total, mostradas: items.length, licitaciones: items.map((t) => tenderOut(t)) };
    }

    case "ver_licitacion": {
      const t = await prisma.tenderOpportunity.findUnique({ where: { id: String(input.id ?? "") } });
      return t ? tenderOut(t, true) : { error: "No existe una licitación con ese id." };
    }

    case "buscar_ahora": {
      const src = resolveSources(input.fuentes);
      if (Array.isArray(input.fuentes) && input.fuentes.length && !src.codes.length) {
        return {
          error: `No encontré fuentes con lector entre ${JSON.stringify(input.fuentes)}.${src.withoutReader.length ? ` Sin lector: ${src.withoutReader.join(", ")}.` : ""}`,
        };
      }
      const palabras = Array.isArray(input.palabras) ? cleanExtraTerms(input.palabras) : [];
      const res = await startTenderRun({
        trigger: "MANUAL",
        userId: ctx.actor.userId,
        jurisdictions: src.codes.length ? src.codes : undefined,
        terms: palabras.length ? palabras : undefined,
        agentId: ctx.agentId,
        replyChannelId: ctx.channelId,
      });
      if (!res.started) return { error: res.reason };
      await logAgentAudit({
        userId: ctx.actor.userId,
        action: "TENDER_RUN_STARTED",
        entityType: "TenderRun",
        entityId: res.runId,
        description: `Le pidió a Tomás una búsqueda de licitaciones${src.codes.length ? ` en ${src.codes.join(", ")}` : ""}${palabras.length ? ` con «${palabras.join("», «")}»` : ""}`,
        link: "/licitaciones",
      });
      return {
        ok: true,
        busqueda: res.runId,
        fuentes: src.codes.length ? src.codes.map((c) => jurisdictionByCode(c)!.name) : "las elegidas en la configuración",
        palabras: palabras.length ? palabras : "las de siempre y las extra",
        ...(src.unknown.length ? { no_reconocidas: src.unknown } : {}),
        ...(src.withoutReader.length ? { sin_lector: src.withoutReader } : {}),
        nota: "Arrancó. Tarda unos minutos; cuando termine aviso el resultado acá.",
      };
    }

    case "proponer_configuracion": {
      const patch: Record<string, unknown> = {};
      if (typeof input.activa === "boolean") patch.enabled = input.activa;
      if (input.cada_dias !== undefined) {
        const d = Number(input.cada_dias);
        if (!Number.isInteger(d) || d < MIN_INTERVAL_DAYS || d > MAX_INTERVAL_DAYS) {
          return { error: `Cada cuántos días tiene que ser entre ${MIN_INTERVAL_DAYS} y ${MAX_INTERVAL_DAYS}.` };
        }
        patch.intervalDays = d;
      }
      const add = resolveSources(input.sumar_fuentes);
      const remove = resolveSources(input.sacar_fuentes);
      if (add.codes.length) patch.addJurisdictions = add.codes;
      if (remove.codes.length) patch.removeJurisdictions = remove.codes;
      if (Array.isArray(input.palabras_extra)) patch.extraTerms = cleanExtraTerms(input.palabras_extra);
      if (typeof input.aviso_por_mail === "boolean") patch.notifyByEmail = input.aviso_por_mail;
      if (!Object.keys(patch).length) {
        return { error: `No entendí qué cambiar.${add.unknown.length || remove.unknown.length ? ` Fuentes no reconocidas: ${[...add.unknown, ...remove.unknown].join(", ")}.` : ""}` };
      }
      ctx.cards.push({ type: "tender_config", description: String(input.explicacion ?? "Cambio en la búsqueda automática").slice(0, 300), patch });
      return {
        ok: true,
        nota: "Se muestra el botón Aplicar; lo aplica un SUPERADMIN.",
        ...(add.withoutReader.length ? { sin_lector_no_se_suman: add.withoutReader } : {}),
        ...(add.unknown.length || remove.unknown.length ? { no_reconocidas: [...add.unknown, ...remove.unknown] } : {}),
      };
    }

    case "proponer_marca": {
      const t = await prisma.tenderOpportunity.findUnique({ where: { id: String(input.id ?? "") }, select: { id: true, processNumber: true, title: true } });
      if (!t) return { error: "No existe una licitación con ese id." };
      const patch: { dismissed?: boolean; notes?: string } = {};
      if (typeof input.descartar === "boolean") patch.dismissed = input.descartar;
      if (typeof input.nota === "string") patch.notes = input.nota.slice(0, 2000);
      if (!Object.keys(patch).length) return { error: "No entendí qué marcar." };
      ctx.cards.push({
        type: "tender_mark",
        tenderId: t.id,
        label: `${t.processNumber} — ${t.title.slice(0, 120)}`,
        description: String(input.explicacion ?? "").slice(0, 300),
        patch,
      });
      return { ok: true, nota: "Se muestra el botón Aplicar; lo aplica un SUPERADMIN." };
    }

    default:
      return NOT_HANDLED;
  }
}

const OWN_TOOLS = new Set(TOOLS.map((t) => t.name));

/** La ronda: un parte con lo que cierra pronto, lo nuevo y cómo viene la vigía. Sin IA. */
async function run({ agent, now }: { agent: { id: string; config: unknown }; now: Date }) {
  const cfg = readTenderScoutConfig(agent.config);
  const lastRound = await prisma.agentRun.findFirst({
    where: { agentId: agent.id, status: { in: ["SUCCESS", "PARTIAL"] } },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true },
  });
  const since = lastRound?.startedAt ?? new Date(now.getTime() - 7 * 86_400_000);
  const relevance: Prisma.TenderOpportunityWhereInput = cfg.includeMaybe ? { relevance: { not: "NO" } } : { relevance: "HIGH" };
  const [config, closing, fresh, resolved, lastRun] = await Promise.all([
    getTenderConfig(),
    prisma.tenderOpportunity.findMany({
      where: { ...relevance, dismissed: false, status: "OPEN", openingAt: { gte: now, lte: new Date(now.getTime() + cfg.closingSoonDays * 86_400_000) } },
      orderBy: { openingAt: "asc" },
      take: 20,
    }),
    prisma.tenderOpportunity.findMany({ where: { ...relevance, dismissed: false, firstSeenAt: { gt: since } }, orderBy: { firstSeenAt: "desc" }, take: 20 }),
    prisma.tenderOpportunity.findMany({
      where: { ...relevance, dismissed: false, status: { in: ["AWARDED", "CANCELLED"] }, statusChangedAt: { gt: since } },
      take: 20,
    }),
    prisma.tenderRun.findFirst({ orderBy: { startedAt: "desc" } }),
  ]);
  const failed = ((lastRun?.sources as { name: string; ok: boolean }[] | null) ?? []).filter((s) => !s.ok).map((s) => s.name);
  const line = (t: (typeof closing)[number]) => `${t.processNumber} — ${t.title.slice(0, 110)}${t.openingAt ? ` (abre ${formatLocalDateTime(t.openingAt)})` : ""}`;

  const notify: AgentNotice[] = [];
  if (closing.length) {
    notify.push({ type: "TENDERS_CLOSING", title: "Licitaciones que cierran pronto", message: `${closing.length} abiertas cierran en los próximos ${cfg.closingSoonDays} días.`, link: "/licitaciones", detail: closing.map(line) });
  }
  if (fresh.length || resolved.length) {
    notify.push({
      type: "TENDERS_FOUND",
      title: "Novedades desde mi último parte",
      message: `${fresh.length} nuevas y ${resolved.length} resueltas.`,
      link: "/licitaciones",
      detail: [...fresh.map((t) => `Nueva: ${line(t)}`), ...resolved.map((t) => `Resuelta: ${t.processNumber} — ${t.title.slice(0, 110)}`)],
    });
  }
  if (!config.enabled || failed.length || lastRun?.status === "FAILED") {
    notify.push({
      type: "TENDERS_WATCH",
      title: "La búsqueda automática necesita atención",
      message: [
        !config.enabled ? "Está en pausa." : null,
        lastRun?.status === "FAILED" ? `La última búsqueda falló: ${lastRun.error ?? "sin detalle"}.` : null,
        failed.length ? `En la última no se pudo leer: ${failed.join(", ")}.` : null,
      ].filter(Boolean).join(" "),
      link: "/licitaciones",
    });
  }

  const summary = [
    `${closing.length} cierran en ${cfg.closingSoonDays} días`,
    `${fresh.length} nuevas`,
    `${resolved.length} resueltas`,
    config.enabled ? `próxima búsqueda ${config.nextRunAt ? formatLocalDateTime(config.nextRunAt) : "sin fecha"}` : "búsqueda en pausa",
  ].join(" · ");

  return {
    status: "SUCCESS" as const,
    stats: { cierranPronto: closing.length, nuevas: fresh.length, resueltas: resolved.length, fuentesConError: failed.length },
    summary,
    spend: NO_SPEND,
    pendingCount: 0,
    notify,
  };
}

export const tenderScoutKind: AgentKindImpl = {
  configSchema: tenderScoutConfigSchema,
  defaultConfig: defaultTenderScoutConfig,
  readConfig: readTenderScoutConfig,
  hasApprovals: false,
  role:
    "el encargado de licitaciones de Kristall Film: seguís la búsqueda automática de licitaciones y compras públicas de láminas (polarizado, seguridad, control solar, esmerilado, vinilo) en los portales del Estado argentino, contás qué hay abierto y cómo se resolvió lo cerrado, y buscás cuando te lo piden.",
  rules: [
    "Lo único que hacés sin botón es lanzar búsquedas (general o específica): solo leen portales públicos. Si te piden buscar, buscá enseguida y avisá que el resultado llega en unos minutos en esta misma conversación.",
    "Pausar, reanudar, cambiar cada cuántos días, sumar o sacar fuentes, cambiar las palabras extra, descartar o anotar una licitación: lo proponés con una tarjeta y lo aplica un SUPERADMIN con Aplicar.",
    "Una búsqueda específica es para una fuente o una palabra puntual (\"buscá blindaje en Tucumán\"). Si piden \"buscá todo\" o \"corré la búsqueda\", es la general: sin fuentes ni palabras.",
    "Si preguntan por una provincia sin lector (Santa Fe, Córdoba, Provincia de Buenos Aires, CABA y otras), explicá por qué se revisa a mano y pasá el link del portal. Para llamados de privados no hay portal abierto: los que hay piden cuenta.",
    "Cuando hables de una licitación, decí organismo, estado y fecha de apertura; si se adjudicó, a quién y por cuánto. Pasá el link del portal si lo hay.",
    "No inventes licitaciones ni montos: todo sale de las herramientas.",
  ],
  tools: TOOLS,
  runTool,
  audienceVeto(toolName, audienceRole) {
    if (audienceRole === "SUPERADMIN") return null;
    if (OWN_TOOLS.has(toolName) || toolName === "ver_ejecuciones") {
      return `Las licitaciones solo las ven los SUPERADMIN y esta conversación la lee alguien con rol ${audienceRole}. Preguntame en mi chat de Agentes o en un canal privado de SUPERADMIN.`;
    }
    return null;
  },
  noticeMinRole: "SUPERADMIN",
  async run({ agent, now }) {
    return run({ agent, now });
  },
};
