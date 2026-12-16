"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Bell, BellOff } from "@/components/icons";
import { usePWA } from "@/components/pwa-install";

/**
 * Avisos push en este dispositivo. El servidor está en src/lib/push.ts y el
 * service worker en public/sw.js.
 *
 * - `PushAutoSync` va montado en el layout: si el permiso ya está dado, vuelve
 *   a registrar el service worker y a guardar la suscripción en cada carga.
 *   Eso repara solo los casos en que se pierde (el "Borrar caché" del menú de
 *   usuario da de baja los service workers; el navegador a veces la renueva).
 * - `PushCard` es el botón para prenderlos o apagarlos, en /notifications.
 */

type Estado =
  | "cargando"
  | "no-soportado" // navegador sin Push API
  | "ios-instalar" // iPhone en Safari: solo funciona con la app agregada a inicio
  | "sin-servidor" // faltan las claves VAPID en el servidor
  | "bloqueado" // el usuario rechazó el permiso: se cambia desde el navegador
  | "apagado"
  | "prendido";

function base64UrlABytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function soportado(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

async function registrar(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

async function clavePublica(): Promise<string | null> {
  const res = await fetch("/api/push");
  if (!res.ok) return null;
  const data = (await res.json()) as { publicKey: string | null };
  return data.publicKey;
}

async function guardar(sub: PushSubscription, test = false): Promise<boolean> {
  const res = await fetch("/api/push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: sub.toJSON(), test }),
  });
  return res.ok;
}

async function suscribir(reg: ServiceWorkerRegistration, publicKey: string): Promise<PushSubscription> {
  const actual = await reg.pushManager.getSubscription();
  if (actual) return actual;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlABytes(publicKey) });
}

export function PushAutoSync() {
  useEffect(() => {
    if (!soportado() || Notification.permission !== "granted") return;
    let cancelado = false;
    (async () => {
      try {
        const publicKey = await clavePublica();
        if (!publicKey || cancelado) return;
        const reg = await registrar();
        const sub = await suscribir(reg, publicKey);
        if (!cancelado) await guardar(sub);
      } catch (err) {
        console.warn("[push] no se pudo sincronizar la suscripción", err);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, []);
  return null;
}

async function leerEstado(isIOS: boolean): Promise<Estado> {
  if (!soportado()) {
    const standalone = window.matchMedia("(display-mode: standalone)").matches;
    return isIOS && !standalone ? "ios-instalar" : "no-soportado";
  }
  const publicKey = await clavePublica().catch(() => null);
  if (!publicKey) return "sin-servidor";
  if (Notification.permission === "denied") return "bloqueado";
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return sub && Notification.permission === "granted" ? "prendido" : "apagado";
}

export function PushCard() {
  const { isIOS } = usePWA();
  const [estado, setEstado] = useState<Estado>("cargando");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelado = false;
    void leerEstado(isIOS).then((e) => {
      if (!cancelado) setEstado(e);
    });
    return () => {
      cancelado = true;
    };
  }, [isIOS]);

  async function prender() {
    setOcupado(true);
    setError("");
    try {
      // El permiso se pide antes de cualquier await largo: Safari exige que
      // venga directo del toque del usuario.
      const permiso = await Notification.requestPermission();
      if (permiso !== "granted") {
        setEstado(permiso === "denied" ? "bloqueado" : "apagado");
        return;
      }
      const publicKey = await clavePublica();
      if (!publicKey) return setEstado("sin-servidor");
      const reg = await registrar();
      const sub = await suscribir(reg, publicKey);
      if (!(await guardar(sub, true))) throw new Error("guardar");
      setEstado("prendido");
    } catch (err) {
      console.error("[push] prender", err);
      setError("No se pudieron activar los avisos. Probá de nuevo.");
    } finally {
      setOcupado(false);
    }
  }

  async function apagar() {
    setOcupado(true);
    setError("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await fetch("/api/push", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setEstado("apagado");
    } catch (err) {
      console.error("[push] apagar", err);
      setError("No se pudieron desactivar los avisos.");
    } finally {
      setOcupado(false);
    }
  }

  if (estado === "cargando" || estado === "sin-servidor") return null;

  const textos: Record<Exclude<Estado, "cargando" | "sin-servidor">, { titulo: string; detalle: string }> = {
    prendido: {
      titulo: "Avisos activados en este dispositivo",
      detalle: "Te llega cada notificación aunque el CRM esté cerrado.",
    },
    apagado: {
      titulo: "Recibí los avisos en este dispositivo",
      detalle: "Visitas, llamadas y tareas asignadas, mensajes de Canales y avisos de agentes, aunque el CRM esté cerrado.",
    },
    bloqueado: {
      titulo: "Los avisos están bloqueados en este navegador",
      detalle: "Para recibirlos, permití las notificaciones de este sitio en la configuración del navegador y volvé a esta página.",
    },
    "ios-instalar": {
      titulo: "En iPhone, primero instalá el CRM",
      detalle: "Tocá Compartir → «Agregar a pantalla de inicio», abrí el CRM desde ese ícono y activá los avisos desde acá.",
    },
    "no-soportado": {
      titulo: "Este navegador no recibe avisos",
      detalle: "Abrí el CRM en Chrome (Android o computadora) o instalalo en el iPhone desde Safari.",
    },
  };
  const { titulo, detalle } = textos[estado];

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center">
        <div className="flex flex-1 items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-icon-chip text-primary">
            {estado === "prendido" ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold">{titulo}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{detalle}</p>
            {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
          </div>
        </div>
        {estado === "apagado" && (
          <Button size="sm" onClick={prender} disabled={ocupado} className="h-11 sm:h-9">
            Activar avisos
          </Button>
        )}
        {estado === "prendido" && (
          <Button size="sm" variant="outline" onClick={apagar} disabled={ocupado} className="h-11 sm:h-9">
            Desactivar
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
