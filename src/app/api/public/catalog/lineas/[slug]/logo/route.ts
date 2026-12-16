import { NextResponse } from "next/server";
import { createLogger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request-ip";
import { isLineSlug, logoHeaders } from "@/lib/web-line-logo";
import { getLineLogo } from "@/lib/web-lines";

const log = createLogger("api/public/catalog/logo");

/**
 * El logo de una línea del catálogo de kristallfilm.com (ver
 * src/lib/web-line-logo.ts). Público como el resto del catálogo: es lo que
 * cualquiera ve en /productos. Lo pide el servidor de kristall-web, que lo
 * cachea; el `?v=` que manda cambia con cada subida.
 *
 * 404 = la línea no tiene logo en el CRM; la web usa su archivo fijo.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const rl = rateLimit(`public-catalog-logo:${clientIp(request)}`, 300, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: `Demasiadas consultas. Esperá ${rl.retryAfter}s.` }, { status: 429 });
  }
  const { slug } = await params;
  if (!isLineSlug(slug)) return NextResponse.json({ error: "Línea inválida" }, { status: 404 });
  try {
    const logo = await getLineLogo(slug);
    if (!logo) return NextResponse.json({ error: "Sin logo" }, { status: 404 });
    return new NextResponse(new Uint8Array(logo.bytes), {
      headers: { ...logoHeaders(logo.mime, 300), ETag: `"${logo.version}"` },
    });
  } catch (err) {
    log.error({ err, slug }, "Error sirviendo el logo de una línea");
    return NextResponse.json({ error: "No se pudo leer el logo" }, { status: 500 });
  }
}
