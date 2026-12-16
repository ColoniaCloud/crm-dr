import { useRef, useState } from "react";

/**
 * Selección múltiple que persiste entre cambios de filtro (igual que la de
 * Contactos Perú en bulk-template-dialog.tsx, pero genérica para reusarla en
 * Leads y Clientes).
 *
 * Guarda la ficha entera por id, no solo el id: así sobrevive a que la lista
 * visible cambie de filtro o de página — se puede armar un grupo combinando
 * gente de varias tandas sin perder lo ya tildado.
 */
export function useBulkSelection<T extends { id: string }>() {
  const [selected, setSelected] = useState<Map<string, T>>(new Map());
  const lastToggled = useRef<string | null>(null);

  /** Tilda o destilda una ficha; con Shift, todo el tramo desde la última que se tocó dentro de `selectable`. */
  function toggle(item: T, shiftKey: boolean, selectable: T[]) {
    const turnOn = !selected.has(item.id);
    const anchor = shiftKey ? selectable.findIndex((x) => x.id === lastToggled.current) : -1;
    const target = selectable.findIndex((x) => x.id === item.id);
    const range =
      anchor >= 0 && target >= 0
        ? selectable.slice(Math.min(anchor, target), Math.max(anchor, target) + 1)
        : [item];

    setSelected((prev) => {
      const next = new Map(prev);
      for (const it of range) {
        if (turnOn) next.set(it.id, it);
        else next.delete(it.id);
      }
      return next;
    });
    lastToggled.current = item.id;
  }

  /** Tilda todos los de `selectable` si falta alguno; si ya están todos, los destilda a todos. */
  function toggleAll(selectable: T[]) {
    const allOn = selectable.length > 0 && selectable.every((it) => selected.has(it.id));
    setSelected((prev) => {
      const next = new Map(prev);
      for (const it of selectable) {
        if (allOn) next.delete(it.id);
        else next.set(it.id, it);
      }
      return next;
    });
  }

  function clear() {
    setSelected(new Map());
  }

  /** Saca de la selección los ids dados (p. ej. tras un envío masivo). */
  function remove(ids: Iterable<string>) {
    const done = new Set(ids);
    setSelected((prev) => new Map([...prev].filter(([id]) => !done.has(id))));
  }

  function isAllSelected(selectable: T[]): boolean {
    return selectable.length > 0 && selectable.every((it) => selected.has(it.id));
  }

  function isAnySelected(selectable: T[]): boolean {
    return selectable.some((it) => selected.has(it.id));
  }

  return { selected, toggle, toggleAll, clear, remove, isAllSelected, isAnySelected };
}
