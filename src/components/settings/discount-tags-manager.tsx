"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Plus, Trash2 } from "@/components/icons";
import { formatPct } from "@/lib/discount-tag-calc";

interface Tier {
  id: string;
  name: string;
  value: string;
  active: boolean;
  level: number | null;
  operatorCanAssign: boolean;
  _count: { contacts: number };
}

interface Draft { level: string; name: string; value: string; operatorCanAssign: boolean }

const VACIO: Draft = { level: "", name: "", value: "", operatorCanAssign: false };

const SUGERIDOS = [
  { level: 1, name: "Bronce", value: 5, operatorCanAssign: true },
  { level: 2, name: "Plata", value: 10, operatorCanAssign: true },
  { level: 3, name: "Oro", value: 15, operatorCanAssign: false },
  { level: 4, name: "Platino", value: 20, operatorCanAssign: false },
];

const toDraft = (t: Tier): Draft => ({
  level: String(t.level ?? ""),
  name: t.name,
  value: String(Number(t.value)),
  operatorCanAssign: t.operatorCanAssign,
});

/** El código interno sale del nombre, y es único. */
const codeFrom = (name: string) => name.trim().toUpperCase().slice(0, 20);

/** Los valores del formulario listos para la API, o el motivo por el que no sirven. */
function parseDraft(d: Draft) {
  const level = Number(d.level);
  const value = Number(d.value.replace(",", "."));
  if (!d.name.trim()) return { error: "Falta el nombre del escalafón" };
  if (!Number.isInteger(level) || level < 1 || level > 99) return { error: "El orden tiene que ser un número entero desde 1" };
  if (!Number.isFinite(value) || value <= 0 || value > 100) return { error: "El descuento tiene que ser mayor a 0 y hasta 100%" };
  return { data: { level, name: d.name.trim(), code: codeFrom(d.name), value, operatorCanAssign: d.operatorCanAssign } };
}

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "No se pudo guardar");
}

function DraftFields({ draft, onChange, id }: { draft: Draft; onChange: (d: Draft) => void; id: string }) {
  return (
    <>
      <Input aria-label="Orden" inputMode="numeric" placeholder="Orden" className="w-20" value={draft.level} onChange={(e) => onChange({ ...draft, level: e.target.value })} />
      <Input aria-label="Nombre" placeholder="Nombre (ej. Oro)" maxLength={20} className="min-w-[8rem] flex-1" value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
      <div className="flex items-center gap-1">
        <Input aria-label="Descuento en porcentaje" inputMode="decimal" placeholder="15" className="w-20" value={draft.value} onChange={(e) => onChange({ ...draft, value: e.target.value })} />
        <span className="text-sm text-muted-foreground">%</span>
      </div>
      <label htmlFor={`op-${id}`} className="flex items-center gap-2 text-sm">
        <input id={`op-${id}`} type="checkbox" className="h-4 w-4" checked={draft.operatorCanAssign} onChange={(e) => onChange({ ...draft, operatorCanAssign: e.target.checked })} />
        Lo asigna un operador
      </label>
    </>
  );
}

/**
 * Escalafones de descuento (/settings, SUPERADMIN).
 *
 * Son las etiquetas de descuento con `level`. Las de antes de diciembre 2026 no
 * se listan: ya no se asignan y quedan solo para que las ventas viejas expliquen
 * su precio. Editar un porcentaje no toca las ventas ya hechas.
 */
