import { createLogger } from "@/lib/logger";
import type {
  WhatsAppMediaInfo,
  WhatsAppSendResponse,
  WhatsAppTemplateComponent,
} from "@/types/whatsapp";

const log = createLogger("lib/whatsapp/client");

/**
 * Cliente de la WhatsApp Business Cloud API (Graph API de Meta).
 *
 * Es una capa fina y sin estado: arma el request, lo manda y tira
 * `WhatsAppApiError` si Meta rechaza. No persiste nada ni decide qué mandar;
 * eso lo hace `notices.ts`, que es lo que usa el resto del CRM.
 *
 * Variables de entorno: ver WHATSAPP-CLOUD-API.md.
 *   WHATSAPP_ACCESS_TOKEN      token permanente de System User
 *   WHATSAPP_PHONE_NUMBER_ID   id del número (no el número en sí)
 *   META_GRAPH_API_VERSION     opcional, por defecto v22.0
 *
 * El token nunca se loguea ni viaja en un mensaje de error.
 */

const DEFAULT_GRAPH_VERSION = "v22.0";
/** La app de Meta del CRM (la misma del alta incrustada); `META_APP_ID` la pisa. */
const DEFAULT_META_APP_ID = "2072733863411244";
const SEND_TIMEOUT_MS = 10_000;
const MEDIA_TIMEOUT_MS = 30_000;

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    /** Código de error de Meta (ej. 131047 = fuera de la ventana de 24 h). */
    readonly code?: number,
    readonly fbtraceId?: string
  ) {
    super(message);
    this.name = "WhatsAppApiError";
  }
}

export function isCloudApiConfigured(): boolean {
  return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

function config() {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    throw new WhatsAppApiError("WhatsApp Cloud API no está configurada", 503);
  }
  const version = process.env.META_GRAPH_API_VERSION || DEFAULT_GRAPH_VERSION;
  return { token, phoneNumberId, base: `https://graph.facebook.com/${version}` };
}

type GraphErrorBody = {
  error?: {
    message?: string;
    code?: number;
    /** En los errores de plantillas, el texto pensado para mostrarle a una persona. */
    error_user_title?: string;
    error_user_msg?: string;
    error_data?: { details?: string };
    fbtrace_id?: string;
  };
};

async function graphFetch(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const { token } = config();
  try {
    return await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // Red caída o timeout: se normaliza al mismo tipo para que quien llame
    // tenga un solo `catch`.
    const reason = err instanceof Error ? err.message : "error de red";
    throw new WhatsAppApiError(`No se pudo conectar con la Graph API: ${reason}`, 0);
  }
}

async function failFrom(res: Response): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as GraphErrorBody;
  const e = body.error;
  const detail = e?.error_data?.details;
  const message =
    [e?.error_user_msg || e?.message, detail].filter(Boolean).join(" — ") || `HTTP ${res.status}`;
  log.warn({ status: res.status, code: e?.code, fbtraceId: e?.fbtrace_id }, "La Graph API rechazó el pedido");
  throw new WhatsAppApiError(message.slice(0, 500), res.status, e?.code, e?.fbtrace_id);
}

/**
 * `fromPhoneNumberId` es el número por el que sale (ver `lines.ts`); sin él, el
 * de las variables de entorno, que es la línea principal.
 */
async function postMessage(
  payload: Record<string, unknown>,
  fromPhoneNumberId?: string
): Promise<WhatsAppSendResponse> {
  const { phoneNumberId: defaultId, base } = config();
  const phoneNumberId = fromPhoneNumberId || defaultId;
  const res = await graphFetch(
    `${base}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...payload }),
    },
    SEND_TIMEOUT_MS
  );
  if (!res.ok) return failFrom(res);
  return (await res.json()) as WhatsAppSendResponse;
}

/**
 * Texto libre. **Solo funciona dentro de las 24 h** desde el último mensaje del
 * cliente; fuera de la ventana Meta responde error 131047 y hay que usar una
 * plantilla (`sendTemplateMessage`).
 *
 * `to`: número en E.164 sin "+" (ver `normalizeWhatsappNumber`).
 */
export async function sendTextMessage(
  to: string,
  text: string,
  fromPhoneNumberId?: string
): Promise<WhatsAppSendResponse> {
  return postMessage({ to, type: "text", text: { body: text, preview_url: false } }, fromPhoneNumberId);
}

/**
 * Mensaje con botones de respuesta (hasta 3). Como el texto libre, **solo dentro
 * de las 24 h**: sirve para seguir una conversación que la otra parte abrió (por
 * ejemplo, tocando un botón de una plantilla). Cada toque vuelve por el webhook
 * como `interactive.button_reply` con el `id` del botón.
 *
 * Meta limita el `title` de cada botón a 20 caracteres y el `id` a 256.
 */
export async function sendReplyButtons(
  to: string,
  text: string,
  buttons: { id: string; title: string }[],
  fromPhoneNumberId?: string
): Promise<WhatsAppSendResponse> {
  return postMessage(
    {
      to,
      type: "interactive",
      interactive: {
        type: "button",
        body: { text },
        action: {
          buttons: buttons.slice(0, 3).map((b) => ({
            type: "reply",
            reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) },
          })),
        },
      },
    },
    fromPhoneNumberId
  );
}

/**
 * Plantilla aprobada. Es lo único que se puede mandar para *iniciar* una
 * conversación o fuera de la ventana de 24 h.
 *
 * `languageCode` tiene que coincidir con el idioma con que se aprobó la
 * plantilla (ej. "es_AR"); `components` lleva los valores de las variables.
 */
export async function sendTemplateMessage(
  to: string,
  templateName: string,
  languageCode: string,
  components?: WhatsAppTemplateComponent[],
  fromPhoneNumberId?: string
): Promise<WhatsAppSendResponse> {
  return postMessage(
    {
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: languageCode },
        ...(components?.length ? { components } : {}),
      },
    },
    fromPhoneNumberId
  );
}

/** Marca un mensaje entrante como leído (los dos tildes azules del lado del cliente). */
export async function markAsRead(wamid: string): Promise<void> {
  const { phoneNumberId, base } = config();
  const res = await graphFetch(
    `${base}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: wamid }),
    },
    SEND_TIMEOUT_MS
  );
  if (!res.ok) await failFrom(res);
}

