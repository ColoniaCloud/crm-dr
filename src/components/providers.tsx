"use client";

import { useEffect } from "react";
import { SessionProvider } from "next-auth/react";
import { ThemeProvider } from "next-themes";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <KeyboardInset />
      <SessionProvider>{children}</SessionProvider>
    </ThemeProvider>
  );
}

/**
 * Cuánto tapa el teclado del celular, en `--keyboard-inset` sobre <html>.
 *
 * iOS y Chrome de Android (por defecto) no achican la página al abrir el teclado:
 * lo dibujan encima. Las hojas de los diálogos (ui/dialog.tsx) usan esta variable
 * para subir con el teclado y que el campo y el botón Guardar queden a la vista.
 */
function KeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      // Menos de 80px es la barra del navegador que aparece y desaparece, no el teclado.
      root.style.setProperty("--keyboard-inset", `${inset > 80 ? inset : 0}px`);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return null;
}
