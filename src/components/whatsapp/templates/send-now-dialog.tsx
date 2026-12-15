"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FileText, Loader2, MessageCircle, Send } from "@/components/icons";
import { fillTemplate } from "@/lib/whatsapp/message-view";
import { formatWaNumber, peerKey } from "@/lib/whatsapp/peer";
import { isPlausibleWhatsappNumber, normalizeWhatsappNumber } from "@/lib/whatsapp/phone";
import type { LineChoice } from "@/lib/whatsapp/lines";
import type { LineTemplateRow } from "@/lib/whatsapp/template-rules";
import { LineTag } from "../line-tag";
import { sendTemplateTo } from "../contact/send-template";
import { MediaField, type UploadedMedia } from "../media-field";
import { SendLinePicker, useLineTemplates, useRecipientName } from "../send-lines";
import { TemplateButtonsPreview } from "./template-buttons";

/**
 * «Enviar ahora»: manda una plantilla a un número sin salir de la pestaña. Se
 * elige a quién (un número de WhatsApp), desde qué línea y se completan las
 * variables; el mensaje se ve como va a llegar.
 *
 * Una plantilla es de la cuenta de Meta de una línea y solo puede salir por los
 * números de esa cuenta. Por eso `options` son las líneas donde esa plantilla
 * (mismo nombre e idioma) está aprobada: casi siempre una sola, y entonces el
 * número se muestra fijo con el motivo en vez de un selector que no elige nada.
 */