/**
 * Baja un archivo que mandó el cliente, a partir del `media.id` del webhook.
 *
 * Son dos pasos: `GET /{media-id}` devuelve una URL temporal (vence a los 5
 * minutos) y esa URL se baja con el mismo token. Hay que llamarlo apenas llega
 * el webhook, no más tarde.
 */
export async function downloadMedia(
  mediaId: string
): Promise<{ buffer: Buffer; mimeType: string; fileSize: number }> {
  const { base } = config();

  const infoRes = await graphFetch(`${base}/${encodeURIComponent(mediaId)}`, { method: "GET" }, SEND_TIMEOUT_MS);
  if (!infoRes.ok) return failFrom(infoRes);
  const info = (await infoRes.json()) as WhatsAppMediaInfo;

  const fileRes = await graphFetch(info.url, { method: "GET" }, MEDIA_TIMEOUT_MS);
  if (!fileRes.ok) return failFrom(fileRes);

  const buffer = Buffer.from(await fileRes.arrayBuffer());
  return { buffer, mimeType: info.mime_type, fileSize: buffer.length };
}

/** Una plantilla tal como la devuelve `GET /{waba-id}/message_templates`. */
export type GraphTemplate = {
  id?: string;
  name: string;
  language: string;
  status: string;
  category?: string;
  /** Solo en las rechazadas: NONE, o el motivo (ej. INVALID_FORMAT, ABUSIVE_CONTENT). */
  rejected_reason?: string;
  quality_score?: { score?: string };
  components?: { type: string; format?: string; text?: string; buttons?: { type: string; text?: string; url?: string; phone_number?: string }[] }[];
};

/**
 * Las plantillas de una cuenta (WABA): la que se pasa, o la de
 * `WHATSAPP_WABA_ID` (la línea principal). Devuelve todas, el que llama filtra
 * por estado.
 */
export async function listTemplates(wabaId?: string): Promise<GraphTemplate[]> {
  const { base } = config();
  const waba = wabaId || process.env.WHATSAPP_WABA_ID;
  if (!waba) throw new WhatsAppApiError("Falta WHATSAPP_WABA_ID para listar las plantillas", 503);

  const out: GraphTemplate[] = [];
  let url: string | undefined =
    `${base}/${waba}/message_templates?fields=id,name,language,status,category,rejected_reason,quality_score,components&limit=100`;

  // Se sigue la paginación, con un tope por si Meta devolviera un ciclo.
  for (let page = 0; url && page < 10; page++) {
    const res = await graphFetch(url, { method: "GET" }, SEND_TIMEOUT_MS);
    if (!res.ok) return failFrom(res);
    const body = (await res.json()) as { data?: GraphTemplate[]; paging?: { next?: string } };
    out.push(...(body.data ?? []));
    url = body.paging?.next;
  }
  return out;
}

/**
 * Sube un archivo para usarlo como **muestra** al crear una plantilla con
 * encabezado de documento o imagen (Resumable Upload API). Devuelve el
 * identificador que se pasa como `header_handle`.
 *
 * Son dos pasos: abrir la sesión de subida en la app de Meta (`META_APP_ID`) y
 * mandar los bytes. La muestra solo la ve quien revisa la plantilla; el archivo
 * real se elige en cada envío.
 */
