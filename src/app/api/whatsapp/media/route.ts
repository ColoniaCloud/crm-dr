import { NextResponse } from "next/server";
import { createLogger } from "@/lib/logger";
import { esDemo } from "@/lib/demo-context";
import { WhatsAppApiError, isCloudApiConfigured, uploadMedia, uploadTemplateSample } from "@/lib/whatsapp/client";
import { requireWhatsAppLine } from "@/lib/whatsapp/line-access";
import { HEADER_MEDIA, isHeaderMedia, sniffMime } from "@/lib/whatsapp/template-rules";

const log = createLogger("api/whatsapp/media");

/**
 * Sube un archivo a Meta para una plantilla con encabezado de documento o imagen.
 * Es multipart con `file`, `format` (DOCUMENT | IMAGE) y `purpose`:
 *
 *   - `send`: el archivo que va en un envío. Se sube al número de la línea
 *     (`?line=`) y devuelve su `id`, que se pasa al mandar la plantilla.
 *   - `sample`: la muestra con la que se crea la plantilla. Devuelve el `handle`.
 *
 * El tipo se decide por los primeros bytes del archivo, no por lo que diga el
 * navegador, y tiene que coincidir con el formato pedido.
 */
export async function POST(request: Request) {
  const gate = await requireWhatsAppLine(request);
  if (!gate.success) return gate.response;

  if (esDemo()) return NextResponse.json({ error: "No disponible en la demostración" }, { status: 403 });
  if (!isCloudApiConfigured()) {
    return NextResponse.json({ error: "WhatsApp (Cloud API) no está configurado" }, { status: 503 });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const format = form?.get("format");
  const purpose = form?.get("purpose");
  if (!(file instanceof File) || !isHeaderMedia(format) || (purpose !== "send" && purpose !== "sample")) {
    return NextResponse.json({ error: "Pedido inválido" }, { status: 400 });
  }

  const rules = HEADER_MEDIA[format];
  if (file.size === 0) return NextResponse.json({ error: "El archivo está vacío" }, { status: 400 });
  if (file.size > rules.maxBytes) {
    return NextResponse.json({ error: `El archivo pesa demasiado: el máximo es ${rules.maxLabel}` }, { status: 413 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const mimeType = sniffMime(buffer);
  if (!mimeType || !rules.mimes.includes(mimeType)) {
    return NextResponse.json({ error: `El archivo tiene que ser ${rules.label === "PDF" ? "un PDF" : "una imagen JPG o PNG"}` }, { status: 400 });
  }

  // El nombre llega del navegador: se deja solo lo que no rompe un encabezado.
  const filename = file.name.replace(/[\u0000-\u001f\\/:*?"<>|]/g, "_").slice(0, 120) || (format === "DOCUMENT" ? "documento.pdf" : "imagen");

  try {
    if (purpose === "sample") {
      const handle = await uploadTemplateSample({ buffer, mimeType, filename });
      return NextResponse.json({ ok: true, handle, filename, format });
    }
    const id = await uploadMedia({ buffer, mimeType, filename }, gate.line.phoneNumberId);
    return NextResponse.json({ ok: true, id, filename, format });
  } catch (error) {
    if (error instanceof WhatsAppApiError) {
      return NextResponse.json({ error: error.message }, { status: error.httpStatus >= 500 || error.httpStatus === 0 ? 502 : 400 });
    }
    log.error({ err: error }, "Error uploading WhatsApp media");
    return NextResponse.json({ error: "No se pudo subir el archivo" }, { status: 500 });
  }
}
