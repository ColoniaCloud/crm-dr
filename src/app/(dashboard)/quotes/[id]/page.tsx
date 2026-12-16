"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/utils";
import { useCurrency } from "@/contexts/currency-context";
import { ArrowLeft, ShoppingCart, Download, Send, Mail, AlertTriangle } from "@/components/icons";
import { downloadQuotePDF, getQuotePDFBase64 } from "@/components/quote-pdf";
import Link from "next/link";

interface QuoteDetail {
  id: string;
  number: number;
  contact: { firstName: string; lastName: string; company: string | null; email: string | null; address: string | null; city: string | null; state: string | null };
  status: string;
  subtotal: string;
  discount: string;
  discountTagLabel: string | null;
  tax: string;
  total: string;
  requiresFactura: boolean;
  exchangeRate: string | null;
  notes: string | null;
  sentAt: string | null;
  createdAt: string;
  items: Array<{
    id: string;
    product: { name: string; category: string };
    quantity: number;
    unitPrice: string;
    total: string;
    discount: string;
    discountType: string;
    tagDiscount: string;
    discountTagLabel: string | null;
  }>;
}

const statusLabels: Record<string, string> = {
  DRAFT: "Borrador", SENT: "Enviado", ACCEPTED: "Aceptado", REJECTED: "Rechazado", CONVERTED: "Convertido",
};

/** El escalafón del cliente en un ítem: cuánto descontó, o por qué no. */
function TierLine({ item, format }: { item: { tagDiscount: string; discountTagLabel: string | null }; format: (n: string) => string }) {
  return (
    <span className="block text-xs text-primary">
      {item.discountTagLabel}{Number(item.tagDiscount) > 0 ? `: −${format(item.tagDiscount)}` : ""}
    </span>
  );
}

