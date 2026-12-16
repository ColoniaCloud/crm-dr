"use client";

import { Button } from "@/components/ui/button";
import { MessageCircle } from "@/components/icons";

type Props = {
  count: number;
  onSend: () => void;
  onClear: () => void;
};

/**
 * Barra que aparece cuando hay fichas tildadas para el envío masivo de
 * WhatsApp. La usan Leads y Clientes (y Contactos Perú la tiene embebida a
 * mano en su propia barra de filtros, por cómo está armada esa pantalla).
 */
export function BulkSelectionBar({ count, onSend, onClear }: Props) {
  if (count === 0) return null;
  return (
    <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm mb-3">
      <span className="font-medium">
        {count} seleccionado{count !== 1 ? "s" : ""}
      </span>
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
