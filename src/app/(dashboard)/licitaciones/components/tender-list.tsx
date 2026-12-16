"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ExternalLink, Loader2 } from "@/components/icons";
import { AR_PROVINCES } from "@/lib/argentina-geo";
import { CATEGORY_LABEL, type TenderCategory } from "@/lib/tenders/categories";
import { STATUS_LABEL } from "@/lib/tenders/status";
import { apiJson, fmtDate, fmtDateTime, fmtMoney, untilOpening, type Tender } from "../types";

type Props = {
  view: "open" | "closed";
  refreshKey: number;
  onCounts: (c: { open: number; closed: number }) => void;
};

const RELEVANCE_LABEL = { HIGH: "Láminas seguro", MAYBE: "Puede incluir láminas", NO: "Descartada por la IA" } as const;

const STATUS_CLASS: Record<Tender["status"], string> = {
  OPEN: "bg-primary text-primary-foreground border-transparent",
  EVALUATION: "",
  AWARDED: "bg-secondary text-secondary-foreground border-transparent",
  CANCELLED: "text-muted-foreground",
};

export function TenderList({ view, refreshKey, onCounts }: Props) {
  const [items, setItems] = useState<Tender[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [province, setProvince] = useState("all");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ view });
      if (province !== "all") params.set("province", province);
      if (query) params.set("q", query);
      if (showAll) params.set("all", "1");
      const data = await apiJson<{ items: Tender[]; counts: { open: number; closed: number } }>(`/api/tenders?${params}`);
      setItems(data.items);
      onCounts(data.counts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron cargar las licitaciones");
    } finally {
      setLoading(false);
    }
  }, [view, province, query, showAll, onCounts]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  function patchLocal(updated: Tender) {
    setItems((list) =>
      showAll || !updated.dismissed ? list.map((t) => (t.id === updated.id ? updated : t)) : list.filter((t) => t.id !== updated.id)
    );
  }

  return (
    <div className="space-y-3">
      <form
        className="flex flex-col sm:flex-row gap-2 sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q.trim());
        }}
      >
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar por organismo, nombre o número"
          className="sm:max-w-xs"
          aria-label="Buscar licitaciones"
        />
        <Select value={province} onValueChange={setProvince}>
          <SelectTrigger className="sm:w-56" aria-label="Provincia">
            <SelectValue placeholder="Provincia" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todas las provincias</SelectItem>
            <SelectItem value="_none">Sin provincia (nacional)</SelectItem>
            {AR_PROVINCES.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" variant="outline">Buscar</Button>
        <label className="flex items-center gap-2 text-sm text-muted-foreground sm:ml-auto">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="h-4 w-4" />
          Mostrar también las descartadas
        </label>
      </form>

      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

      {loading ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
        </p>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {view === "open"
              ? "No hay licitaciones abiertas de láminas en los portales que se revisan. La próxima búsqueda se ve en Configuración."
              : "Todavía no hay licitaciones cerradas o resueltas guardadas."}
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-3">
          {items.map((t) => (
            <TenderCard key={t.id} tender={t} onChange={patchLocal} />
          ))}
        </ul>
      )}
    </div>
  );
}

function plural(n: number | null, one: string, many: string): string {
  if (n == null) return `? ${many}`;
  return `${n} ${n === 1 ? one : many}`;
}

