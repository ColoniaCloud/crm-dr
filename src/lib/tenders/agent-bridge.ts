import { prisma } from "@/lib/prisma";
import { createNotifications } from "@/lib/push";
import { createLogger } from "@/lib/logger";
import { esDemo } from "@/lib/demo-context";
import { jurisdictionByCode } from "@/lib/tenders/jurisdictions";
import { STATUS_LABEL, type TenderStatus } from "@/lib/tenders/status";

const log = createLogger("lib/tenders/agent-bridge");

/**
 * El puente entre la vigía de licitaciones y Tomás, su agente.
 *
 * - Una búsqueda que le pidieron a Tomás la contesta él donde se la pidieron (la
 *   conversación del canal o su chat de Agentes), con lo que encontró.
 * - Una búsqueda automática o del botón "Buscar ahora" se publica en el canal de
 *   avisos de Tomás, si tiene uno; los que lo leen ahí no reciben además la
 *   campanita.
 *
 * Devuelve "answered" si la búsqueda la contestó Tomás (no hace falta otro
 * aviso), `{ readers }` si la publicó en su canal, o null si no hizo nada.
 */

type News = { newlyOpen: string[]; newlyResolved: string[] };
type Source = { name: string; ok: boolean; scanned: number; error?: string };

const ARS = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 });
const fmtDate = (d: Date | null) =>
  d ? d.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short" }) : "sin fecha";

async function runSummary(runId: string, news?: News): Promise<{ content: string; hasNews: boolean } | null> {
  const run = await prisma.tenderRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  const sources = (run.sources as Source[] | null) ?? [];
  const terms = Array.isArray(run.terms) ? (run.terms as string[]) : null;
  const codes = Array.isArray(run.jurisdictions) ? (run.jurisdictions as string[]) : [];
  const what = [
    terms ? `«${terms.join("», «")}»` : "las palabras de siempre",
    codes.length <= 4 ? `en ${codes.map((c) => jurisdictionByCode(c)?.name ?? c).join(", ")}` : `en ${codes.length} fuentes`,
  ].join(" ");

  if (run.status === "FAILED") {
    return { content: `No pude terminar la búsqueda de ${what}: ${run.error ?? "error desconocido"}.`, hasNews: true };
  }

  const failed = sources.filter((s) => !s.ok);
  const found = await prisma.tenderOpportunity.findMany({
    where: { lastSeenAt: { gte: run.startedAt }, jurisdiction: { in: codes }, relevance: { not: "NO" }, dismissed: false },
    orderBy: [{ status: "asc" }, { openingAt: "desc" }],
    take: 12,
  });
  const lines = found.map((t) => {
    const awards = (t.awards as { supplier: string; amount: number | null }[] | null) ?? [];
    const award = awards.length
      ? ` — adjudicada a ${awards[0].supplier}${awards[0].amount ? ` por ${ARS.format(awards[0].amount)}` : ""}`
      : "";
    const when = t.status === "OPEN" ? ` — abre ${fmtDate(t.openingAt)}` : "";
    return `• **${STATUS_LABEL[t.status as TenderStatus] ?? t.status}** · ${t.title.slice(0, 140)} (${t.buyer ?? t.province ?? "sin organismo"})${when}${award}`;
  });

  const parts = [
    `Terminé la búsqueda de ${what}: leí ${run.scanned} procesos y ${run.candidates} ${run.candidates === 1 ? "pasó" : "pasaron"} el filtro de palabras.`,
    news?.newlyOpen.length ? `**Nuevas abiertas (${news.newlyOpen.length})**\n${news.newlyOpen.slice(0, 10).map((x) => `• ${x}`).join("\n")}` : null,
    news?.newlyResolved.length ? `**Se resolvieron (${news.newlyResolved.length})**\n${news.newlyResolved.slice(0, 10).map((x) => `• ${x}`).join("\n")}` : null,
    lines.length ? `**Lo que vale la pena de esta búsqueda**\n${lines.join("\n")}` : "No apareció nada que parezca de láminas.",
    failed.length ? `No pude leer: ${failed.map((s) => `${s.name}${s.error ? ` (${s.error.slice(0, 120)})` : ""}`).join("; ")}.` : null,
    "El detalle está en Licitaciones.",
  ].filter(Boolean);
  return {
    content: parts.join("\n\n"),
    hasNews: Boolean(news?.newlyOpen.length || news?.newlyResolved.length || failed.length),
  };
}

export async function announceRunToAgent(runId: string, news?: News): Promise<"answered" | { readers: string[] } | null> {
  if (esDemo()) return null;
  try {
    // Import diferido: Canales importa a los agentes, que importan a Tomás, que importa la vigía.
    const { audienceRoleFor } = await import("@/lib/channels/agents");
    const { noticeBlock, postToNoticeChannel } = await import("@/lib/channels/agent-posts");
    const run = await prisma.tenderRun.findUnique({ where: { id: runId } });
    if (!run) return null;

    // 1. La pidió Tomás: contesta donde se la pidieron.
    if (run.agentId) {
      const agent = await prisma.agent.findUnique({ where: { id: run.agentId } });
      const summary = agent ? await runSummary(runId, news) : null;
      if (agent && summary) {
        let where: string | null = null;
        if (run.replyChannelId) {
          const c = await prisma.channel.findUnique({ where: { id: run.replyChannelId }, include: { members: { select: { userId: true } } } });
          // Si el canal cambió y ahora lo lee alguien que no ve licitaciones, no se publica ahí.
          if (c && !c.archivedAt && !(await noticeBlock(agent, c))) {
            const now = new Date();
            await prisma.$transaction([
              prisma.channelMessage.create({
                data: {
                  channelId: c.id,
                  authorAgentId: agent.id,
                  authorName: agent.name,
                  content: summary.content,
                  status: "DONE",
                  audienceRole: await audienceRoleFor(c),
                },
              }),
              prisma.channel.update({ where: { id: c.id }, data: { lastMessageAt: now } }),
            ]);
            where = `/canales?c=${c.id}`;
          }
        }
        if (!where) {
          await prisma.agentMessage.create({ data: { agentId: agent.id, role: "ASSISTANT", content: summary.content } });
          where = `/agents/${agent.id}`;
        }
        if (run.startedById) {
          await createNotifications([
            {
              userId: run.startedById,
              type: "TENDERS_FOUND",
              title: `${agent.name} terminó la búsqueda`,
              message: summary.content.split("\n")[0].slice(0, 300),
              link: where,
            },
          ]);
        }
        return "answered";
      }
    }

    // 2. Búsqueda general: al canal de avisos de Tomás, si tiene, y solo si hay algo que contar.
    const tomas = await prisma.agent.findFirst({
      where: { kind: "TENDER_SCOUT", status: "ACTIVE", noticeChannelId: { not: null } },
      orderBy: { createdAt: "asc" },
    });
    if (!tomas) return null;
    const summary = await runSummary(runId, news);
    if (!summary?.hasNews) return null;
    const readers = await postToNoticeChannel(tomas, { content: summary.content });
    return readers ? { readers } : null;
  } catch (err) {
    log.error({ err, runId }, "No se pudo avisar el resultado de la búsqueda por Tomás");
    return null;
  }
}