export async function uploadTemplateSample(file: { buffer: Buffer; mimeType: string; filename: string }): Promise<string> {
  const { base } = config();
  const appId = process.env.META_APP_ID || DEFAULT_META_APP_ID;

  const open = await graphFetch(
    `${base}/${appId}/uploads?${new URLSearchParams({
      file_length: String(file.buffer.length),
      file_type: file.mimeType,
      file_name: file.filename,
    })}`,
    { method: "POST" },
    SEND_TIMEOUT_MS
  );
  if (!open.ok) return failFrom(open);
  const session = (await open.json()) as { id?: string };
  if (!session.id) throw new WhatsAppApiError("Meta no abrió la sesión de subida", 502);

  const sent = await graphFetch(
    `${base}/${session.id}`,
    {
      method: "POST",
      // Esta llamada, a diferencia del resto, pide el esquema OAuth y no Bearer.
      headers: { Authorization: `OAuth ${config().token}`, file_offset: "0", "Content-Type": file.mimeType },
      body: new Uint8Array(file.buffer),
    },
    MEDIA_TIMEOUT_MS
  );
  if (!sent.ok) return failFrom(sent);
  const result = (await sent.json()) as { h?: string };
  if (!result.h) throw new WhatsAppApiError("Meta no devolvió el identificador de la muestra", 502);
  return result.h;
}

/**
 * Sube un archivo al número que va a mandarlo y devuelve su `media id`, que se usa
 * en el encabezado de la plantilla al enviarla. Meta lo guarda 30 días y solo vale
 * para ese número.
 */
export async function uploadMedia(
  file: { buffer: Buffer; mimeType: string; filename: string },
  fromPhoneNumberId?: string
): Promise<string> {
  const { phoneNumberId: defaultId, base } = config();
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", file.mimeType);
  form.append("file", new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }), file.filename);

  const res = await graphFetch(
    `${base}/${fromPhoneNumberId || defaultId}/media`,
    { method: "POST", body: form },
    MEDIA_TIMEOUT_MS
  );
  if (!res.ok) return failFrom(res);
  const body = (await res.json()) as { id?: string };
  if (!body.id) throw new WhatsAppApiError("Meta no devolvió el id del archivo", 502);
  return body.id;
}

/** Lo que pide `POST /{waba-id}/message_templates` para crear una plantilla. */
export type NewGraphTemplate = {
  name: string;
  language: string;
  category: "UTILITY" | "MARKETING";
  components: (
    | {
        type: "HEADER" | "BODY" | "FOOTER";
        format?: "TEXT";
        text: string;
        example?: { body_text?: string[][] };
      }
    | { type: "HEADER"; format: "DOCUMENT" | "IMAGE"; example: { header_handle: string[] } }
    | { type: "BUTTONS"; buttons: NewGraphButton[] }
  )[];
};

/** Un botón como lo pide Meta al crear la plantilla (todos van en un solo componente BUTTONS). */
export type NewGraphButton =
  | { type: "QUICK_REPLY"; text: string }
  | { type: "URL"; text: string; url: string }
  | { type: "PHONE_NUMBER"; text: string; phone_number: string };

/**
 * Manda una plantilla nueva a revisión de Meta. Queda en PENDING; la aprobación
 * (o el rechazo) llega después, y Meta puede cambiarle la categoría.
 */
export async function createTemplate(
  template: NewGraphTemplate,
  wabaId?: string
): Promise<{ id: string; status: string; category: string }> {
  const { base } = config();
  const waba = wabaId || process.env.WHATSAPP_WABA_ID;
  if (!waba) throw new WhatsAppApiError("Falta WHATSAPP_WABA_ID para crear plantillas", 503);

  const res = await graphFetch(
    `${base}/${waba}/message_templates`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(template) },
    SEND_TIMEOUT_MS
  );
  if (!res.ok) return failFrom(res);
  return (await res.json()) as { id: string; status: string; category: string };
}

/**
 * Borra una plantilla de la cuenta (WABA). Con `hsmId` borra solo ese idioma; sin
 * él, Meta borra el nombre en todos los idiomas. El nombre queda bloqueado 30
 * días: Meta no deja crear otra plantilla con el mismo nombre en ese tiempo.
 */
export async function deleteTemplate(name: string, hsmId?: string, wabaId?: string): Promise<void> {
  const { base } = config();
  const waba = wabaId || process.env.WHATSAPP_WABA_ID;
  if (!waba) throw new WhatsAppApiError("Falta WHATSAPP_WABA_ID para borrar plantillas", 503);

  const params = new URLSearchParams({ name });
  if (hsmId) params.set("hsm_id", hsmId);
  const res = await graphFetch(`${base}/${waba}/message_templates?${params}`, { method: "DELETE" }, SEND_TIMEOUT_MS);
  if (!res.ok) return failFrom(res);
}
