"use client";

import { Button } from "@/components/ui/button";
import { MessageCircle } from "@/components/icons";

type Props = {
  count: number;
  /** Cuántos de los seleccionados no están en la lista que se ve ahora (quedaron de otro filtro o página). */
  hidden?: number;
  onSend: () => void;
  onClear: () => void;
};

/**
 * Barra que aparece cuando hay fichas tildadas para el envío masivo de
 * WhatsApp. La usan Leads y Clientes (y Contactos Perú la tiene embebida a
 * mano en su propia barra de filtros, por cómo está armada esa pantalla).
 */
export function BulkSelectionBar({ count, hidden = 0, onSend, onClear }: Props) {
  if (count === 0) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border bg-muted/40 px-3 py-2 text-sm">
      <span className="font-medium">
        {count} seleccionado{count !== 1 ? "s" : ""}
      </span>
      {hidden > 0 && (
        <span className="text-xs text-muted-foreground">
          {hidden === count
            ? "ninguno está en la lista que ves ahora (son de otro filtro o página)"
            : `${hidden} no ${hidden === 1 ? "está" : "están"} en la lista que ves ahora (de otro filtro o página)`}
        </span>
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onClear}>
        Limpiar selección
      </Button>
      <Button type="button" size="sm" className="ml-auto gap-1.5" onClick={onSend}>
        <MessageCircle className="h-3.5 w-3.5" />
        Enviar plantilla a {count}
      </Button>
    </div>
  );
}

/**
 * Aviso cuando la lista que se ve no tiene a nadie que se pueda elegir: sin él,
 * la lista aparece sin tildes y no se entiende por qué. Para el envío masivo
 * hace falta el campo WhatsApp cargado; con solo Teléfono no alcanza (puede ser
 * un fijo), aunque el ícono de la columna WA sí deje escribirle de a uno.
 */
export function BulkNoSelectableNote({ visible, selectable }: { visible: number; selectable: number }) {
  if (visible === 0 || selectable > 0) return null;
  return (
    <p className="mb-3 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
      Ninguno de los {visible} de esta lista tiene el WhatsApp cargado (solo teléfono), por eso no se pueden elegir para el
      envío masivo. Con el ícono de WhatsApp de cada fila sí se les puede escribir de a uno.
    </p>
  );
}
