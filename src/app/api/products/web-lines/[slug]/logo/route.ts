import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { checkLogo, isLineSlug, lineSlug, logoHeaders, parseDataUrl, webStaticLogoPath } from "@/lib/web-line-logo";
import { deleteLineLogo, getLineLogo, saveLineLogo } from "@/lib/web-lines";

const log = createLogger("api/products/web-lines/logo");

type Params = { params: Promise<{ slug: string }> };

function webBaseUrl(): string {
  return (process.env.CLIENT_PORTAL_URL || "https://kristallfilm.com").replace(/\/$/, "");
}

/**
 * El logo que hoy usa la línea, para la vista previa del modal. Si el CRM no
 * tiene uno, se trae el archivo fijo que la web tiene en su código (así una
 * línea vieja aparece «vinculada» sin cargar nada). La cabecera
 * `X-Logo-Source` dice de dónde salió: `crm` o `web`.
 */
export async function GET(_req: Request, { params }: Params) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { slug } = await params;
  if (!isLineSlug(slug)) return NextResponse.json({ error: "Línea inválida" }, { status: 404 });

  try {
    const logo = await getLineLogo(slug);
    if (logo) {
      return new NextResponse(new Uint8Array(logo.bytes), {
        headers: { ...logoHeaders(logo.mime, 0), "Cache-Control": "no-store", "X-Logo-Source": "crm" },
      });
    }
    const res = await fetch(`${webBaseUrl()}${webStaticLogoPath(slug)}`, { signal: AbortSignal.timeout(5000), cache: "no-store" });
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && type.includes("svg")) {
      return new NextResponse(new Uint8Array(await res.arrayBuffer()), {
        headers: { ...logoHeaders("image/svg+xml", 0), "Cache-Control": "no-store", "X-Logo-Source": "web" },
      });
    }
    return NextResponse.json({ error: "La línea no tiene logo" }, { status: 404 });
  } catch (error) {
    log.warn({ err: error, slug }, "No se pudo leer el logo de la línea");
    return NextResponse.json({ error: "La línea no tiene logo" }, { status: 404 });
  }
}

/** Sube o reemplaza el logo. Body: `{ name, dataUrl }`. El logo es de toda la línea. */
export async function PUT(request: Request, { params }: Params) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { slug } = await params;
  if (!isLineSlug(slug)) return NextResponse.json({ error: "Línea inválida" }, { status: 404 });

  try {
    const body = (await request.json().catch(() => null)) as { name?: unknown; dataUrl?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name || lineSlug(name) !== slug) {
      return NextResponse.json({ error: "El nombre de la línea no coincide." }, { status: 400 });
    }
    const parsed = typeof body?.dataUrl === "string" ? parseDataUrl(body.dataUrl) : null;
    if (!parsed) return NextResponse.json({ error: "No llegó el archivo del logo." }, { status: 400 });

    const check = checkLogo(parsed.bytes, parsed.mime);
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });

    const saved = await saveLineLogo(name, check.mime, check.bytes);
    await logOperatorAction({
      userId: gate.session.user.id,
      action: "UPDATE_WEB_LINE_LOGO",
      entityType: "WEB_LINE",
      entityId: saved.slug,
      description: `Subió el logo de la línea «${name}» para kristallfilm.com`,
      link: "/products",
    });
    return NextResponse.json({ slug: saved.slug, logoVersion: saved.version });
  } catch (error) {
    log.error({ err: error, slug }, "Error guardando el logo de la línea");
    return NextResponse.json({ error: "No se pudo guardar el logo" }, { status: 500 });
  }
}

/** Saca el logo del CRM; la web vuelve a su archivo fijo, si tiene. */
export async function DELETE(_req: Request, { params }: Params) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { slug } = await params;
  if (!isLineSlug(slug)) return NextResponse.json({ error: "Línea inválida" }, { status: 404 });

  try {
    const removed = await deleteLineLogo(slug);
    if (removed) {
      await logOperatorAction({
        userId: gate.session.user.id,
        action: "DELETE_WEB_LINE_LOGO",
        entityType: "WEB_LINE",
        entityId: slug,
        description: `Quitó el logo de la línea «${slug}» de kristallfilm.com`,
        link: "/products",
      });
    }
    return NextResponse.json({ removed });
  } catch (error) {
    log.error({ err: error, slug }, "Error quitando el logo de la línea");
    return NextResponse.json({ error: "No se pudo quitar el logo" }, { status: 500 });
  }
}
