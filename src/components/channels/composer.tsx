"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Bot, Loader2, Send } from "@/components/icons";
import { cn } from "@/lib/utils";
import { encodeMentions, type MentionPick } from "@/lib/channels/mentions";
import { MAX_MESSAGE_LENGTH } from "@/lib/channels/limits";
import { fold, initials, type TeamUser } from "./api";

/** Lo que se está escribiendo después de una @ (al principio o tras un espacio), hasta el cursor. */
function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\p{L}\p{N}]*(?: [\p{L}\p{N}]*)?)$/u.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

/**
 * La caja de texto de una conversación. Enter manda y Shift+Enter baja de línea.
 * Al escribir @ aparece la lista de personas que pueden leer la conversación
 * (y los agentes sumados, con `role: "AGENT"`);
 * flechas y Enter (o Tab) eligen. Lo elegido se manda como <@id>.
 *
 * Se usa también para editar un mensaje: `initial` trae el texto y las personas
 * ya mencionadas, y `onCancel` muestra el botón de cancelar.
 */
export function Composer({
  candidates,
  placeholder,
  disabled,
  initial,
  submitLabel = "Enviar",
  autoFocus,
  onSubmit,
  onCancel,
}: {
  candidates: TeamUser[];
  placeholder: string;
  disabled?: boolean;
  initial?: { text: string; picks: MentionPick[] };
  submitLabel?: string;
  autoFocus?: boolean;
  /** Devuelve true si salió bien: recién ahí se vacía la caja. */
  onSubmit: (content: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial?.text ?? "");
  const [picks, setPicks] = useState<MentionPick[]>(initial?.picks ?? []);
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  // Al editar, el cursor arranca al final del texto y no al principio.
  useEffect(() => {
    const el = box.current;
    if (!autoFocus || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    // Solo al montar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mq = mentionQuery(text, caret);
  const options = useMemo(() => {
    if (!mq) return [];
    const q = fold(mq.query);
    return candidates
      .filter((u) => !q || fold(u.name).split(/\s+/).some((w) => w.startsWith(q)) || fold(u.name).startsWith(q))
      .slice(0, 6);
  }, [mq, candidates]);
  const open = Boolean(mq) && options.length > 0 && dismissedAt !== mq?.start;
  const current = Math.min(active, Math.max(0, options.length - 1));

  const choose = (u: TeamUser) => {
    if (!mq) return;
    const next = `${text.slice(0, mq.start)}@${u.name} ${text.slice(caret)}`;
    const pos = mq.start + u.name.length + 2;
    setText(next);
    setPicks((p) => (p.some((x) => x.id === u.id) ? p : [...p, { id: u.id, name: u.name }]));
    setActive(0);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || sending || disabled) return;
    setSending(true);
    const ok = await onSubmit(encodeMentions(value, picks));
    setSending(false);
    if (ok && !onCancel) {
      setText("");
      setPicks([]);
      setCaret(0);
    }
  };

  const tooLong = text.length > MAX_MESSAGE_LENGTH;

  return (
    <div className="relative">
      {open && (
        <ul
          role="listbox"
          aria-label="Mencionar a"
          className="absolute bottom-full left-0 z-20 mb-1 w-full max-w-xs overflow-hidden rounded-md border bg-popover py-1 shadow-md"
        >
          {options.map((u, i) => (
            <li key={u.id} role="option" aria-selected={i === current}>
              <button
                type="button"
                // mousedown y no click: con click el textarea pierde el foco antes.
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(u);
                }}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-2 text-left text-sm",
                  i === current ? "bg-muted" : "hover:bg-muted/60"
                )}
              >
                {u.role === "AGENT" ? (
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-icon-chip">
                    <Bot className="size-3.5 text-primary" />
                  </span>
                ) : (
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary">
                    {initials(u.name)}
                  </span>
                )}
                <span className="truncate">{u.name}</span>
                {u.role === "AGENT" && <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground">agente</span>}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-end gap-2">
        <Textarea
          ref={box}
          value={text}
          autoFocus={autoFocus}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setActive(0);
            setDismissedAt(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={(e) => {
            if (open) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((current + 1) % options.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((current - 1 + options.length) % options.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                choose(options[current]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedAt(mq?.start ?? null);
                return;
              }
            }
            if (e.key === "Escape" && onCancel) {
              e.preventDefault();
              onCancel();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder={placeholder}
          rows={1}
          className="max-h-40 min-h-10 resize-none"
          disabled={disabled || sending}
          aria-label={placeholder}
        />
        {onCancel && (
          <Button variant="outline" onClick={onCancel} disabled={sending}>
            Cancelar
          </Button>
        )}
        <Button
          onClick={() => void submit()}
          disabled={!text.trim() || sending || disabled || tooLong}
          aria-label={submitLabel}
        >
          {sending ? <Loader2 className="animate-spin" /> : onCancel ? "Guardar" : <Send />}
        </Button>
      </div>
      {tooLong && (
        <p className="mt-1 text-xs text-destructive">
          Máximo {MAX_MESSAGE_LENGTH} caracteres ({text.length} ahora).
        </p>
      )}
    </div>
  );
}
