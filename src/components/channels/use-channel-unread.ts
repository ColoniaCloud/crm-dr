"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import type { UnreadTotals } from "@/lib/channels/types";

const POLL_MS = 30_000;

/**
 * No leídos y menciones de Canales para el menú. Pregunta cada 30 s (como la
 * campana) y enseguida cuando la pantalla de Canales avisa que algo cambió.
 */
export function useChannelUnread(): UnreadTotals {
  const { status } = useSession();
  const [totals, setTotals] = useState<UnreadTotals>({ unread: 0, mentions: 0 });

  useEffect(() => {
    if (status !== "authenticated") return;
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/channels/unread", { cache: "no-store" });
        if (res.ok && alive) setTotals((await res.json()) as UnreadTotals);
      } catch {
        // Sin red no hay contador; la próxima vuelta lo vuelve a intentar.
      }
    };
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    window.addEventListener("channels-changed", load);
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener("channels-changed", load);
    };
  }, [status]);

  return totals;
}
