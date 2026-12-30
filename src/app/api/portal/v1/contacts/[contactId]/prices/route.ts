import { NextResponse } from "next/server";
import { requirePortalApiKey, requireNivel } from "@/lib/portal-api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { findClientContact } from "@/lib/client-portal";
import { getContactPrices } from "@/lib/contact-prices";
import { createLogger } from "@/lib/logger";

const log = createLogger("api/portal/v1/contacts/[contactId]/prices");

/**
 * Los precios de un revendedor: qué le sale cada producto **a él**.
 *
 * Es la razón por la que los descuentos pactados viven en la base y no en un
 * Excel del CEO: el revendedor los consulta solo, a las once de la noche, sin
 * llamar a nadie. El cálculo está en src/lib/contact-prices.ts.
 *
 * Nivel `RESELLER`. Un instalador no lo ve: su precio es su etiqueta general y
 * ya lo tiene en la ficha.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ contactId: string }> }
) {
  const gate = await requirePortalApiKey(request);
  if (!gate.success) return gate.response;

  const rl = rateLimit(`portal-api:${gate.client.id}`, 300, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Demasiadas solicitudes" }, { status: 429 });
  }

  try {
    const { contactId } = await params;
    const contact = await findClientContact(contactId);
    if (!contact) {
      return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
    }

    const level = await requireNivel(contactId, request, ["RESELLER"]);
    if (!level.success) return level.response;

    const prices = await getContactPrices(contactId);
    if (prices === null) {
      return NextResponse.json({ error: "No hay cotización del dólar. Probá de nuevo en un minuto." }, { status: 503 });
    }

    return NextResponse.json(prices);
  } catch (error) {
    log.error({ err: error }, "Error fetching reseller prices");
    return NextResponse.json({ error: "Error al cargar los precios" }, { status: 500 });
  }
}
