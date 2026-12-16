import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePublicSiteApiKey } from "@/lib/public-site-auth";
import { validateBody } from "@/lib/api-validation";
import { rateLimit } from "@/lib/rate-limit";
import { portalVisitorIp } from "@/lib/request-ip";
import { registrarPedidoWeb } from "@/lib/web-order-lead";
import { createLogger } from "@/lib/logger";

const log = createLogger("api/public/web-orders");

/**
 * Un pedido armado en el carrito de kristallfilm.com.
 *
 * Como `bookings`, es un endpoint donde un desconocido escribe en el CRM: lo
 * llama el servidor de kristall-web con la key del sitio público, nunca el
 * navegador, y lleva un tope por IP del visitante. No devuelve el id de la
 * ficha: la página solo necesita saber que salió bien.
 */

const schema = z.object({
  name: z.string().trim().min(2, "Poné tu nombre").max(120),
  email: z.string().trim().email("Revisá el email").max(191),
  whatsapp: z
    .string()
    .trim()
    .max(50)
    .refine((v) => v.replace(/\D/g, "").length >= 8, "Revisá el WhatsApp"),
  address: z.string().trim().min(5, "Poné tu dirección").max(300),
  items: z
    .array(
      z.object({
        nombre: z.string().trim().min(1).max(200),
        codigo: z.string().trim().min(1).max(60),
        quantity: z.number().int().min(1).max(9999),
      })
    )
    .min(1, "El pedido está vacío")
    .max(50),
  wantsDistributorCall: z.boolean().optional().default(false),
});

export async function POST(request: Request) {
  const gate = await requirePublicSiteApiKey(request);
  if (!gate.success) return gate.response;

  const ip = portalVisitorIp(request);
  if (!rateLimit(`web-order-ip:${ip}`, 5, 60 * 60_000).allowed) {
    return NextResponse.json({ error: "Muchos pedidos seguidos. Probá de nuevo en un rato." }, { status: 429 });
  }

  const json = await request.json().catch(() => null);
  const validation = validateBody(schema, json);
  if (!validation.success) return validation.response;
  const d = validation.data;

  try {
    await registrarPedidoWeb({
      name: d.name,
      email: d.email,
      whatsapp: d.whatsapp,
      address: d.address,
      items: d.items,
      wantsDistributorCall: d.wantsDistributorCall,
    });
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    log.error({ err: error }, "Error registrando el pedido web");
    return NextResponse.json({ error: "No se pudo registrar el pedido" }, { status: 500 });
  }
}
