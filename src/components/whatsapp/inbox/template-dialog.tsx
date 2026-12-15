"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FileText, Loader2, Send } from "@/components/icons";
import { fillTemplate } from "@/lib/whatsapp/message-view";
import type { InboxTemplate } from "@/lib/whatsapp/templates";
import { MediaField, type UploadedMedia } from "../media-field";
import { useRecipientName } from "../send-lines";
import { TemplateButtonsPreview } from "../templates/template-buttons";

/**
 * Completa y manda una plantilla aprobada. Muestra el texto como va a llegarle
 * al cliente, con las variables reemplazadas a medida que se escriben. La primera
 * variable arranca con el nombre del contacto del CRM (se puede cambiar).
 */
export function TemplateDialog({
  template,
  sending,
  error,
  onClose,
  onSend,
  lineLabel,
  line,
  peer,
  contactId,
}: {
  template: InboxTemplate | null;
  sending: boolean;
  error: string | null;
  onClose: () => void;
  onSend: (template: InboxTemplate, params: string[], media?: { id: string; filename?: string }) => void;
  /** La línea por la que sale, solo si quien envía puede elegir entre varias. */
  lineLabel?: string;
  /** La clave de la línea por la que sale: el archivo se sube a ese número. */
  line?: string;
  /** A quién se le manda (número normalizado): de su ficha sale el nombre de la variable {{1}}. */
  peer?: string;
  /** La ficha del CRM, si ya se sabe cuál. */
  contactId?: string;
}) {
  const recipientName = useRecipientName(template ? peer : null, contactId);
  const [typed, setTyped] = useState<string[]>([]);
  const [firstTyped, setFirstTyped] = useState(false);
  const [media, setMedia] = useState<UploadedMedia | null>(null);

  // Al abrir otra plantilla se vacían las variables y el archivo.
  useEffect(() => {
    setTyped(template ? Array.from({ length: template.variableCount }, () => "") : []);
    setFirstTyped(false);
    setMedia(null);
  }, [template]);

  // La variable 1 es el nombre del contacto mientras nadie la haya escrito a mano.
  const params = typed.map((value, i) => (i === 0 && !firstTyped && recipientName ? recipientName : value));

  const preview = useMemo(() => (template ? fillTemplate(template.body, params) : ""), [template, params]);
  const complete = params.every((p) => p.trim().length > 0) && (!template?.headerMedia || Boolean(media?.id));

  return (
    <Dialog open={Boolean(template)} onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className="max-w-md">
        {template && (
          <>
            <DialogHeader>
              <DialogTitle>{template.name}</DialogTitle>
              <DialogDescription>
                {template.variableCount
                  ? "Completá las variables. Así le va a llegar:"
                  : "Esta plantilla no tiene variables. Así le va a llegar:"}
                {lineLabel && <span className="mt-1 block font-medium text-foreground">Sale por {lineLabel}.</span>}
              </DialogDescription>
            </DialogHeader>

            {template.headerMedia && (
              <div className="space-y-1">
                <Label htmlFor="wa-media">{template.headerMedia === "DOCUMENT" ? "PDF adjunto" : "Imagen adjunta"}</Label>
                <MediaField id="wa-media" format={template.headerMedia} purpose="send" line={line} value={media} onChange={setMedia} disabled={sending} />
              </div>
            )}

            <div className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">
              {template.headerMedia && (
                <p className="mb-2 flex items-center gap-1.5 rounded-md bg-background/60 px-2 py-1.5 text-xs text-muted-foreground">
                  <FileText className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{media?.filename ?? (template.headerMedia === "DOCUMENT" ? "PDF adjunto" : "Imagen adjunta")}</span>
                </p>
              )}
              {template.header && <p className="mb-1 font-semibold">{template.header}</p>}
              {preview}
              {template.footer && <p className="mt-2 text-xs text-muted-foreground">{template.footer}</p>}
            </div>
            <TemplateButtonsPreview buttons={template.buttons} />

            {template.variableCount > 0 && (
              <div className="space-y-3">
                {params.map((value, i) => (
                  <div key={i} className="space-y-1">
                    <Label htmlFor={`wa-var-${i}`}>Variable {`{{${i + 1}}}`}</Label>
                    <Input
                      id={`wa-var-${i}`}
                      value={value}
                      maxLength={1000}
                      onChange={(e) => {
                        if (i === 0) setFirstTyped(true);
                        setTyped((prev) => prev.map((p, j) => (j === i ? e.target.value : p)));
                      }}
                    />
                    {i === 0 && !firstTyped && recipientName && (
                      <p className="text-xs text-muted-foreground">Es el nombre del contacto en el CRM. Podés cambiarlo.</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {error && <p className="text-sm text-destructive">{error}</p>}

            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={sending}>
                Cancelar
              </Button>
              <Button onClick={() => onSend(template, params, media?.id ? { id: media.id, filename: media.filename } : undefined)} disabled={!complete || sending}>
                {sending ? <Loader2 className="animate-spin" /> : <Send />}
                Enviar plantilla
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