export function SendNowDialog({
  template,
  options,
  onClose,
  onOpenChat,
}: {
  template: LineTemplateRow;
  /** Líneas desde las que esta plantilla se puede mandar (la propia incluida). */
  options: LineChoice[];
  onClose: () => void;
  /** Lleva al chat de ese número en la bandeja de esa línea. */
  onOpenChat: (line: string, peer: string) => void;
}) {
  const [lineKey, setLineKey] = useState(template.lineKey);
  const line = options.find((l) => l.key === lineKey) ?? options[0];
  const [number, setNumber] = useState("");
  const [values, setValues] = useState<Record<number, string>>({});
  const [media, setMedia] = useState<UploadedMedia | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<{ peer: string; line: LineChoice } | null>(null);

  // Lo que hace falta para mandarla (variables, si se puede) sale de las aprobadas de esa línea.
  const approved = useLineTemplates(line?.key);
  const sendable = approved.templates.find((t) => t.name === template.name && t.language === template.language);

  const normalized = normalizeWhatsappNumber(number);
  const valid = isPlausibleWhatsappNumber(normalized);
  // La variable 1 es el nombre del contacto del CRM con ese número, mientras nadie la escriba a mano.
  const recipientName = useRecipientName(valid ? peerKey(normalized) : null);
  const [firstTyped, setFirstTyped] = useState(false);
  const params = Array.from({ length: sendable?.variableCount ?? 0 }, (_, i) =>
    i === 0 && !firstTyped && recipientName ? recipientName : (values[i] ?? "")
  );
  const needsMedia = Boolean(sendable?.headerMedia);
  const complete = params.every((p) => p.trim().length > 0) && (!needsMedia || Boolean(media?.id));
  const preview = fillTemplate(template.body, params);

  async function send() {
    if (!line || !sendable || !valid || !complete || sending) return;
    setSending(true);
    setError(null);
    const peer = peerKey(normalized);
    const result = await sendTemplateTo(peer, sendable, params, undefined, line.key, media?.id ? { id: media.id, filename: media.filename } : undefined);
    setSending(false);
    if (result.ok) setSentTo({ peer, line });
    else setError(result.error);
  }

  if (sentTo) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Plantilla enviada</DialogTitle>
            <DialogDescription>
              Mandaste «{template.name}» a {formatWaNumber(sentTo.peer)} por {sentTo.line.label}. Si responde, la
              conversación sigue en la bandeja de esa línea.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cerrar
            </Button>
            <Button
              onClick={() => {
                onClose();
                onOpenChat(sentTo.line.key, sentTo.peer);
              }}
            >
              <MessageCircle />
              Abrir el chat
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            Enviar ahora
            <LineTag lineKey={template.lineKey} label={options.find((l) => l.key === template.lineKey)?.label ?? template.lineKey} />
          </DialogTitle>
          <DialogDescription className="font-mono">{template.name}</DialogDescription>
        </DialogHeader>

        <div className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">
          {template.headerFormat && (
            <p className="mb-2 flex items-center gap-1.5 rounded-md bg-background/60 px-2 py-1.5 text-xs text-muted-foreground">
              <FileText className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{media?.filename ?? (template.headerFormat === "DOCUMENT" ? "PDF adjunto" : "Imagen adjunta")}</span>
            </p>
          )}
          {template.header && <p className="mb-1 font-semibold">{template.header}</p>}
          {preview}
          {template.footer && <p className="mt-2 text-xs text-muted-foreground">{template.footer}</p>}
        </div>
        <TemplateButtonsPreview buttons={template.buttons} />

        <div className="space-y-1">
          <Label htmlFor="send-now-number">A quién</Label>
          <Input
            id="send-now-number"
            inputMode="tel"
            autoComplete="off"
            placeholder="11 5555-1234 o +51 987 654 321"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
          <p className={number && !valid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            {!number
              ? "Número de WhatsApp. Sin código de país se toma como argentino; para otro país empezá con +."
              : valid
                ? `Va a ${formatWaNumber(normalized)}`
                : "No parece un número de WhatsApp completo."}
          </p>
        </div>

        <div className="space-y-1">
          <Label>Desde qué número</Label>
          {options.length > 1 ? (
            <SendLinePicker lines={options} value={line?.key ?? ""} onChange={(key) => { setLineKey(key); setMedia(null); }} title="Enviar desde" />
          ) : (
            <p className="rounded-md border px-3 py-2 text-sm">
              <span className="font-medium">{line?.label}</span>
              {line?.number ? <span className="text-muted-foreground"> · {formatWaNumber(line.number)}</span> : null}
            </p>
          )}
          {options.length === 1 && (
            <p className="text-xs text-muted-foreground">
              Esta plantilla es de la cuenta de {line?.label}: Meta solo deja mandarla desde ese número.
            </p>
          )}
        </div>

        {approved.loading && !approved.error && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" /> Preparando la plantilla…
          </p>
        )}
        {sendable?.headerMedia && (
          <div className="space-y-1">
            <Label htmlFor="send-now-media">{sendable.headerMedia === "DOCUMENT" ? "PDF adjunto" : "Imagen adjunta"}</Label>
            <MediaField id="send-now-media" format={sendable.headerMedia} purpose="send" line={line?.key} value={media} onChange={setMedia} disabled={sending} />
          </div>
        )}
        {approved.error && <p className="text-sm text-destructive">{approved.error}</p>}
        {!approved.loading && !approved.error && !sendable && (
          <p className="text-sm text-destructive">Esta plantilla ya no figura entre las aprobadas de {line?.label}.</p>
        )}
        {sendable?.unsupported && (
          <p className="text-sm text-destructive">No se puede mandar desde acá: {sendable.unsupported}</p>
        )}

        {sendable && sendable.variableCount > 0 && (
          <div className="space-y-3">
            {params.map((value, i) => (
              <div key={i} className="space-y-1">
                <Label htmlFor={`send-now-var-${i}`}>Variable {`{{${i + 1}}}`}</Label>
                <Input
                  id={`send-now-var-${i}`}
                  value={value}
                  maxLength={1000}
                  onChange={(e) => {
                    if (i === 0) setFirstTyped(true);
                    setValues((prev) => ({ ...prev, [i]: e.target.value }));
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
          <Button onClick={() => void send()} disabled={!sendable || Boolean(sendable.unsupported) || !valid || !complete || sending}>
            {sending ? <Loader2 className="animate-spin" /> : <Send />}
            Enviar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
