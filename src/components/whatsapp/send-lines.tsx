"use client";

import { useEffect, useState } from "react";
import type { LineChoice } from "@/lib/whatsapp/lines";
import { withLine } from "@/lib/whatsapp/line-url";
import type { InboxTemplate } from "@/lib/whatsapp/templates";
import { LineSwitcher } from "./line-switcher";

/**
 * Las líneas que puede usar quien mira, para elegir desde cuál mandar. `null`
 * mientras carga; `[]` si no se pudo saber, y entonces se manda sin línea y
 * decide el servidor.
 */
export function useSendLines(): LineChoice[] | null {
  const [lines, setLines] = useState<LineChoice[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/whatsapp/lines?for=templates", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data = (await res.json()) as { lines?: LineChoice[] };
        if (!cancelled) setLines(data.lines ?? []);
      })
      .catch(() => !cancelled && setLines([]));
    return () => {
      cancelled = true;
    };
  }, []);

  return lines;
}

/**
 * Las plantillas aprobadas de una línea. Con `enabled` en falso no pide nada
 * (todavía no se sabe qué línea es, o no hacen falta).
 */
export function useLineTemplates(line: string | undefined, enabled = true) {
  const [result, setResult] = useState<{ line?: string; templates: InboxTemplate[]; error: string | null } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch(withLine("/api/whatsapp/templates", line), { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "No se pudieron cargar las plantillas");
        if (!cancelled) setResult({ line, templates: data.templates ?? [], error: null });
      })
      .catch((e) => !cancelled && setResult({ line, templates: [], error: e instanceof Error ? e.message : "Error" }));
    return () => {
      cancelled = true;
    };
  }, [line, enabled]);

  // Lo que llegó para otra línea no cuenta: al cambiar se ve "cargando", no las plantillas de la anterior.
  const current = enabled && result && result.line === line ? result : null;
  return { templates: current?.templates ?? [], loading: !current, error: current?.error ?? null };
}

/** El selector "Enviar desde". No se muestra si hay una sola línea. */
export function SendLinePicker({
  lines,
  value,
  onChange,
  title = "Enviar desde:",
}: {
  lines: LineChoice[];
  value: string;
  onChange: (key: string) => void;
  title?: string;
}) {
  if (lines.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{title}</span>
      <LineSwitcher
        label={title}
        lines={lines.map((l) => ({ key: l.key, label: l.label, awaiting: 0 }))}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * El nombre del contacto del CRM al que se le va a mandar una plantilla, para
 * completar su primera variable («Hola {{1}}»). `null` mientras carga o si no hay
 * ficha ni nombre de perfil; sin número (todavía no escrito) no consulta nada.
 */
export function useRecipientName(peer: string | null | undefined, contactId?: string): string | null {
  const [found, setFound] = useState<{ key: string; name: string | null } | null>(null);
  const key = peer ? `${peer}|${contactId ?? ""}` : null;

  useEffect(() => {
    if (!peer || !key) return;
    let cancelled = false;
    const query = contactId ? `?contactId=${encodeURIComponent(contactId)}` : "";
    fetch(`/api/whatsapp/peers/${encodeURIComponent(peer)}/name${query}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { name: null }))
      .catch(() => ({ name: null }))
      .then((data) => !cancelled && setFound({ key, name: typeof data.name === "string" ? data.name : null }));
    return () => {
      cancelled = true;
    };
  }, [peer, contactId, key]);

  return key && found?.key === key ? found.name : null;
}
