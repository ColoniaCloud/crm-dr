"use client";

import { useEffect, useState } from "react";

/** fetch a la API de canales: devuelve el JSON o tira un Error con el mensaje del servidor. */
export async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(url, {
    cache: "no-store",
    ...rest,
    ...(json !== undefined
      ? { body: JSON.stringify(json), headers: { "Content-Type": "application/json", ...rest.headers } }
      : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Algo salió mal. Probá de nuevo.");
  return data as T;
}

export type TeamUser = { id: string; name: string; role: string };

let teamCache: Promise<TeamUser[]> | null = null;

/** El equipo (usuarios activos), pedido una sola vez por pantalla. */
export function useTeam(): TeamUser[] {
  const [team, setTeam] = useState<TeamUser[]>([]);
  useEffect(() => {
    teamCache ??= api<TeamUser[]>("/api/users")
      .then((users) => users.map(({ id, name, role }) => ({ id, name, role })))
      .catch(() => {
        teamCache = null;
        return [];
      });
    let alive = true;
    void teamCache.then((t) => alive && setTeam(t));
    return () => {
      alive = false;
    };
  }, []);
  return team;
}

/** Sin tildes y en minúscula, para buscar nombres. */
export const fold = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Iniciales para el avatar. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Hora si es de hoy, "Ayer", o la fecha corta. */
export function when(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "Ayer";
  return d.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit" });
}
