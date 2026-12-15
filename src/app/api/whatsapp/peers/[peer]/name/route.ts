import { NextResponse } from "next/server";
import { createLogger } from "@/lib/logger";
import { getRecipientName } from "@/lib/whatsapp/inbox";
import { requireWhatsAppLine } from "@/lib/whatsapp/line-access";
import { looksLikeWaNumber, peerKey } from "@/lib/whatsapp/peer";

const log = createLogger("api/whatsapp/peer-name");

/**
 * El nombre con el que se le habla a un número en una plantilla: el de su ficha del
 * CRM (`?contactId=` si ya se sabe cuál) o, sin ficha, el de perfil de WhatsApp.
 * Lo usan los diálogos de envío para completar la variable {{1}}.
 */
export async function GET(request: Request, { params }: { params: Promise<{ peer: string }> }) {
  const gate = await requireWhatsAppLine(request);
  if (!gate.success) return gate.response;

  const peer = peerKey((await params).peer);
  if (!looksLikeWaNumber(peer)) return NextResponse.json({ error: "Número inválido" }, { status: 400 });

  try {
    const contactId = new URL(request.url).searchParams.get("contactId");
    return NextResponse.json({ name: await getRecipientName(peer, contactId) });
  } catch (error) {
    log.error({ err: error }, "Error reading WhatsApp recipient name");
    return NextResponse.json({ error: "No se pudo consultar el nombre" }, { status: 500 });
  }
}