export function DiscountTagsManager() {
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [loading, setLoading] = useState(true);
  const [edits, setEdits] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nuevo, setNuevo] = useState<Draft>(VACIO);
  const [pendingDelete, setPendingDelete] = useState<Tier | null>(null);
  const [limit, setLimit] = useState("");
  const [savedLimit, setSavedLimit] = useState("");

  async function load() {
    try {
      const [tags, lim] = await Promise.all([
        fetch("/api/discount-tags").then((r) => (r.ok ? r.json() : [])),
        fetch("/api/discount-tags/operator-limit").then((r) => (r.ok ? r.json() : null)),
      ]);
      setTiers((tags as Tier[]).filter((t) => t.level !== null));
      if (lim) {
        setLimit(String(lim.pct));
        setSavedLimit(String(lim.pct));
      }
    } catch {
      setError("No se pudieron cargar los escalafones");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  /** Corre la acción, relee la lista y muestra el error si lo hubo. */
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar");
    }
    await load();
    setBusy(false);
  }

  function create() {
    const { data, error: invalido } = parseDraft(nuevo);
    if (!data) return setError(invalido ?? "");
    run(async () => {
      await send("/api/discount-tags", "POST", data);
      setNuevo(VACIO);
    });
  }

  function save(t: Tier) {
    const { data, error: invalido } = parseDraft(edits[t.id]);
    if (!data) return setError(invalido ?? "");
    run(async () => {
      await send(`/api/discount-tags/${t.id}`, "PATCH", data);
      setEdits((e) => { const n = { ...e }; delete n[t.id]; return n; });
    });
  }

  function seed() {
    run(async () => {
      for (const s of SUGERIDOS) await send("/api/discount-tags", "POST", { ...s, code: codeFrom(s.name) });
    });
  }

  function saveLimit() {
    const pct = Number(limit.replace(",", "."));
    if (!limit.trim() || !Number.isFinite(pct) || pct < 0 || pct > 100) return setError("El tope tiene que estar entre 0 y 100%");
    run(() => send("/api/discount-tags/operator-limit", "PUT", { pct }));
  }

  const enUso = pendingDelete?._count.contacts ?? 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Escalafones de descuento</CardTitle>
        <CardDescription>
          El descuento de cada cliente según su escalafón, que se elige en su ficha. Se aplica solo en las
          ventas y presupuestos nuevos, y no se acumula con el precio promocional: se usa el que más le
          convenga al cliente. No tiene relación con el escalafón de crédito.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p className="text-sm text-destructive">{error}</p>}

        {loading ? (
          <p className="py-4 text-center text-sm text-muted-foreground">Cargando...</p>
        ) : tiers.length === 0 ? (
          <div className="rounded-md border border-dashed p-4 text-center text-sm">
            <p className="text-muted-foreground">Todavía no hay escalafones cargados.</p>
            <Button className="mt-3 h-auto whitespace-normal" variant="outline" onClick={seed} disabled={busy}>
              Cargar los 4 sugeridos: {SUGERIDOS.map((s) => `${s.name} ${s.value}%`).join(", ")}
            </Button>
          </div>
        ) : (
          <ul className="divide-y">
            {tiers.map((t) => {
              const d = edits[t.id] ?? toDraft(t);
              const dirty = JSON.stringify(d) !== JSON.stringify(toDraft(t));
              return (
                <li key={t.id} className={`flex flex-wrap items-center gap-x-3 gap-y-2 py-3 ${t.active ? "" : "opacity-60"}`}>
                  <DraftFields id={t.id} draft={d} onChange={(n) => setEdits((e) => ({ ...e, [t.id]: n }))} />
                  <span className="text-sm text-muted-foreground">
                    {t._count.contacts} {t._count.contacts === 1 ? "cliente" : "clientes"}
                  </span>
                  <div className="ml-auto flex items-center gap-2">
                    {!t.active && <Badge variant="outline">Desactivado</Badge>}
                    {dirty ? (
                      <Button size="sm" onClick={() => save(t)} disabled={busy}>Guardar</Button>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => send(`/api/discount-tags/${t.id}`, "PATCH", { active: !t.active }))}>
                        {t.active ? "Desactivar" : "Activar"}
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" aria-label={`Borrar el escalafón ${t.name}`} onClick={() => { setError(""); setPendingDelete(t); }}>
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-4">
          <DraftFields id="nuevo" draft={nuevo} onChange={setNuevo} />
          <Button onClick={create} disabled={busy}><Plus className="mr-2 h-4 w-4" />Agregar</Button>
        </div>

        <p className="text-xs text-muted-foreground">
          Cambiar un porcentaje vale para las próximas ventas; las ya hechas no se tocan. Los escalafones sin
          el tilde «Lo asigna un operador» solo los puede poner o quitar un administrador.
        </p>

        <div className="space-y-2 border-t pt-4">
          <Label htmlFor="operatorLimit">Descuento a mano máximo de un operador en el POS</Label>
          <div className="flex items-center gap-2">
            <Input id="operatorLimit" inputMode="decimal" className="w-20" value={limit} onChange={(e) => setLimit(e.target.value)} />
            <span className="text-sm text-muted-foreground">%</span>
            {limit !== savedLimit && <Button size="sm" onClick={saveLimit} disabled={busy}>Guardar</Button>}
          </div>
          <p className="text-xs text-muted-foreground">
            Se suma al escalafón del cliente. Con 0, el operador no puede descontar a mano. Los
            administradores no tienen tope.
          </p>
        </div>
      </CardContent>

      <Dialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Borrar el escalafón {pendingDelete?.name}?</DialogTitle>
            <DialogDescription>
              {pendingDelete && enUso > 0
                ? `${enUso === 1 ? "1 cliente lo tiene" : `${enUso} clientes lo tienen`} (${formatPct(Number(pendingDelete.value))}): en la próxima compra se paga precio de lista. Si solo querés dejar de usarlo, desactivalo y se conserva la asignación.`
                : "Ningún cliente lo tiene, así que borrarlo no cambia ningún precio."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingDelete(null)} disabled={busy}>Cancelar</Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                const t = pendingDelete!;
                setPendingDelete(null);
                run(() => send(`/api/discount-tags/${t.id}?force=true`, "DELETE"));
              }}
            >
              Borrar escalafón
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
