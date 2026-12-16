"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, ExternalLink } from "@/components/icons";
import type { PriceList, PriceListCurrency, PriceListRow } from "@/lib/price-list";
import { formatArs, formatUsd } from "@/lib/pricing";

const CURRENCIES: { value: PriceListCurrency; label: string }[] = [
  { value: "USD", label: "Dólares" },
  { value: "ARS", label: "Pesos" },
];

const meters = (n: number | null) =>
  n === null ? "—" : `${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })} m`;

export default function PriceListPage() {
  const [currency, setCurrency] = useState<PriceListCurrency>("USD");
  const [list, setList] = useState<PriceList | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stale = false;
    fetch(`/api/price-list?currency=${currency}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error);
        const data = (await res.json()) as PriceList;
        if (!stale) setList(data);
      })
      .catch((err: Error) => {
        if (!stale) setError(err.message || "No se pudo armar la lista de precios");
      });
    return () => { stale = true; };
  }, [currency]);

  function changeCurrency(next: PriceListCurrency) {
    if (next === currency) return;
    setList(null);
    setError("");
    setCurrency(next);
  }

  const money = (n: number | null, empty = "—") =>
    n === null ? empty : currency === "USD" ? formatUsd(n) : formatArs(n);
  const pdfUrl = `/api/price-list/pdf?currency=${currency}`;
  const total = list ? list.automotive.length + list.architectural.length : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold">Lista de precios</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Los productos publicados en kristallfilm.com, en un PDF A4 horizontal.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border p-0.5" role="group" aria-label="Moneda de la lista">
            {CURRENCIES.map((c) => (
              <Button
                key={c.value}
                size="sm"
                variant={currency === c.value ? "secondary" : "ghost"}
                aria-pressed={currency === c.value}
                onClick={() => changeCurrency(c.value)}
              >
                {c.label}
              </Button>
            ))}
          </div>
          {total > 0 && (
            <>
              <Button variant="outline" className="gap-2" asChild>
                <a href={pdfUrl} target="_blank" rel="noopener">
                  <ExternalLink size={16} />
                  Ver PDF
                </a>
              </Button>
              <Button className="gap-2" asChild>
                <a href={`${pdfUrl}&download=1`} download>
                  <Download size={16} />
                  Descargar PDF
                </a>
              </Button>
            </>
          )}
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!list && !error && <p className="text-sm text-muted-foreground">Armando la lista…</p>}

      {list && (
        <>
          {list.rate && (
            <p className="text-sm text-muted-foreground">
              En pesos al dólar oficial BNA {formatArs(list.rate.venta)}, redondeado a miles como en la web.
            </p>
          )}
          {list.customWebPrices.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Ojo: {list.customWebPrices.join(", ")} {list.customWebPrices.length === 1 ? "tiene" : "tienen"} un
              precio distinto editado para la web. La lista muestra el de la ficha, que es el que se cobra.
            </p>
          )}
          <Section title="Automotriz" rows={list.automotive} money={money} />
          <Section title="Arquitectura" rows={list.architectural} money={money} />
        </>
      )}
    </div>
  );
}

function Section({ title, rows, money }: {
  title: string;
  rows: PriceListRow[];
  money: (n: number | null, empty?: string) => string;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">
          {title} <span className="font-normal text-muted-foreground">({rows.length})</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No hay productos de {title.toLowerCase()} publicados en la web. Se publican desde la ficha de cada producto.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nombre del rollo</TableHead>
                  <TableHead className="hidden sm:table-cell">Tipo</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">VLT</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">UVR</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">IRR</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Espesor</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Ancho</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Largo</TableHead>
                  <TableHead className="text-right">Precio de lista</TableHead>
                  <TableHead className="text-right">Precio promocional</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Precio por metro</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Garantía</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={`${r.name}-${i}`}>
                    <TableCell className="font-medium sm:whitespace-nowrap">{r.name}</TableCell>
                    <TableCell className="hidden sm:table-cell whitespace-nowrap">{r.type ?? "—"}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{r.vlt === null ? "—" : `${r.vlt}%`}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{r.uvr === null ? "—" : `${r.uvr}%`}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{r.ir === null ? "—" : `${r.ir}%`}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{r.thickness ?? "—"}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{meters(r.width)}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{meters(r.length)}</TableCell>
                    <TableCell className={`text-right tabular-nums whitespace-nowrap ${r.promo !== null ? "text-muted-foreground line-through" : ""}`}>
                      {money(r.list, "Consultar")}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap font-semibold">{money(r.promo)}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">{money(r.meter)}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums whitespace-nowrap">
                      {r.warrantyYears === null ? "—" : `${r.warrantyYears} ${r.warrantyYears === 1 ? "año" : "años"}`}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
