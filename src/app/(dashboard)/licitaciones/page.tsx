"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Gavel } from "@/components/icons";
import { TenderList } from "./components/tender-list";
import { TenderSettings } from "./components/tender-settings";
import { TenderRuns } from "./components/tender-runs";
import { apiJson, type TenderRun } from "./types";

const TAB_KEY = "licitaciones:tab";
const TABS = ["abiertas", "resueltas", "busquedas", "configuracion"];

export default function LicitacionesPage() {
  const [tab, setTab] = useState("abiertas");
  const [counts, setCounts] = useState<{ open: number; closed: number } | null>(null);
  // Sube cuando termina una búsqueda: las listas recargan.
  const [refreshKey, setRefreshKey] = useState(0);
  const [running, setRunning] = useState<TenderRun | null>(null);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(TAB_KEY);
      if (saved && TABS.includes(saved)) setTab(saved);
    } catch {}
  }, []);

  function changeTab(v: string) {
    setTab(v);
    try { sessionStorage.setItem(TAB_KEY, v); } catch {}
  }

  // Mientras hay una búsqueda en curso se consulta cada 5 s; al terminar recargan las listas.
  const wasRunning = useRef(false);
  const pollRuns = useCallback(async () => {
    try {
      const { runs } = await apiJson<{ runs: TenderRun[] }>("/api/tenders/runs");
      const active = runs.find((r) => r.status === "RUNNING") ?? null;
      if (wasRunning.current && !active) setRefreshKey((k) => k + 1);
      wasRunning.current = Boolean(active);
      setRunning(active);
    } catch {}
  }, []);

  useEffect(() => {
    pollRuns();
  }, [pollRuns]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(pollRuns, 5_000);
    return () => clearInterval(t);
  }, [running, pollRuns]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2">
          <Gavel className="h-7 w-7 text-primary" />
          Licitaciones
        </h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Compras públicas de láminas de seguridad, control solar y polarizado en portales del Estado · solo SUPERADMIN
        </p>
      </div>

      {running && (
        <p className="text-sm rounded-md border border-border bg-muted px-3 py-2" role="status">
          Buscando en los portales… leyó {running.scanned} procesos hasta ahora. Tarda unos minutos; podés seguir usando el CRM.
        </p>
      )}

      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList className="w-full sm:w-auto overflow-x-auto justify-start">
          <TabsTrigger value="abiertas">Abiertas{counts ? ` (${counts.open})` : ""}</TabsTrigger>
          <TabsTrigger value="resueltas">Cerradas y resueltas{counts ? ` (${counts.closed})` : ""}</TabsTrigger>
          <TabsTrigger value="busquedas">Búsquedas</TabsTrigger>
          <TabsTrigger value="configuracion">Configuración</TabsTrigger>
        </TabsList>

        <TabsContent value="abiertas" className="mt-4">
          <TenderList view="open" refreshKey={refreshKey} onCounts={setCounts} />
        </TabsContent>
        <TabsContent value="resueltas" className="mt-4">
          <TenderList view="closed" refreshKey={refreshKey} onCounts={setCounts} />
        </TabsContent>
        <TabsContent value="busquedas" className="mt-4">
          <TenderRuns refreshKey={refreshKey} running={running} onStarted={pollRuns} />
        </TabsContent>
        <TabsContent value="configuracion" className="mt-4">
          <TenderSettings running={Boolean(running)} onStarted={pollRuns} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
