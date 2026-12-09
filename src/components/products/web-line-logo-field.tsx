"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CheckCircle2, ImagePlus, Loader2, Trash2 } from "@/components/icons";
import { LOGO_MAX_BYTES, lineSlug } from "@/lib/web-line-logo";

type Preview =
  | { state: "loading" }
  | { state: "none" }
  | { state: "linked"; url: string; source: "crm" | "web" };

/**
 * Logo de la línea, dentro de «Publicar en kristallfilm.com» del modal de
 * producto (ver src/lib/web-line-logo.ts).
 *
 * El logo es de toda la línea, no del producto: se guarda apenas se sube, sin
 * esperar al botón Guardar. Si el CRM no tiene uno pero la web ya usa un
 * archivo fijo para esa línea, se muestra ese como vinculado.
 */
export function WebLineLogoField({ lineName }: { lineName: string }) {
  const name = lineName.trim();
  const slug = lineSlug(name);
  const [preview, setPreview] = useState<Preview>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  // Mientras se escribe una línea nueva, se espera a que deje de tipear.
  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    const timer = setTimeout(async () => {
      setPreview({ state: "loading" });
      try {
        const res = await fetch(`/api/products/web-lines/${slug}/logo`, { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) { setPreview({ state: "none" }); return; }
        const source = res.headers.get("X-Logo-Source") === "web" ? "web" : "crm";
        objectUrl = URL.createObjectURL(await res.blob());
        if (!cancelled) setPreview({ state: "linked", url: objectUrl, source });
      } catch {
        if (!cancelled) setPreview({ state: "none" });
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [slug, reload]);

  if (!slug) return null;

  async function upload(file: File) {
    setError("");
    if (file.size > LOGO_MAX_BYTES) {
      setError(`El logo pesa ${Math.round(file.size / 1024)} KB; el máximo es ${LOGO_MAX_BYTES / 1024} KB.`);
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
        reader.readAsDataURL(file);
      });
      const res = await fetch(`/api/products/web-lines/${slug}/logo`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, dataUrl }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "No se pudo subir el logo.");
      }
      setReload((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo subir el logo.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(`¿Quitar el logo de la línea «${name}»? La web vuelve al logo que tenga en su código, o queda sin logo.`)) return;
    setError("");
    setBusy(true);
    try {
      const res = await fetch(`/api/products/web-lines/${slug}/logo`, { method: "DELETE" });
      if (!res.ok) throw new Error("No se pudo quitar el logo.");
      setReload((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo quitar el logo.");
    } finally {
      setBusy(false);
    }
  }

  const linked = preview.state === "linked";

  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium">Logo de la línea «{name}»</p>
      <div className="flex items-center gap-3">
        {/* Igual que en la web: blanco sobre fondo oscuro. */}
        <div className="flex h-12 w-32 shrink-0 items-center justify-center rounded-md bg-neutral-900 px-2">
          {preview.state === "loading" ? (
            <Loader2 size={16} className="animate-spin text-neutral-400" />
          ) : linked ? (
            // eslint-disable-next-line @next/next/no-img-element -- blob local, no pasa por el optimizador
            <img src={preview.url} alt={`Logo ${name}`} className="max-h-8 max-w-full object-contain brightness-0 invert" />
          ) : (
            <span className="text-[11px] text-neutral-400">Sin logo</span>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          {linked ? (
            <p className="flex items-center gap-1 text-xs text-green-700 dark:text-green-400">
              <CheckCircle2 size={13} className="shrink-0" />
              {preview.source === "crm" ? "Vinculado: lo muestra la web." : "Vinculado: es el logo que la web ya tiene."}
            </p>
          ) : preview.state === "none" ? (
            <p className="text-xs text-muted-foreground">Sin logo: la web muestra la línea sin logo.</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy || preview.state === "loading"} onClick={() => fileRef.current?.click()}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
              {linked ? "Reemplazar" : "Subir logo"}
            </Button>
            {linked && preview.source === "crm" && (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={remove}>
                <Trash2 size={13} /> Quitar
              </Button>
            )}
          </div>
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".svg,image/svg+xml,.png,image/png"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          SVG o PNG con fondo transparente, hasta {LOGO_MAX_BYTES / 1024} KB. Es de toda la línea y se guarda al subirlo, sin esperar a Guardar.
        </p>
      )}
    </div>
  );
}
