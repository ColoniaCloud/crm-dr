import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { WHATSAPP_ROLES } from "@/lib/whatsapp/access";
import { listConversations } from "@/lib/whatsapp/inbox";
import { linesFor, templateLinesFor, type TemplateLineInfo, type WhatsAppLineInfo } from "@/lib/whatsapp/lines";

const log = createLogger("api/whatsapp/lines");

/**
 * Las bandejas que puede usar quien pregunta, con cuántas conversaciones esperan
 * respuesta en cada una. La pantalla arma con esto el selector (si hay más de
 * una) y el aviso de que en la otra bandeja hay algo sin contestar.
 *
 * Con `?for=templates`, en cambio, las líneas desde las que puede **enviar una
 * plantilla** (pueden ser más que sus bandejas), sin contar conversaciones.
 */
export async function GET(request: Request) {
  const gate = await requireRole(WHATSAPP_ROLES);
  if (!gate.success) return gate.response;

  try {
    if (new URL(request.url).searchParams.get("for") === "templates") {
      const inboxes = new Set(linesFor(gate.session.user).map((l) => l.key));
      const lines: TemplateLineInfo[] = templateLinesFor(gate.session.user).map((line) => ({
        key: line.key,
        label: line.label,
        primary: line.primary,
        inbox: inboxes.has(line.key),
      }));
      return NextResponse.json({ lines });
    }
    const lines: WhatsAppLineInfo[] = await Promise.all(
      linesFor(gate.session.user).map(async (line) => ({
        key: line.key,
        label: line.label,
        primary: line.primary,
        awaiting: (await listConversations(line)).filter((c) => c.awaitingReply).length,
      }))
    );
    return NextResponse.json({ lines });
  } catch (error) {
    log.error({ err: error }, "Error listing WhatsApp lines");
    return NextResponse.json({ error: "No se pudieron cargar las bandejas" }, { status: 500 });
  }
}
