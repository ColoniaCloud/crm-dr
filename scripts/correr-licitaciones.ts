/**
 * Corre una búsqueda de licitaciones de punta a punta contra la base del .env
 * (lee portales, clasifica con IA si hay ANTHROPIC_API_KEY, guarda). Sirve para
 * probar sin levantar el CRM. No avisa a nadie fuera de producción por mail.
 *
 *   npx tsx --env-file=.env scripts/correr-licitaciones.ts
 */
import { prisma } from "../src/lib/prisma";
import { startTenderRun } from "../src/lib/tenders/runner";

async function main() {
  const res = await startTenderRun({ trigger: "MANUAL" });
  if (!res.started) {
    console.log("No arrancó:", res.reason);
    return;
  }
  console.log("Corrida", res.runId);
  for (;;) {
    await new Promise((r) => setTimeout(r, 5_000));
    const run = await prisma.tenderRun.findUnique({ where: { id: res.runId } });
    if (!run) break;
    console.log(`  ${run.status} · leídos ${run.scanned}`);
    if (run.status !== "RUNNING") {
      console.log(JSON.stringify({ ...run, sources: run.sources }, null, 2));
      break;
    }
  }
  const items = await prisma.tenderOpportunity.findMany({ orderBy: { openingAt: "desc" } });
  for (const t of items) {
    console.log(`${t.relevance.padEnd(5)} ${t.status.padEnd(10)} ${t.openingAt?.toISOString().slice(0, 10) ?? "----------"} ${t.jurisdiction} ${t.processNumber} | ${t.title.slice(0, 70)} | ${t.province ?? "-"} | ${t.aiNote?.slice(0, 80) ?? ""}`);
    if (t.awards) console.log("        adjudicado:", JSON.stringify(t.awards));
  }
  await prisma.$disconnect();
}

main();
