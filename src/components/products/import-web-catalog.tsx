"use client";

import { useState } from "react";
import Link from "next/link";
import { Globe, Loader2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

interface Preview {
  catalogGeneratedAt: string | null;
  totalInWeb: number;
  upToDate: string[];
  toUpdate: { sku: string; name: string; fields: string[]; publish: boolean }[];
  missing: { sku: string; name: string; category: string }[];
}

const CATEGORY_LABEL: Record<string, string> = { AUTOMOTIVE: "Automotriz", ARCHITECTURAL: "Arquitectura" };

/**
 * «Cargar ficha de la planilla»: pasa a los productos del CRM los datos técnicos
 * que kristallfilm.com mostraba desde la planilla de Drive, y crea los que faltan
 * (inactivos y sin precio). Ver src/lib/web-catalog-import.ts. Primero muestra
 * qué va a hacer; nada se escribe hasta confirmar.
 */
export function ImportWebCatalog({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ created: number; updated: number } | null>(null);

  async function openDialog() {
    setOpen(true);
    setPreview(null);
    setError("");
    setResult(null);
    setLoading(true);
    try {
      const res = await fetch("/api/products/import-web", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) setError(data.error || "No se pudo leer la planilla");
      else setPreview(data);
    } catch {
      setError("No se pudo leer la planilla");
    } finally {
      setLoading(false);
    }
  }

  async function runImport() {
    setImporting(true);
    setError("");
    try {
      const res = await fetch("/api/products/import-web", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "No se pudo importar");
        return;
      }
      setResult({ created: data.created.length, updated: data.updated.length });
      onImported();
    } catch {
      setError("No se pudo importar");
    } finally {
      setImporting(false);
    }
  }

  const pending = preview ? preview.toUpdate.length + preview.missing.length : 0;

  return (
    <>
      <Button variant="outline" onClick={openDialog} className="gap-2">
        <Globe size={16} />
        <span className="hidden sm:inline">Ficha web desde la planilla</span>
        <span className="sm:hidden">Ficha web</span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Cargar la ficha web desde la planilla</DialogTitle>
            <DialogDescription>
              kristallfilm.com ahora arma su catálogo desde el CRM. Esto pasa a cada producto los datos técnicos
              (línea, VLT, UVR, IR, espesor, garantía) que la web mostraba desde la planilla de Drive, y lo deja
              publicado. Solo completa campos vacíos: no pisa nada cargado a mano. Los que faltan se crean con
              stock 0, precio 0 e <strong>inactivos</strong>.
            </DialogDescription>
          </DialogHeader>

          {loading && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 size={16} className="animate-spin" /> Comparando con la planilla…
            </div>
          )}

          {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

          {result ? (
            <div className="space-y-2 py-2 text-sm">
              <p>
                {result.created + result.updated === 0
                  ? "No hizo falta cambiar nada: alguien lo cargó mientras tanto."
                  : `Se completó la ficha de ${result.updated} producto${result.updated === 1 ? "" : "s"}` +
                    (result.created ? ` y se crearon ${result.created}, inactivos y sin precio.` : ".")}
              </p>
              {result.created > 0 && (
                <Link href="/products/deactivated" className="text-primary underline">
                  Ver los creados en productos dados de baja
                </Link>
              )}
            </div>
          ) : preview && (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                La planilla tiene {preview.totalInWeb} productos: {preview.upToDate.length} ya están completos,{" "}
                {preview.toUpdate.length} se completan y {preview.missing.length} se crean.
              </p>
              {pending === 0 ? (
                <p className="font-medium">El CRM ya tiene la ficha de todos los productos de la planilla.</p>
              ) : (
                <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
                  {preview.toUpdate.map((m) => (
                    <li key={m.sku} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0 truncate">{m.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        <span className="font-mono">{m.sku}</span> · {m.fields.length ? m.fields.join(", ") : "—"}
                        {m.publish && " · publicar"}
                      </span>
                    </li>
                  ))}
                  {preview.missing.map((m) => (
                    <li key={m.sku} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0 truncate">{m.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        <span className="font-mono">{m.sku}</span> · nuevo, {CATEGORY_LABEL[m.category] ?? m.category}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {result ? "Cerrar" : "Cancelar"}
            </Button>
            {!result && preview && pending > 0 && (
              <Button onClick={runImport} disabled={importing} className="gap-2">
                {importing && <Loader2 size={16} className="animate-spin" />}
                Cargar {pending} producto{pending === 1 ? "" : "s"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
