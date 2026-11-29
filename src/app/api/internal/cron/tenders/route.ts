import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/cron-auth";
import { runTendersIfDue } from "@/lib/tenders/runner";
import { createLogger } from "@/lib/logger";

const log = createLogger("cron-tenders");

/**
 * Lo llama el cron del VPS cada hora. Decide solo si toca: la frecuencia
 * (cada N días, nunca sábado ni domingo) vive en la configuración de
 * /licitaciones, no en el crontab, para que se pueda cambiar desde el CRM.
 */
export async function POST(req: Request) {
  const gate = requireCronSecret(req);
  if (!gate.success) return gate.response;

  try {
    const res = await runTendersIfDue();
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    log.error({ err }, "Tender cron cycle failed");
    return NextResponse.json({ error: "La revisión de licitaciones falló" }, { status: 500 });
  }
}
