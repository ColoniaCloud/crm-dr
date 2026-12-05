"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ExternalLink, Loader2, Pause, Play, Search } from "@/components/icons";
import { apiJson, fmtDateTime, type JurisdictionInfo, type TenderConfig } from "../types";

type Props = { running: boolean; onStarted: () => void };

type Loaded = {
  config: TenderConfig;
  jurisdictions: JurisdictionInfo[];
  limits: { minIntervalDays: number; maxIntervalDays: number };
  privatePortals?: { name: string; url: string; note: string }[];
};

export function TenderSettings({ running, onStarted }: Props) {
  const [data, setData] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<TenderConfig | null>(null);
  const [termsText, setTermsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    apiJson<Loaded>("/api/tenders/config")
      .then((d) => {
        setData(d);
        setDraft(d.config);
        setTermsText(d.config.extraTerms.join(", "));
      })
      .catch((err) => setError(err instanceof Error ? err.message : "No se pudo cargar la configuración"));
  }, []);

  if (error && !data) return <p className="text-sm text-destructive" role="alert">{error}</p>;
  if (!data || !draft) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
      </p>
    );
  }

  const withReader = data.jurisdictions.filter((j) => j.hasReader);
  const withoutReader = data.jurisdictions.filter((j) => !j.hasReader);

  async function save(next: TenderConfig) {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const extraTerms = termsText.split(",").map((t) => t.trim()).filter(Boolean);
      const res = await apiJson<{ config: TenderConfig }>("/api/tenders/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: next.enabled,
          intervalDays: next.intervalDays,
          jurisdictions: next.jurisdictions,
          extraTerms,
          notifyByEmail: next.notifyByEmail,
        }),
      });
      setDraft(res.config);
      setData((d) => (d ? { ...d, config: res.config } : d));
      setTermsText(res.config.extraTerms.join(", "));
      setMessage("Configuración guardada.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar");
    } finally {
      setSaving(false);
    }
  }

  async function runNow() {
    setStarting(true);
    setError("");
    setMessage("");
    try {
      await apiJson("/api/tenders/runs", { method: "POST" });
      setMessage("Búsqueda en curso. Los resultados aparecen en Abiertas y en Cerradas y resueltas cuando termina.");
      onStarted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo arrancar la búsqueda");
    } finally {
      setStarting(false);
    }
  }

  function toggleJurisdiction(code: string, on: boolean) {
    setDraft((d) => (d ? { ...d, jurisdictions: on ? [...new Set([...d.jurisdictions, code])] : d.jurisdictions.filter((c) => c !== code) } : d));
  }

  const dirty =
    JSON.stringify({ ...draft, extraTerms: termsText.split(",").map((t) => t.trim()).filter(Boolean) }) !==
    JSON.stringify(data.config);

  return (
    <div className="space-y-4 max-w-3xl">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Búsqueda automática</CardTitle>
          <CardDescription>
            Corre a las 7:00 cada tantos días. Si toca sábado o domingo, pasa al lunes y el conteo sigue desde ahí.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className={`text-sm font-medium ${draft.enabled ? "" : "text-muted-foreground"}`}>
              {data.config.enabled ? "Activa" : "En pausa"}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => save({ ...draft, enabled: !data.config.enabled })}
              disabled={saving}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : data.config.enabled ? (
                <Pause className="h-4 w-4 mr-1" />
              ) : (
                <Play className="h-4 w-4 mr-1" />
              )}
              {data.config.enabled ? "Pausar" : "Reanudar"}
            </Button>
            <Button size="sm" onClick={runNow} disabled={starting || running}>
              {starting || running ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Search className="h-4 w-4 mr-1" />}
              {running ? "Buscando…" : "Buscar ahora"}
            </Button>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
            <div>
              <dt className="text-muted-foreground">Próxima búsqueda</dt>
              <dd>{data.config.enabled ? fmtDateTime(data.config.nextRunAt) : "ninguna (en pausa)"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Última búsqueda</dt>
              <dd>{data.config.lastRunAt ? fmtDateTime(data.config.lastRunAt) : "nunca"}</dd>
            </div>
          </dl>

          <div className="space-y-1">
            <Label htmlFor="interval">Cada cuántos días</Label>
            <Input
              id="interval"
              type="number"
              inputMode="numeric"
              min={data.limits.minIntervalDays}
              max={data.limits.maxIntervalDays}
              value={draft.intervalDays}
              onChange={(e) => setDraft({ ...draft, intervalDays: Math.max(data.limits.minIntervalDays, Math.min(data.limits.maxIntervalDays, Number(e.target.value) || data.limits.minIntervalDays)) })}
              className="w-28"
            />
          </div>

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 mt-0.5"
              checked={draft.notifyByEmail}
              onChange={(e) => setDraft({ ...draft, notifyByEmail: e.target.checked })}
            />
            <span>
              Además de la campanita, mandar un mail a los SUPERADMIN cuando aparece una licitación abierta o se resuelve una.
            </span>
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Dónde buscar</CardTitle>
          <CardDescription>Solo se pueden elegir los portales que el CRM sabe leer.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="space-y-3">
            {withReader.map((j) => (
              <li key={j.code} className="flex items-start gap-2">
                <input
                  id={`j-${j.code}`}
                  type="checkbox"
                  className="h-4 w-4 mt-0.5"
                  checked={draft.jurisdictions.includes(j.code)}
                  onChange={(e) => toggleJurisdiction(j.code, e.target.checked)}
                />
                <label htmlFor={`j-${j.code}`} className="text-sm">
                  <span className="font-medium">{j.name}</span>
                  {j.onlyUpcoming && <span className="text-muted-foreground"> · solo abiertas</span>}
                  {j.note && <span className="block text-muted-foreground">{j.note}</span>}
                </label>
              </li>
            ))}
          </ul>

          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">
              Provincias sin lector todavía ({withoutReader.length}): se revisan a mano
            </summary>
            <ul className="mt-2 space-y-1">
              {withoutReader.map((j) => (
                <li key={j.code} className="flex flex-wrap items-baseline gap-x-2">
                  <span>{j.name}</span>
                  {j.portalUrl ? (
                    <a href={j.portalUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline inline-flex items-center gap-1">
                      portal de compras <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-muted-foreground">portal sin relevar</span>
                  )}
                  {j.note && <span className="block w-full text-muted-foreground">{j.note}</span>}
                </li>
              ))}
            </ul>
          </details>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Palabras extra</CardTitle>
          <CardDescription>
            Ya se buscan polarizado, lámina, film, película, control solar, esmerilado, vinilo, antivandálico y vidrios. Sumá
            otras separadas por coma (por ejemplo: PPF, blindaje, seguridad de vidrios).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input value={termsText} onChange={(e) => setTermsText(e.target.value)} placeholder="PPF, blindaje" aria-label="Palabras extra" />
        </CardContent>
      </Card>

      {!!data.privatePortals?.length && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Llamados de privados</CardTitle>
            <CardDescription>
              No se buscan solos: piden cuenta y registro como proveedor. Quedan acá para revisarlos a mano.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              {data.privatePortals.map((p) => (
                <li key={p.url}>
                  <a href={p.url} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline inline-flex items-center gap-1">
                    {p.name} <ExternalLink className="h-3 w-3" />
                  </a>
                  <span className="block text-muted-foreground">{p.note}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {message && <p className="text-sm" role="status">{message}</p>}

      <div className="flex gap-2">
        <Button onClick={() => save(draft)} disabled={saving || !dirty}>
          {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
          Guardar cambios
        </Button>
      </div>
    </div>
  );
}
