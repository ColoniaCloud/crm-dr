"use client";

import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2 } from "@/components/icons";
import { apiJson, fmtDateTime, type TenderRun } from "../types";

type Props = { refreshKey: number; running: TenderRun | null; onStarted: () => void };

const STATUS_TEXT = { RUNNING: "En curso", DONE: "Terminada", FAILED: "Falló" } as const;

export function TenderRuns({ refreshKey, running }: Props) {
  const [runs, setRuns] = useState<TenderRun[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    apiJson<{ runs: TenderRun[] }>("/api/tenders/runs")
      .then((d) => setRuns(d.runs))
      .catch((err) => setError(err instanceof Error ? err.message : "No se pudo cargar el historial"));
  }, [refreshKey, running?.id, running?.scanned]);

  if (error) return <p className="text-sm text-destructive" role="alert">{error}</p>;
  if (!runs) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
      </p>
    );
  }
  if (!runs.length) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          Todavía no corrió ninguna búsqueda. Podés lanzar una desde Configuración.
        </CardContent>
      </Card>
    );
  }

  return (
    <ul className="space-y-2">
      {runs.map((r) => {
        const failed = (r.sources ?? []).filter((s) => !s.ok);
        return (
          <li key={r.id}>
            <Card>
              <CardContent className="p-4 space-y-1 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{fmtDateTime(r.startedAt)}</span>
                  <span className="text-muted-foreground">{r.trigger === "MANUAL" ? (r.agentId ? "pedida al agente" : "manual") : "programada"}
                    {r.terms?.length ? ` · solo «${r.terms.join("», «")}»` : ""}</span>
                  <span className={r.status === "FAILED" ? "text-destructive" : ""}>
                    {r.status === "RUNNING" && <Loader2 className="h-3 w-3 mr-1 inline animate-spin" />}
                    {STATUS_TEXT[r.status]}
                  </span>
                </div>
                <p className="text-muted-foreground">
                  Leyó {r.scanned} procesos · {r.candidates} con palabras de láminas · {r.created} nuevos · {r.updated} actualizados
                </p>
                {(r.sources ?? []).length > 0 && (
                  <p className="text-muted-foreground">
                    Fuentes: {(r.sources ?? []).map((s) => `${s.name} (${s.ok ? `${s.scanned}` : "no se pudo leer"})`).join(" · ")}
                  </p>
                )}
                {failed.map((s) => (
                  <p key={s.code} className="text-destructive break-words">
                    {s.name}: {s.error}
                  </p>
                ))}
                {r.error && <p className="text-destructive break-words">{r.error}</p>}
              </CardContent>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
