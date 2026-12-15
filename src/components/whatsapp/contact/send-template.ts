import { withLine } from "@/lib/whatsapp/line-url";
import type { InboxTemplate } from "@/lib/whatsapp/templates";

/** Manda una plantilla a un número por la API de la bandeja. No tira: devuelve el resultado. */
export async function sendTemplateTo(
  peer: string,
  template: Pick<InboxTemplate, "name" | "language">,
  params: string[],
  /** La ficha desde la que se manda: el envío queda registrado en ella. */
  contactId?: string,
  /** La línea por la que sale; sin ella, la que el servidor da por defecto. */
  line?: string,
  /** El archivo del encabezado, ya subido (`MediaField`), si la plantilla lo lleva. */
  media?: { id: string; filename?: string }
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(withLine(`/api/whatsapp/conversations/${encodeURIComponent(peer)}/messages`, line), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "template", name: template.name, language: template.language, params, contactId, ...(media ? { media } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error ?? "No se pudo enviar la plantilla" };
    return { ok: true };
  } catch {
    return { ok: false, error: "No se pudo conectar. Probá de nuevo." };
  }
}
