"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Ruler } from "@/components/icons";

export interface RolloAbierto {
  id: string;
  fullRollCode: string;
  lengthM: number | null;
  quedanM: number;
  cortes: number;
}
interface RolloCerrado { id: string; fullRollCode: string; ubicacion: string | null }

/**
 * Venta por metro en la ficha del producto: los rollos abiertos con lo que les
 * queda, y el botón para abrir uno nuevo o cerrar uno (src/lib/rollo-cortes.ts).
 */
export function MeterRollsCard({ productId, onChange }: { productId: string; onChange?: () => void }) {
  const [abiertos, setAbiertos] = useState<RolloAbierto[]>([]);
  const [cerrados, setCerrados] = useState<RolloCerrado[]>([]);
  const [elegido, setElegido] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");

  async function cargar() {
    const res = await fetch(`/api/products/${productId}/open-rolls`);
    if (!res.ok) return;
    const d = await res.json();
    setAbiertos(d.abiertos);
    setCerrados(d.cerrados);
    setElegido((e) => e || d.cerrados[0]?.id || "");
  }

  useEffect(() => {
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId]);

  async function accion(action: "open" | "close", rollId: string, codigo: string) {
    if (action === "open" && !confirm(`¿Abrir el rollo ${codigo}? Sale del stock de rollos enteros y ya no se puede vender cerrado.`)) return;
    if (action === "close" && !confirm(`¿Cerrar el rollo ${codigo}? Lo que le queda se da de baja como merma.`)) return;
    setOcupado(true);
    setError("");
    try {
      const res = await fetch(`/api/products/${productId}/open-rolls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, rollId }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "No se pudo");
      setElegido("");
      await cargar();
      onChange?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><Ruler size={18} className="text-primary" /> Venta por metro</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {abiertos.length === 0 ? (
          <p className="text-muted-foreground">No hay rollos abiertos. Abrí uno para vender por metro.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {abiertos.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  <span className="font-mono">{r.fullRollCode}</span>
                  <span className="ml-2 font-semibold tabular-nums">quedan {r.quedanM} m</span>
                  <span className="ml-1 text-muted-foreground">de {r.lengthM} m · {r.cortes} corte{r.cortes === 1 ? "" : "s"}</span>
                </span>
                <Button variant="ghost" size="sm" disabled={ocupado} onClick={() => accion("close", r.id, r.fullRollCode)}>
                  Cerrar rollo
                </Button>
              </li>
            ))}
          </ul>
        )}
        {cerrados.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Rollo entero para abrir"
              className="h-9 rounded-md border border-border bg-background px-2"
              value={elegido}
              onChange={(e) => setElegido(e.target.value)}
            >
              {cerrados.map((r) => (
                <option key={r.id} value={r.id}>{r.fullRollCode}{r.ubicacion ? ` · ${r.ubicacion}` : ""}</option>
              ))}
            </select>
            <Button
              variant="outline"
              size="sm"
              disabled={ocupado || !elegido}
              onClick={() => accion("open", elegido, cerrados.find((r) => r.id === elegido)?.fullRollCode ?? "")}
            >
              Abrir rollo
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground">No hay rollos enteros con garantía en stock para abrir.</p>
        )}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
