import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/cron-auth";
import { createLogger } from "@/lib/logger";
import { runVisitNotices } from "@/lib/visit-assistant/notices";

const log = createLogger("cron-visit-assistant");

/**
 * Lo llama el cron del VPS cada 5 minutos. Decide solo qué toca: la agenda de
 * las 9, el aviso de media hora antes y la pregunta de una hora después.
 */
export async function POST(req: Request) {
  const gate = requireCronSecret(req);
  if (!gate.success) return gate.response;

  try {
    const resultado = await runVisitNotices();
    if (!resultado) return NextResponse.json({ ok: true, salteado: true });
    return NextResponse.json({ ok: true, ...resultado });
  } catch (err) {
    log.error({ err }, "Visit assistant cycle failed");
    return NextResponse.json({ error: "Los avisos de visitas fallaron" }, { status: 500 });
  }
}