export default function QuoteDetailPage() {
  const { format: formatCurrency } = useCurrency();
  const params = useParams();
  const router = useRouter();
  const [quote, setQuote] = useState<QuoteDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [converting, setConverting] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [sendError, setSendError] = useState("");
  const [sendSuccess, setSendSuccess] = useState("");

  useEffect(() => { fetchQuote(); }, [params.id]);

  async function fetchQuote() {
    try {
      const res = await fetch(`/api/quotes/${params.id}`);
      setQuote(await res.json());
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  }

  async function handleConvert() {
    setConverting(true);
    try {
      const res = await fetch(`/api/quotes/${params.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "convert" }),
      });
      if (res.ok) router.push("/sales");
    } catch (err) { console.error(err); }
    finally { setConverting(false); }
  }

  async function updateStatus(status: string) {
    try {
      await fetch(`/api/quotes/${params.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      fetchQuote();
    } catch (err) { console.error(err); }
  }

  async function handleDownload() {
    if (!quote) return;
    await downloadQuotePDF({
      number: quote.number,
      createdAt: quote.createdAt,
      contact: quote.contact,
      subtotal: quote.subtotal,
      discount: quote.discount,
      discountTagLabel: quote.discountTagLabel,
      total: quote.total,
      tax: quote.tax,
      requiresFactura: quote.requiresFactura,
      exchangeRate: quote.exchangeRate,
      notes: quote.notes,
      items: quote.items.map((i) => ({
        product: i.product,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        total: i.total,
        discount: Number(i.discount),
        discountType: i.discountType,
      })),
    });
  }

  async function handleSendEmail() {
    if (!quote) return;
    setSendError("");
    setSendSuccess("");
    setSendingEmail(true);
    try {
      const pdfBase64 = await getQuotePDFBase64({
        number: quote.number,
        createdAt: quote.createdAt,
        contact: quote.contact,
        subtotal: quote.subtotal,
        discount: quote.discount,
        discountTagLabel: quote.discountTagLabel,
        total: quote.total,
        tax: quote.tax,
        requiresFactura: quote.requiresFactura,
        exchangeRate: quote.exchangeRate,
        notes: quote.notes,
        items: quote.items.map((i) => ({
          product: i.product,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          total: i.total,
          discount: Number(i.discount),
          discountType: i.discountType,
        })),
      });
      const res = await fetch(`/api/quotes/${params.id}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pdfBase64 }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Error al enviar");
      }
      setSendSuccess("Presupuesto enviado por email correctamente");
      fetchQuote();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Error al enviar email");
    } finally {
      setSendingEmail(false);
    }
  }

  if (loading) return <div className="p-8">Cargando...</div>;
  if (!quote) return <div className="p-8">Presupuesto no encontrado</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href="/quotes"><Button variant="ghost" size="icon" aria-label="Volver a presupuestos"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <h1 className="text-2xl font-bold">Presupuesto #{quote.number}</h1>
        <Badge>{statusLabels[quote.status]}</Badge>
        {quote.sentAt && <Badge variant="default" className="gap-1"><Mail className="h-3 w-3" />Enviado</Badge>}
        {/* En el celular las acciones bajan a su propio renglón, a lo ancho. */}
        <div className="flex w-full gap-2 sm:ml-auto sm:w-auto [&>button]:max-sm:min-h-11 [&>button]:max-sm:flex-1">
          <Button variant="outline" size="sm" onClick={handleDownload}>
            <Download className="h-4 w-4 mr-1" />Descargar PDF
          </Button>
          {quote.status !== "CONVERTED" && (
            <Button variant="default" size="sm" onClick={handleSendEmail} disabled={sendingEmail}>
              <Send className="h-4 w-4 mr-1" />{sendingEmail ? "Enviando..." : "Enviar por Email"}
            </Button>
          )}
        </div>
      </div>

      {sendError && <div className="rounded-md bg-red-50 p-3 text-sm text-red-600">{sendError}</div>}
      {sendSuccess && <div className="rounded-md bg-green-50 p-3 text-sm text-green-600">{sendSuccess}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle>Información</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p><span className="text-muted-foreground">Cliente:</span> {quote.contact?.firstName} {quote.contact?.lastName}</p>
            <p><span className="text-muted-foreground">Empresa:</span> {quote.contact?.company || "-"}</p>
            <p><span className="text-muted-foreground">Fecha:</span> {formatDate(quote.createdAt)}</p>
            {quote.notes && <p><span className="text-muted-foreground">Notas:</span> {quote.notes}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Acciones</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {quote.status === "DRAFT" && (
              <Button className="w-full" variant="outline" onClick={() => updateStatus("SENT")}>Marcar como Enviado</Button>
            )}
            {(quote.status === "DRAFT" || quote.status === "SENT") && (
              <Button className="w-full" onClick={handleSendEmail} disabled={sendingEmail}>
                <Send className="h-4 w-4 mr-2" />{sendingEmail ? "Enviando..." : "Enviar por Email"}
              </Button>
            )}
            {quote.status === "SENT" && (
              <div className="flex gap-2">
                <Button className="flex-1" onClick={() => updateStatus("ACCEPTED")}>Aceptar</Button>
                <Button className="flex-1" variant="destructive" onClick={() => updateStatus("REJECTED")}>Rechazar</Button>
              </div>
            )}
            {quote.status === "ACCEPTED" && (
              <Button className="w-full" onClick={handleConvert} disabled={converting}>
                <ShoppingCart className="h-4 w-4 mr-2" />{converting ? "Convirtiendo..." : "Convertir a Venta"}
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Items</CardTitle></CardHeader>
        <CardContent>
          <ul className="divide-y md:hidden">
            {quote.items?.map((item) => (
              <li key={item.id} className="py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 text-sm font-medium">{item.product?.name}</p>
                  <p className="shrink-0 text-sm font-medium">{formatCurrency(item.total)}</p>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <span>{item.quantity} × {formatCurrency(item.unitPrice)}</span>
                  {item.product?.category && <span>{item.product.category}</span>}
                  {Number(item.discount) > 0 && (
                    <span className="text-primary">
                      -{item.discountType === "PERCENT" ? `${item.discount}%` : formatCurrency(item.discount)}
                    </span>
                  )}
                  {item.discountTagLabel && <TierLine item={item} format={formatCurrency} />}
                </div>
              </li>
            ))}
          </ul>
          <Table className="hidden md:table">
            <TableHeader>
              <TableRow>
                <TableHead>Producto</TableHead>
                <TableHead>Categoría</TableHead>
                <TableHead>Cantidad</TableHead>
                <TableHead>Precio Unit.</TableHead>
                <TableHead>Descuento</TableHead>
                <TableHead>Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {quote.items?.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>{item.product?.name}</TableCell>
                  <TableCell><Badge variant="outline">{item.product?.category}</Badge></TableCell>
                  <TableCell>{item.quantity}</TableCell>
                  <TableCell>{formatCurrency(item.unitPrice)}</TableCell>
                  <TableCell>
                    {Number(item.discount) > 0
                      ? item.discountType === "PERCENT" ? `${item.discount}%` : formatCurrency(item.discount)
                      : item.discountTagLabel ? null : "-"}
                    {item.discountTagLabel && <TierLine item={item} format={formatCurrency} />}
                  </TableCell>
                  <TableCell>{formatCurrency(item.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4 text-right space-y-1">
            {(Number(quote.discount) > 0 || (quote.requiresFactura && Number(quote.tax) > 0)) && (
              <p className="text-sm text-muted-foreground">Subtotal: {formatCurrency(quote.subtotal)}</p>
            )}
            {Number(quote.discount) > 0 && (
              <p className="text-sm font-medium text-primary">
                {quote.discountTagLabel ?? "Descuento"}: −{formatCurrency(quote.discount)}
              </p>
            )}
            {quote.requiresFactura && Number(quote.tax) > 0 && (
              <p className="text-sm text-muted-foreground">IVA (21%): {formatCurrency(quote.tax)}</p>
            )}
            <p className="text-xl font-bold">Total: {formatCurrency(quote.total)}</p>
            <div className="flex items-center justify-end gap-2 mt-3 rounded-md border border-border bg-muted p-3 text-sm text-muted-foreground">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {!(quote.requiresFactura && Number(quote.tax) > 0)
                ? "Los precios expresados en la lista incluyen el IVA (21%)."
                : "Los precios unitarios no incluyen IVA (21%)."}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
