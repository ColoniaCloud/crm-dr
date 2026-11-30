"use client";

import { useEffect, useRef } from "react";

/**
 * Abrir un diálogo de una página desde afuera: la tarjeta del celular ("Visita") o
 * el botón + de la barra inferior ("Nuevo lead", "Llamada"…).
 *
 * Llega de dos formas:
 * - en la URL, `?accion=visita`, cuando hay que navegar a otra página;
 * - como evento, cuando ya estamos en esa página (Next no vuelve a montar la página
 *   si solo cambia el query, así que un efecto de montaje no se enteraría).
 *
 * No usa `useSearchParams` a propósito: obliga a envolver cada página en Suspense.
 */
const EVENT = "crm:accion";

export function useAccion(accion: string, onAccion: () => void) {
  const cb = useRef(onAccion);
  useEffect(() => {
    cb.current = onAccion;
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("accion") === accion) {
      cb.current();
      url.searchParams.delete("accion");
      window.history.replaceState(window.history.state, "", url.pathname + url.search);
    }
    const onEvent = (e: Event) => {
      if ((e as CustomEvent<string>).detail === accion) cb.current();
    };
    window.addEventListener(EVENT, onEvent);
    return () => window.removeEventListener(EVENT, onEvent);
  }, [accion]);
}

/** Lleva a `path` y dispara `accion` ahí: por evento si ya estamos, por URL si no. */
export function irConAccion(
  router: { push: (href: string) => void },
  currentPath: string,
  path: string,
  accion: string,
) {
  if (currentPath === path) {
    window.dispatchEvent(new CustomEvent(EVENT, { detail: accion }));
  } else {
    router.push(`${path}?accion=${accion}`);
  }
}
