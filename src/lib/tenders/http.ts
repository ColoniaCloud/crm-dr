import https from "node:https";
import http from "node:http";

/**
 * Cliente HTTP mínimo para leer los portales de compras.
 *
 * No usa `fetch` por una razón concreta: Buenos Aires Compras (CABA) responde
 * con cabeceras que el parser estricto de Node rechaza ("Invalid header value
 * char") y `fetch` no deja aflojarlo. `insecureHTTPParser` solo tolera
 * cabeceras mal formadas; el TLS se verifica igual.
 *
 * Los portales son ASP.NET: la sesión vive en una cookie y cada búsqueda es un
 * POST sobre la misma página, así que el cliente guarda las cookies y sigue
 * las redirecciones.
 */

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const TIMEOUT_MS = 45_000;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export type PortalResponse = { url: string; status: number; html: string };

export class PortalSession {
  private cookies = new Map<string, string>();

  async get(url: string): Promise<PortalResponse> {
    return this.request("GET", url);
  }

  async post(url: string, form: URLSearchParams, extraHeaders: Record<string, string> = {}): Promise<PortalResponse> {
    return this.request("POST", url, form.toString(), 0, extraHeaders);
  }

  private async request(
    method: "GET" | "POST",
    url: string,
    body?: string,
    hops = 0,
    extraHeaders: Record<string, string> = {}
  ): Promise<PortalResponse> {
    const res = await rawRequest(method, url, {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "es-AR,es;q=0.9",
      ...(this.cookies.size ? { Cookie: this.cookieHeader() } : {}),
      ...(body !== undefined
        ? { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": String(Buffer.byteLength(body)), Referer: url }
        : {}),
      ...extraHeaders,
    }, body);

    for (const c of res.setCookie) {
      const [pair] = c.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }

    if (res.status >= 300 && res.status < 400 && res.location) {
      if (hops >= MAX_REDIRECTS) throw new Error(`Demasiadas redirecciones desde ${url}`);
      // Después de un POST, el portal redirige a la página de resultados o al
      // detalle: se sigue con GET, como hace el navegador.
      return this.request("GET", new URL(res.location, url).toString(), undefined, hops + 1);
    }
    return { url, status: res.status, html: res.body };
  }

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function rawRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; location?: string; setCookie: string[]; body: string }> {
  const target = new URL(url);
  const lib = target.protocol === "http:" ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      target,
      { method, headers, insecureHTTPParser: true, timeout: TIMEOUT_MS },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy(new Error(`Respuesta demasiado grande de ${target.host}`));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          const sc = res.headers["set-cookie"];
          resolve({
            status: res.statusCode ?? 0,
            location: typeof res.headers.location === "string" ? res.headers.location : undefined,
            setCookie: Array.isArray(sc) ? sc : sc ? [sc] : [],
            body: decodeBody(Buffer.concat(chunks), res.headers["content-type"]),
          });
        });
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error(`${target.host} no respondió en ${TIMEOUT_MS / 1000} s`)));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/**
 * Los portales viejos en PHP (Tucumán, La Rioja) responden en ISO-8859-1. Se
 * respeta el charset de la cabecera o del `<meta>`; sin ninguno, UTF-8.
 */
function decodeBody(buf: Buffer, contentType: string | undefined): string {
  const head = buf.subarray(0, 4096).toString("latin1");
  const declared = (contentType?.match(/charset=([\w-]+)/i)?.[1] ?? head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? "utf-8").toLowerCase();
  return /8859-1|latin1|windows-1252/.test(declared) ? buf.toString("latin1") : buf.toString("utf8");
}

/** Pausa entre pedidos al mismo portal, para no parecer un ataque. */
export function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
