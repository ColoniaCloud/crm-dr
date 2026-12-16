"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiJson, formatDateTimeAR, type AgentDTO, type TenderScoutConfig } from "@/components/agents/types";

/**
 * Lo propio de Tomás en la pantalla de Agentes: el estado de la vigía de
 * licitaciones (lo mismo que él ve) y su configuración.
 */

type WatchConfig = {
  enabled: boolean;
  intervalDays: number;
  jurisdictions: string[];
  nextRunAt: string | null;
  lastRunAt: string | null;
};
type Jurisdiction = { code: string; name: string; hasReader: boolean };
type Run = {
  id: string;
  trigger: string;
  status: "RUNNING" | "DONE" | "FAILED";
  startedAt: string;
  scanned: number;
  candidates: number;
  created: number;
  terms: string[] | null;
  sources: { code: string; ok: boolean; error?: string }[] | null;
};

export function TenderOverview({ agent, refreshKey }: { agent: AgentDTO; refreshKey: number }) {
  const [data, setData] = useState<{ config: WatchConfig; jurisdictions: Jurisdiction[]; runs: Run[]; counts: { open: number; closed: number } } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    Promise.all([
      apiJson<{ config: WatchConfig; jurisdictions: Jurisdiction[] }>("/api/tenders/config"),
      apiJson<{ runs: Run[] }>("/api/tenders/runs"),
      apiJson<{ counts: { open: number; closed: number } }>("/api/tenders?view=open"),
    ])
      .then(([c, r, l]) => alive && setData({ ...c, runs: r.runs.slice(0, 5), counts: l.counts }))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [agent.id, refreshKey]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
      </div>
    );
  }
  const names = new Map(data.jurisdictions.map((j) => [j.code, j.name]));
  const withReader = data.jurisdictions.filter((j) => j.hasReader);
  const notChosen = withReader.filter((j) => !data.config.jurisdictions.includes(j.code));

  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">Búsqueda automática</dt>
          <dd className="font-medium">{data.config.enabled ? `Activa, cada ${data.config.intervalDays} días` : "En pausa"}</dd>
        </div>
        <div className="rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">Próxima</dt>
          <dd className="font-medium">{data.config.enabled && data.config.nextRunAt ? formatDateTimeAR(data.config.nextRunAt) : "—"}</dd>
        </div>
        <div className="rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">Abiertas</dt>
          <dd className="font-medium">{data.counts.open}</dd>
        </div>
        <div className="rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">Cerradas y resueltas</dt>
          <dd className="font-medium">{data.counts.closed}</dd>
        </div>
      </dl>

      <div>
        <p className="text-xs text-muted-foreground">Fuentes elegidas ({data.config.jurisdictions.length})</p>
        <p>{data.config.jurisdictions.map((c) => names.get(c) ?? c).join(", ") || "ninguna"}</p>
        {notChosen.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            Con lector pero sin elegir: {notChosen.map((j) => j.name).join(", ")}. Se suman en la configuración de Licitaciones o pidiéndoselo a {agent.name}.
          </p>
        )}
      </div>

      <div>
        <p className="mb-1 text-xs text-muted-foreground">Últimas búsquedas</p>
        <ul className="space-y-2">
          {data.runs.map((r) => {
            const failed = (r.sources ?? []).filter((s) => !s.ok);
            return (
              <li key={r.id} className="rounded-lg border p-2">
                <p>
                  <span className="font-medium">{formatDateTimeAR(r.startedAt)}</span> ·{" "}
                  {r.status === "RUNNING" ? "en curso" : r.status === "FAILED" ? "falló" : `${r.scanned} leídos, ${r.candidates} candidatas, ${r.created} nuevas`}
                  {r.terms?.length ? ` · «${r.terms.join("», «")}»` : r.trigger === "SCHEDULED" ? " · automática" : " · manual"}
                </p>
                {failed.length > 0 && <p className="text-xs text-destructive">No se pudo leer: {failed.map((s) => names.get(s.code) ?? s.code).join(", ")}</p>}
              </li>
            );
          })}
          {!data.runs.length && <li className="text-muted-foreground">Todavía no corrió ninguna.</li>}
        </ul>
      </div>

      <Button asChild size="sm" variant="outline">
        <Link href="/licitaciones">Abrir Licitaciones</Link>
      </Button>
    </div>
  );
}

export function TenderScoutSettings({
  config,
  setConfig,
}: {
  config: TenderScoutConfig;
  setConfig: (c: TenderScoutConfig) => void;
}) {
  return (
    <div className="space-y-4 rounded-xl border p-4 text-sm">
      <div>
        <p className="font-medium">Parte de la ronda</p>
        <p className="text-xs text-muted-foreground">
          En cada ronda avisa lo que cierra pronto, lo nuevo y lo resuelto desde el parte anterior, y si la búsqueda automática está en pausa o
          falló. Las provincias, la frecuencia y la pausa de la búsqueda se manejan en Licitaciones → Configuración.
        </p>
      </div>
      <label className="flex items-center gap-2">
        <span>Avisar de las abiertas que cierran dentro de</span>
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={30}
          value={config.closingSoonDays}
          onChange={(e) => setConfig({ ...config, closingSoonDays: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })}
          className="w-20"
        />
        <span>días</span>
      </label>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4"
          checked={config.includeMaybe}
          onChange={(e) => setConfig({ ...config, includeMaybe: e.target.checked })}
        />
        <span>Incluir las que pueden incluir láminas, no solo las seguras</span>
      </label>
    </div>
  );
}
