"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Loader2, Paperclip, Plus, RefreshCw, Send, Trash2 } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { LineChoice } from "@/lib/whatsapp/lines";
import { withLine } from "@/lib/whatsapp/line-url";
import type { LineTemplateRow, TemplateState } from "@/lib/whatsapp/template-rules";
import { LineTag } from "../line-tag";
import { NewTemplateDialog } from "./new-template-dialog";
import { SendNowDialog } from "./send-now-dialog";
import { TemplateButtonsPreview } from "./template-buttons";

const HEADER_FORMAT_LABEL: Record<string, string> = {
  DOCUMENT: "Lleva un PDF adjunto",
  IMAGE: "Lleva una imagen",
  VIDEO: "Lleva un video",
};

const STATE: Record<TemplateState, { label: string; className: string }> = {
  approved: { label: "Aprobada", className: "border-green-500/30 bg-green-500/10 text-green-600" },
  pending: { label: "En revisión", className: "border-amber-500/30 bg-amber-500/10 text-amber-600" },
  rejected: { label: "Rechazada", className: "border-red-500/30 bg-red-500/10 text-red-600" },
  paused: { label: "Pausada", className: "border-border bg-muted text-muted-foreground" },
};

const CATEGORY: Record<string, string> = {
  UTILITY: "Utilidad",
  MARKETING: "Marketing",
  AUTHENTICATION: "Autenticación",
};

const FILTERS: { value: TemplateState | "all"; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "approved", label: "Aprobadas" },
  { value: "pending", label: "En revisión" },
  { value: "rejected", label: "Rechazadas" },
  { value: "paused", label: "Pausadas" },
];

/** Los motivos de rechazo de Meta, en castellano. */
const REJECTION: Record<string, string> = {
  INVALID_FORMAT: "Formato inválido (variables, saltos de línea o largo).",
  ABUSIVE_CONTENT: "Contenido que Meta considera abusivo.",
  TAG_CONTENT_MISMATCH: "La categoría no coincide con el contenido.",
  SCAM: "Meta lo consideró posible estafa.",
};

/**
 * Las plantillas de todas las líneas de quien mira, juntas y con su estado, y el
 * alta de nuevas. Cada una lleva una etiqueta de color con la línea (la cuenta de
 * Meta) a la que pertenece, y un botón «Enviar ahora».
 *
 * El estado cambia del lado de Meta (revisión), así que se vuelve a pedir cada
 * minuto mientras la pestaña está a la vista.
 */
