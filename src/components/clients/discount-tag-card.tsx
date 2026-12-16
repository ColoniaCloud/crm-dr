"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Tag } from "@/components/icons";
import { describeTag, formatPct } from "@/lib/discount-tag-calc";

interface Tier {
  id: string;
  code: string;
  name: string;
  type: string;
  value: string;
  active: boolean;
  /** Null = etiqueta de antes de los escalafones. */
  level: number | null;
  operatorCanAssign: boolean;
}

/**
 * Escalafón de descuento del cliente: el porcentaje que se le aplica solo en cada
 * venta y presupuesto nuevos.
 *
 * Lo asigna cualquier usuario, pero un OPERATOR solo entre los que tienen
 * `operatorCanAssign`. Acá se muestran deshabilitados; quien lo hace cumplir es el
 * servidor (src/lib/discount-tier.ts). El descuento tampoco se calcula acá
 * (src/lib/discount-tags.ts), así que también vale para las ventas del POS.
 */
export function DiscountTagCard({
  clientId, discountTag, isAdmin, onChanged,
}: {
  clientId: string;
  discountTag: Tier | null;
  isAdmin: boolean;
  onChanged?: () => void;
}) {
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState(discountTag?.id ?? "NONE");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/discount-tags")
      .then((r) => (r.ok ? r.json() : []))
      .then((all: Tier[]) =>
        setTiers(Array.isArray(all) ? all.filter((t) => t.active && t.level !== null) : [])
      )
      .catch(() => {});
  }, []);

  useEffect(() => {
    setSelected(discountTag?.id ?? "NONE");
  }, [discountTag?.id]);

  // Un operador no puede mover a un cliente que ya está en un nivel reservado.
  const canEdit = isAdmin || !discountTag || discountTag.operatorCanAssign;

  async function save() {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/clients/${clientId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discountTagId: selected === "NONE" ? null : selected }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "No se pudo guardar");
      setEditing(false);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="flex items-center gap-2 text-base">
          <Tag className="h-4 w-4" />Escalafón de descuento
        </CardTitle>
        {canEdit && !editing && (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            {discountTag ? "Cambiar" : "Asignar"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {editing ? (
          <div className="space-y-2">
            <Select value={selected} onValueChange={setSelected}>
              <SelectTrigger aria-label="Escalafón de descuento"><SelectValue placeholder="Elegir escalafón" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="NONE">Sin escalafón (precio de lista)</SelectItem>
                {tiers.map((t) => {
                  const reservado = !isAdmin && !t.operatorCanAssign;
                  return (
                    <SelectItem key={t.id} value={t.id} disabled={reservado}>
                      {t.name} — {formatPct(Number(t.value))}{reservado ? " (solo administradores)" : ""}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            {tiers.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No hay escalafones cargados. Se crean en Configuración.
              </p>
            )}
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={save} disabled={saving}>{saving ? "Guardando..." : "Guardar"}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setError(""); setSelected(discountTag?.id ?? "NONE"); }}>Cancelar</Button>
            </div>
          </div>
        ) : discountTag ? (
          <div className="space-y-1">
            <Badge>{describeTag(discountTag)}</Badge>
            <p className="text-muted-foreground">
              {discountTag.active
                ? "Se descuenta solo en cada venta y presupuesto nuevos."
                : "Está desactivado: por ahora se le vende a precio de lista."}
            </p>
            {!canEdit && (
              <p className="text-xs text-muted-foreground">Solo un administrador puede cambiar este escalafón.</p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground">Sin escalafón — se le vende a precio de lista.</p>
        )}
      </CardContent>
    </Card>
  );
}
