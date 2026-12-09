"use client";

import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCurrency } from "@/contexts/currency-context";
import { formatArs, positive, usdToArs } from "@/lib/pricing";
import { cn } from "@/lib/utils";

/**
 * Un precio en dólares con su equivalente en pesos al lado, calculado con el
 * dólar oficial del Banco Nación. Todos los precios de un producto van por acá.
 */
export function UsdPriceField({
  id, label, value, onChange, required, disabled, placeholder, help, action,
}: {
  id: string;
  label: ReactNode;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  help?: ReactNode;
  /** Va a la derecha de la etiqueta. */
  action?: ReactNode;
}) {
  const { rate } = useCurrency();
  const ars = usdToArs(positive(value), rate);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {action}
      </div>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-medium text-muted-foreground">
            USD
          </span>
          <Input
            id={id}
            type="number" inputMode="decimal" step="0.01" min={required ? "0.01" : "0"}
            className={cn("pl-12 tabular-nums", disabled && "bg-muted")}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            required={required}
            disabled={disabled}
            placeholder={placeholder}
            aria-describedby={`${id}-ars`}
          />
        </div>
        <span
          id={`${id}-ars`}
          title="Dólar oficial del Banco Nación (venta)"
          className="min-w-[7rem] shrink-0 text-right text-sm tabular-nums text-muted-foreground"
        >
          {ars !== null ? `= ${formatArs(ars)}` : rate ? "= $ —" : "sin cotización"}
        </span>
      </div>
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  );
}

/** "Dólar BNA (venta): $ 1.650 · 9/12" */
export function UsdRateNote({ className }: { className?: string }) {
  const { rate, rateDate, loading } = useCurrency();
  if (!rate) {
    return loading ? null : (
      <p className={cn("text-xs text-destructive", className)}>
        No se pudo obtener la cotización del dólar: los equivalentes en pesos no se muestran.
      </p>
    );
  }
  const fecha = rateDate
    ? new Date(rateDate).toLocaleDateString("es-AR", { day: "numeric", month: "numeric", timeZone: "America/Argentina/Buenos_Aires" })
    : null;
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      Pesos al dólar Banco Nación (venta): {formatArs(rate)}{fecha && ` · ${fecha}`}
    </p>
  );
}