export function TemplatesTab({ onOpenChat }: { onOpenChat: (line: string, peer: string) => void }) {
  const [rows, setRows] = useState<LineTemplateRow[] | null>(null);
  const [lines, setLines] = useState<LineChoice[]>([]);
  const [failed, setFailed] = useState<{ line: string; label: string }[]>([]);
  const [configured, setConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<TemplateState | "all">("all");
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<LineTemplateRow | null>(null);
  const [sending, setSending] = useState<LineTemplateRow | null>(null);

  const load = useCallback(async (force: boolean) => {
    setRefreshing(true);
    try {
      const res = await fetch(withLine(`/api/whatsapp/templates?all=1${force ? "&refresh=1" : ""}`, "all"), { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "No se pudieron cargar las plantillas");
      setRows(data.templates ?? []);
      setLines(data.lines ?? []);
      setFailed(data.failed ?? []);
      setConfigured(data.configured !== false);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(true);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, 60_000);
    return () => clearInterval(id);
  }, [load]);

  const labelOf = (key: string) => lines.find((l) => l.key === key)?.label ?? key;
  // Desde qué líneas puede salir una plantilla: donde está aprobada con ese nombre e idioma.
  const optionsFor = (t: LineTemplateRow): LineChoice[] =>
    lines.filter((l) =>
      (rows ?? []).some((r) => r.lineKey === l.key && r.name === t.name && r.language === t.language && r.state === "approved")
    );
  const sameTemplate = (a: LineTemplateRow, b: LineTemplateRow) =>
    a.lineKey === b.lineKey && a.name === b.name && a.language === b.language;

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows?.length ?? 0 };
    for (const r of rows ?? []) c[r.state] = (c[r.state] ?? 0) + 1;
    return c;
  }, [rows]);

  const visible = (rows ?? []).filter((r) => filter === "all" || r.state === filter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <Button
              key={f.value}
              size="sm"
              variant={filter === f.value ? "default" : "outline"}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
              <span className="text-xs opacity-70">{counts[f.value] ?? 0}</span>
            </Button>
          ))}
        </div>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void load(true)} disabled={refreshing}>
            {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Actualizar
          </Button>
          <Button size="sm" onClick={() => setCreating(true)} disabled={!configured}>
            <Plus />
            Nueva plantilla
          </Button>
        </div>
      </div>

      {notice && (
        <p className="rounded-md border border-green-500/30 bg-green-500/10 px-3 py-2 text-sm text-green-700 dark:text-green-400">
          {notice}
        </p>
      )}
      {!configured && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          WhatsApp (Cloud API) no está configurado en este entorno.
        </p>
      )}
      {failed.length > 0 && (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
          No se pudieron cargar las plantillas de {failed.map((f) => f.label).join(" ni de ")}: Meta no respondió. Las
          demás se muestran igual.
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!rows && !error && (
        <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="animate-spin" /> Cargando…
        </p>
      )}
      {rows && visible.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {rows.length === 0 ? "Todavía no hay plantillas." : "Ninguna plantilla con ese estado."}
        </p>
      )}

      <ul className="grid gap-3 lg:grid-cols-2">
        {visible.map((t) => (
          <li key={`${t.lineKey}|${t.name}|${t.language}`} className="flex flex-col rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 truncate font-mono text-sm font-medium">{t.name}</p>
              {lines.length > 1 && <LineTag lineKey={t.lineKey} label={labelOf(t.lineKey)} />}
              <Badge variant="outline" className={cn("ml-auto shrink-0", STATE[t.state].className)}>
                {STATE[t.state].label}
              </Badge>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setDeleting(t)}
                title="Borrar plantilla"
                aria-label={`Borrar la plantilla ${t.name} (${t.language})`}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t.language} · {CATEGORY[t.category] ?? t.category}
              {t.status !== "APPROVED" && t.status !== "PENDING" && t.state !== "rejected" ? ` · ${t.status}` : ""}
              {t.systemUse ? " · La usan los avisos automáticos" : ""}
            </p>
            <div className="mt-3 whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm">
              {t.headerFormat && (
                <p className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Paperclip className="size-3.5 shrink-0" aria-hidden />
                  {HEADER_FORMAT_LABEL[t.headerFormat] ?? "Lleva un archivo adjunto"}
                </p>
              )}
              {t.header && <p className="mb-1 font-semibold">{t.header}</p>}
              {t.body}
              {t.footer && <p className="mt-2 text-xs text-muted-foreground">{t.footer}</p>}
            </div>
            <TemplateButtonsPreview buttons={t.buttons} className="mt-1" />
            {t.state === "rejected" && (
              <p className="mt-2 text-xs text-red-600">
                {t.rejectedReason ? (REJECTION[t.rejectedReason] ?? t.rejectedReason) : "Meta la rechazó sin indicar el motivo."}{" "}
                Creá una nueva con los cambios.
              </p>
            )}
            <div className="mt-3 flex justify-end">
              <Button
                size="sm"
                onClick={() => setSending(t)}
                disabled={t.state !== "approved"}
                title={t.state === "approved" ? undefined : "Solo se pueden enviar las plantillas aprobadas"}
              >
                <Send />
                Enviar ahora
              </Button>
            </div>
          </li>
        ))}
      </ul>

      {deleting && (
        <DeleteTemplateDialog
          template={deleting}
          line={deleting.lineKey}
          lineLabel={lines.length > 1 ? labelOf(deleting.lineKey) : undefined}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            const gone = deleting;
            setDeleting(null);
            setRows((prev) => prev?.filter((r) => !sameTemplate(r, gone)) ?? prev);
            setNotice(`Plantilla «${gone.name}» (${gone.language}) borrada. Ya no aparece en los filtros de las listas.`);
            void load(true);
          }}
        />
      )}

      {sending && (
        <SendNowDialog
          template={sending}
          options={optionsFor(sending)}
          onClose={() => setSending(null)}
          onOpenChat={onOpenChat}
        />
      )}

      {creating && (
        <NewTemplateDialog
          lines={lines}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            setNotice("Plantilla enviada a revisión de Meta. Aparece como «En revisión» hasta que la aprueben.");
            void load(true);
          }}
        />
      )}
    </div>
  );
}

/** Confirmación del borrado: es en Meta y no se puede deshacer. */
function DeleteTemplateDialog({
  template,
  line,
  lineLabel,
  onClose,
  onDeleted,
}: {
  template: LineTemplateRow;
  line?: string;
  /** La cuenta de la que se borra, solo si quien borra tiene más de una. */
  lineLabel?: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Las de avisos automáticos piden escribir el nombre: borrarlas corta un envío del CRM.
  const [typed, setTyped] = useState("");
  const system = Boolean(template.systemUse);
  const canConfirm = !system || typed.trim() === template.name;

  async function confirm() {
    if (!canConfirm) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(withLine("/api/whatsapp/templates", line), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: template.name,
          language: template.language,
          ...(template.id ? { id: template.id } : {}),
          ...(system ? { confirmSystem: true } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "No se pudo borrar la plantilla");
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>¿Borrar la plantilla?</DialogTitle>
          <DialogDescription>
            <span className="font-mono">{template.name}</span> ({template.language}) se borra de Meta{lineLabel ? ` (cuenta de ${lineLabel})` : ""} y deja de
            aparecer en los filtros de Leads. No se puede deshacer, y Meta no deja crear otra con el mismo nombre
            durante 30 días. Los envíos que ya se hicieron siguen en el historial de cada ficha.
          </DialogDescription>
        </DialogHeader>
        {system && (
          <div className="space-y-2">
            <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              El CRM la usa para {template.systemUse}. Si la borrás, eso deja de salir sin aviso hasta que se cree
              otra y se configure en el sistema.
            </p>
            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">
                Para confirmar, escribí <span className="font-mono text-foreground">{template.name}</span>
              </span>
              <Input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void confirm(); }}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
            </label>
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button variant="destructive" onClick={() => void confirm()} disabled={busy || !canConfirm}>
            {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
            Borrar plantilla
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
