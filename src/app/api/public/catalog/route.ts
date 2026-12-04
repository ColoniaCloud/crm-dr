import { NextResponse } from "next/server";
import { createLogger } from "@/lib/logger";
import { getWebCatalog } from "@/lib/web-catalog";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request-ip";

const log = createLogger("api/public/catalog");

/**
 * El catálogo de kristallfilm.com (ver src/lib/web-catalog.ts).
 *
 * Público y sin API key a propósito: devuelve exactamente lo que cualquiera ve
 * en /productos — códigos, datos técnicos y el precio al público. Nada de
 * costos, stock numérico ni datos de clientes. Lo consume el servidor de
 * kristall-web, que lo cachea unos minutos; el tope por IP es holgado porque
 * todas sus visitas llegan desde la misma IP (la del servidor de la web).
 */
export async function GET(request: Request) {
  const rl = rateLimit(`public-catalog:${clientIp(request)}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: `Demasiadas consultas. Esperá ${rl.retryAfter}s.` }, { status: 429 });
  }
  try {
    const catalog = await getWebCatalog();
    return NextResponse.json(catalog, {
      headers: { "Cache-Control": "public, max-age=60, s-maxage=60" },
    });
  } catch (err) {
    log.error({ err }, "Error building public catalog");
    return NextResponse.json({ error: "No se pudo armar el catálogo" }, { status: 500 });
  }
}
