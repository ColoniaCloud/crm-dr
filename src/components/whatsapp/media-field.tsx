"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FileText, Loader2, Paperclip, X } from "@/components/icons";
import { withLine } from "@/lib/whatsapp/line-url";
import { HEADER_MEDIA, type HeaderMedia } from "@/lib/whatsapp/template-rules";

/** Lo que devuelve `POST /api/whatsapp/media`: `id` para enviar, `handle` para la muestra de una plantilla. */
export type UploadedMedia = { id?: string; handle?: string; filename: string; format: HeaderMedia };

/**
 * Elegir y subir el archivo de una plantilla (PDF o imagen). El archivo se sube a
 * Meta apenas se elige, así al confirmar el envío ya está listo; mientras sube,
 * quien usa el campo recibe `null` y no puede confirmar.
 *
 * `purpose="send"` sube el archivo al número de `line` para mandarlo;
 * `"sample"` sube la muestra con la que se crea la plantilla.
 */
export function MediaField({
  format,
  purpose,
  line,
  value,
  onChange,
  disabled,
  id,
}: {
  format: HeaderMedia;
  purpose: "send" | "sample";
  line?: string;
  value: UploadedMedia | null;
  onChange: (value: UploadedMedia | null) => void;
  disabled?: boolean;
  id?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rules = HEADER_MEDIA[format];

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > rules.maxBytes) {
      setError(`El archivo pesa demasiado: el máximo es ${rules.maxLabel}.`);
      return;
    }
    setUploading(true);
    onChange(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("format", format);
      form.append("purpose", purpose);
      const res = await fetch(withLine("/api/whatsapp/media", line), { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "No se pudo subir el archivo");
        return;
      }
      onChange({ id: data.id, handle: data.handle, filename: data.filename, format });
    } catch {
      setError("No se pudo conectar. Probá de nuevo.");
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="space-y-1">
      <input
        ref={input}
        id={id}
        type="file"
        accept={rules.accept}
        className="sr-only"
        disabled={disabled || uploading}
        onChange={(e) => void pick(e.target.files?.[0])}
      />
      {value ? (
        <div className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
          <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate" title={value.filename}>{value.filename}</span>
          <Button type="button" variant="ghost" size="icon" className="size-7" onClick={() => onChange(null)} disabled={disabled} aria-label="Quitar el archivo">
            <X />
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" className="w-full justify-start" disabled={disabled || uploading} onClick={() => input.current?.click()}>
          {uploading ? <Loader2 className="animate-spin" /> : <Paperclip />}
          {uploading ? "Subiendo…" : `Elegir ${format === "DOCUMENT" ? "el PDF" : "la imagen"}`}
        </Button>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!value && !error && <p className="text-xs text-muted-foreground">{rules.label} de hasta {rules.maxLabel}.</p>}
    </div>
  );
}
