import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { createLogger } from "@/lib/logger";
import { ChannelError, type Viewer } from "@/lib/channels/service";

const log = createLogger("api/channels");

/**
 * Envoltorio de las rutas de `/api/channels`: sesión (401), errores de
 * `ChannelError` con su código, y el resto como 500 con log.
 */
export async function withViewer(
  label: string,
  handler: (viewer: Viewer) => Promise<Response | unknown>
): Promise<Response> {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  const viewer: Viewer = {
    userId: session.user.id,
    name: session.user.name || "Alguien del equipo",
    role: (session.user.role as string) || "OPERATOR",
  };
  try {
    const out = await handler(viewer);
    return out instanceof Response ? out : NextResponse.json(out ?? { ok: true });
  } catch (err) {
    if (err instanceof ChannelError) return NextResponse.json({ error: err.message }, { status: err.status });
    log.error({ err, label }, "error en canales");
    return NextResponse.json({ error: "Error inesperado" }, { status: 500 });
  }
}

/** Lee el cuerpo JSON; un cuerpo roto es un 400 y no un 500. */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // cae abajo
  }
  throw new ChannelError(400, "Cuerpo inválido");
}

export function dateParam(value: string | null): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new ChannelError(400, "Fecha inválida");
  return d;
}

export const stringList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 64) : [];