function TenderCard({ tender: t, onChange }: { tender: Tender; onChange: (t: Tender) => void }) {
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState(t.notes ?? "");
  const [error, setError] = useState("");

  async function patch(body: { dismissed?: boolean; notes?: string | null }) {
    setSaving(true);
    setError("");
    try {
      const updated = await apiJson<Tender>(`/api/tenders/${t.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      onChange(updated);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar");
    } finally {
      setSaving(false);
    }
  }

  const soon = t.status === "OPEN" ? untilOpening(t.openingAt) : null;
  const awards = t.awards ?? [];
  const portalLink = t.url ?? (t.jurisdiction === "NACION" ? "https://comprar.gob.ar/BuscarAvanzado.aspx" : null);

  return (
    <li>
      <Card className={t.dismissed || t.relevance === "NO" ? "opacity-60" : undefined}>
        <CardContent className="p-4 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline" className={STATUS_CLASS[t.status]}>
              {STATUS_LABEL[t.status]}
            </Badge>
            {t.statusRaw && t.statusRaw !== STATUS_LABEL[t.status] && (
              <span className="text-muted-foreground">({t.statusRaw})</span>
            )}
            <Badge variant={t.relevance === "HIGH" ? "default" : "outline"}>{RELEVANCE_LABEL[t.relevance]}</Badge>
            {t.category && <Badge variant="outline">{CATEGORY_LABEL[t.category as TenderCategory] ?? t.category}</Badge>}
            {t.dismissed && <Badge variant="outline">Descartada</Badge>}
          </div>

          <h3 className="font-semibold leading-snug break-words">{t.title}</h3>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
            <div>
              <dt className="inline text-muted-foreground">Organismo: </dt>
              <dd className="inline break-words">{t.buyer ?? "sin dato"}{t.buyerGroup ? ` · ${t.buyerGroup}` : ""}</dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Provincia: </dt>
              <dd className="inline">{t.province ?? "sin dato"}{t.place ? ` · ${t.place}` : ""}</dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Proceso: </dt>
              <dd className="inline break-words">
                {t.processType ?? "—"} N° {t.processNumber}
              </dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Apertura de ofertas: </dt>
              <dd className="inline">
                {fmtDateTime(t.openingAt)}
                {soon && <strong className="ml-1">· {soon}</strong>}
              </dd>
            </div>
            {(t.participantsCount != null || t.offersCount != null) && (
              <div>
                <dt className="inline text-muted-foreground">Competencia: </dt>
                <dd className="inline">
                  {plural(t.participantsCount, "proveedor miró el pliego", "proveedores miraron el pliego")},{" "}
                  {plural(t.offersCount, "ofertó", "ofertaron")}
                </dd>
              </div>
            )}
          </dl>

          {awards.length > 0 && (
            <div className="rounded-md bg-muted px-3 py-2 text-sm space-y-1">
              <p className="font-medium">Adjudicada a</p>
              {awards.map((a, i) => (
                <p key={i} className="break-words">
                  {a.supplier}
                  {a.cuit ? ` (CUIT ${a.cuit})` : ""} — <strong>{fmtMoney(a.amount, a.currency)}</strong>
                  {a.ocNumber ? <span className="text-muted-foreground"> · OC {a.ocNumber}</span> : null}
                </p>
              ))}
            </div>
          )}
          {t.status === "AWARDED" && awards.length === 0 && (
            <p className="text-sm text-muted-foreground">El portal no muestra todavía a quién se adjudicó.</p>
          )}

          {t.aiNote && <p className="text-sm text-muted-foreground">IA: {t.aiNote}</p>}
          {t.notes && !editing && <p className="text-sm whitespace-pre-wrap border-l-2 border-border pl-2">{t.notes}</p>}

          {editing && (
            <div className="space-y-2">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Notas internas: si se cotizó, con quién se habló…" aria-label="Notas" />
              <div className="flex gap-2">
                <Button size="sm" onClick={() => patch({ notes })} disabled={saving}>Guardar nota</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>Cancelar</Button>
              </div>
            </div>
          )}

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {portalLink && (
              <Button size="sm" variant="outline" asChild>
                <a href={portalLink} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-4 w-4 mr-1" />
                  {t.url ? "Ver en el portal" : "Buscar en COMPR.AR"}
                </a>
              </Button>
            )}
            {!editing && (
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)} disabled={saving}>
                {t.notes ? "Editar nota" : "Agregar nota"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => patch({ dismissed: !t.dismissed })} disabled={saving}>
              {t.dismissed ? "Recuperar" : "Descartar"}
            </Button>
            <span className="text-xs text-muted-foreground sm:ml-auto">Encontrada el {fmtDate(t.firstSeenAt)}</span>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}
