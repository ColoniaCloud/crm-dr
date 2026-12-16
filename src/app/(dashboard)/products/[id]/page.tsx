"use client";

import { canSeeFactoryCost } from "@/lib/money-visibility";
import { useState, useEffect, use } from "react";
import { WarrantyRollCoverage } from "@/components/products/warranty-roll-coverage";
import { MeterRollsCard } from "@/components/products/meter-rolls-card";
import { ProductSkuQr } from "@/components/products/product-sku-qr";
import { CategoryIcon } from "@/components/products/category-icon";
import { WebStatusBadge } from "@/components/products/web-status-badge";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { Discount, PriceTier } from "@/components/products/product-edit-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  ArrowLeft, Package, Plus, Send, QrCode, Pencil, Layers, Tag, Info, AlertTriangle,
} from "@/components/icons";
import { activePromoUsd, chargePriceUsd, formatArs, formatUsd } from "@/lib/pricing";
import { useCurrency } from "@/contexts/currency-context";

const CATEGORY_LABEL: Record<string, string> = {
  AUTOMOTIVE: "Automotriz",
  ARCHITECTURAL: "Arquitectónica",
  PPF: "PPF",
};

const ROLL_STATUS_LABEL: Record<string, string> = {
  IN_STOCK: "En stock",
  SOLD: "Vendido",
  IN_USE: "En uso",
  EXHAUSTED: "Agotado",
  VOIDED: "Anulado",
  OPEN: "Abierto (por metro)",
};

// ── Types ─────────────────────────────────────────────────────────────────────
interface ProductUnit {
  id: string;
  code: string;
  createdAt: string;
  saleItem: {
    sale: {
      id: string;
      number: number;
      status: string;
      total: string;
      contact: { firstName: string; lastName: string; company: string | null };
      payments: { amount: string }[];
    };
  } | null;
  warrantyRoll: {
    fullRollCode: string;
    status: string;
    installations: { activatedAt: string | null }[];
  } | null;
}

interface WarrantyConfig {
  id: string;
  rollWarrantyMonths: number;
  installWarrantyMonths: number;
  /** Null = sin límite (o producto de arquitectura, que nunca lo usa). */
  maxInstallations: number | null;
}

interface ProductDetail {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  brand: string | null;
  sku: string | null;
  factoryCode: string | null;
  shade: string | null;
  /** Metros. Prisma los manda como string (Decimal). */
  width: string | number | null;
  length: string | number | null;
  stock: number;
  minStock: number;
  /** Pesos que se cobran hoy por unidad (IVA incluido). Null sin precio o sin cotización. */
  price: number | null;
  listPriceUsd: number | null;
  promoPriceUsd: number | null;
  /** Por metro lineal: dólares y pesos de hoy. Null = no se vende por metro. */
  meterPriceUsd: number | null;
  meterPrice: number | null;
  cost: number | null;
  description: string | null;
  imageUrl: string | null;
  active: boolean;
  /** Catálogo de kristallfilm.com (src/lib/web-catalog.ts). */
  webPublished: boolean;
  webPriceAuto: boolean;
  webPriceUsd: string | number | null;
  webLine: string | null;
  webTier: string | null;
  technology: string | null;
  vlt: number | null;
  uvr: number | null;
  ir: number | null;
  thicknessValue: string | number | null;
  thicknessUnit: string | null;
  warrantyYears: number | null;
  discounts: Discount[];
  units: ProductUnit[];
  warrantyConfig: WarrantyConfig | null;
}

// ── Page ──────────────────────────────────────────────────────────────────────
export default function ProductDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { format: formatCurrency } = useCurrency();
  const { data: session } = useSession();
  // Costo landed y margen: solo SUPERADMIN (lib/money-visibility.ts).
  const canSeeCost = canSeeFactoryCost(session?.user?.role);
  const { id } = use(params);
  const router = useRouter();

  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Units
  const [addUnitsOpen, setAddUnitsOpen] = useState(false);
  const [unitsQty, setUnitsQty] = useState("1");
  const [addingUnits, setAddingUnits] = useState(false);
  const [newCodes, setNewCodes] = useState<string[]>([]);
  const [detachingUnitId, setDetachingUnitId] = useState<string | null>(null);

  // ── Fetch ───────────────────────────────────────────────────────────────────
  async function fetchProduct() {
    try {
      setLoading(true);
      const res = await fetch(`/api/products/${id}`);
      if (!res.ok) throw new Error("Producto no encontrado");
      const data: ProductDetail = await res.json();
      setProduct(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error desconocido");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { fetchProduct(); }, [id]);

  // ── Add units ───────────────────────────────────────────────────────────────
  async function handleAddUnits(e: React.FormEvent) {
    e.preventDefault();
    setAddingUnits(true);
    setNewCodes([]);
    try {
      const res = await fetch(`/api/products/${id}/units`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quantity: parseInt(unitsQty) || 1 }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Error al crear unidades");
      setNewCodes(json.codes ?? []);
      setUnitsQty("1");
      fetchProduct();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error");
    } finally {
      setAddingUnits(false);
    }
  }

  // ── Send / reassign unit (creates a Sale for this rollo) ──────────────────────
  function goToSaleForUnit(unit: ProductUnit) {
    router.push(`/sales?productId=${id}&unitId=${unit.id}&code=${encodeURIComponent(unit.code)}`);
  }

  async function handleReassignUnit(unit: ProductUnit) {
    const saleNumber = unit.saleItem?.sale.number;
    if (!confirm(`El rollo ${unit.code} ya está en la venta #${saleNumber}. ¿Quitarlo de esa venta para asignarlo a una nueva?`)) return;
    setDetachingUnitId(unit.id);
    try {
      const res = await fetch(`/api/products/${id}/units/${unit.id}/detach-sale`, { method: "POST" });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Error al reasignar");
      goToSaleForUnit(unit);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error");
    } finally {
      setDetachingUnitId(null);
    }
  }

  if (loading) return (
    <div className="flex justify-center items-center h-64">
      <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary" />
    </div>
  );

  if (error && !product) return (
    <div className="space-y-4">
      <Button variant="outline" onClick={() => router.back()} className="gap-2">
        <ArrowLeft size={16} /> Volver
      </Button>
      <div className="rounded-md bg-red-50 p-4 text-red-600">{error}</div>
    </div>
  );

  if (!product) return null;

  const lowStock = product.stock <= product.minStock;
  const promoUsd = activePromoUsd(product);
  const margin = canSeeCost && product.cost != null && product.price != null && product.price > 0
    ? { pct: ((product.price - product.cost) / product.price) * 100, abs: product.price - product.cost }
    : null;
  const rollSize = Number(product.width) > 0 && Number(product.length) > 0
    ? `${Number(product.length).toLocaleString("es-AR", { maximumFractionDigits: 2 })} m × ${Number(product.width).toLocaleString("es-AR", { maximumFractionDigits: 2 })} m`
    : null;
  const tiers = (product as ProductDetail & { priceTiers?: PriceTier[] }).priceTiers ?? [];
  const packTiers = tiers.filter((t) => t.tierType === "PACK");
  const volumeTiers = tiers.filter((t) => t.tierType === "VOLUME");

  return (
    <div className="space-y-6 pb-10">

      {/* ── Encabezado: quién es el producto y la acción principal (Editar) ── */}
      <header className="space-y-4">
        <button
          onClick={() => router.back()}
          className="-ml-1 inline-flex min-h-9 items-center gap-1.5 rounded-md px-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft size={16} /> Volver a productos
        </button>

        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <div className="h-20 w-20 shrink-0 overflow-hidden rounded-xl border bg-muted sm:h-24 sm:w-24">
              {product.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={product.imageUrl} alt={product.name} className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  <Package size={28} className="text-muted-foreground/60" />
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-2">
              <h1 className="text-balance text-2xl font-bold leading-tight tracking-tight sm:text-3xl">{product.name}</h1>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                  <CategoryIcon category={product.category} className="h-7 w-7" />
                  {CATEGORY_LABEL[product.category] ?? product.category}
                  {product.subcategory && <span>· {product.subcategory}</span>}
                </span>
                <WebStatusBadge product={product} />
                {!product.active && <Badge variant="secondary" className="font-medium">Desactivado</Badge>}
                {lowStock && <Badge variant="destructive" className="font-medium">Stock bajo</Badge>}
              </div>
            </div>
          </div>

          <Button asChild size="lg" className="h-11 w-full gap-2 sm:w-auto sm:shrink-0">
            <Link href={`/products/${id}/edit`}>
              <Pencil size={16} />
              Editar producto
            </Link>
          </Button>
        </div>
      </header>

      {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-600">{error}</div>}

      {/* En el celular el precio y el stock van primero: es lo que se viene a consultar. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">

        {/* ── Columna lateral: datos puntuales ── */}
        <aside className="space-y-6 lg:col-start-2 lg:row-start-1">
          <Card className="gap-0 py-0">
            <div className="border-b px-5 py-5">
              <p className="text-xs font-medium text-muted-foreground">
                {promoUsd !== null ? "Precio promocional" : "Precio de lista"} · IVA incluido
              </p>
              {product.listPriceUsd !== null ? (
                <>
                  <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-3xl font-semibold tabular-nums tracking-tight">
                    {formatUsd(promoUsd ?? product.listPriceUsd)}
                    {promoUsd !== null && (
                      <span className="text-base font-normal text-muted-foreground line-through">{formatUsd(product.listPriceUsd)}</span>
                    )}
                  </p>
                  {product.price !== null && (
                    <p className="mt-1 text-sm text-muted-foreground tabular-nums">{formatArs(product.price)} al dólar BNA</p>
                  )}
                </>
              ) : (
                <p className="mt-1 text-xl font-medium text-muted-foreground">Sin precio</p>
              )}
            </div>
            <dl className="divide-y px-5">
              {product.meterPriceUsd !== null && (
                <DataRow label="Precio por metro">
                  {formatUsd(product.meterPriceUsd)}
                  {product.meterPrice !== null && <span className="ml-1 font-normal text-muted-foreground">· {formatArs(product.meterPrice)}</span>}
                </DataRow>
              )}
              <DataRow label="Stock">
                <span className={lowStock ? "font-semibold text-destructive" : ""}>{product.stock}</span>
                <span className="ml-1 font-normal text-muted-foreground">/ {product.minStock} mín.</span>
              </DataRow>
              {canSeeCost && product.cost != null && (
                <DataRow label="Costo landed">{formatCurrency(product.cost)}</DataRow>
              )}
              {margin && (
                <DataRow label="Margen">
                  <span className="text-emerald-600 dark:text-emerald-400">{margin.pct.toFixed(1)}%</span>
                  <span className="ml-1 font-normal text-muted-foreground">({formatCurrency(margin.abs)})</span>
                </DataRow>
              )}
            </dl>
            <div className="h-1" />
          </Card>

          <Card className="gap-0 py-0">
            <CardHeader className="px-5 pb-1 pt-5"><CardTitle className="text-sm font-semibold">Identificación</CardTitle></CardHeader>
            <dl className="divide-y px-5 pb-2">
              <DataRow label="SKU">{product.sku ? <code className="font-mono text-[13px]">{product.sku}</code> : <Empty />}</DataRow>
              <DataRow label="Cód. fábrica">{product.factoryCode ? <code className="font-mono text-[13px]">{product.factoryCode}</code> : <Empty />}</DataRow>
              <DataRow label="Marca">{product.brand ?? <Empty />}</DataRow>
              <DataRow label="Tonalidad">{product.shade ? (/^\d+$/.test(product.shade) ? `${product.shade}%` : product.shade) : <Empty />}</DataRow>
              <DataRow label="Rollo">{rollSize ?? <Empty />}</DataRow>
              <DataRow label="Línea web">{product.webLine ?? <Empty />}</DataRow>
              <DataRow label="Garantía">
                {product.warrantyConfig
                  ? `${product.warrantyConfig.rollWarrantyMonths} / ${product.warrantyConfig.installWarrantyMonths} meses`
                  : <Empty />}
              </DataRow>
            </dl>
          </Card>

          <ProductSkuQr sku={product.sku} name={product.name} />
        </aside>

        {/* ── Columna principal ── */}
        <div className="min-w-0 space-y-6 lg:col-start-1 lg:row-start-1">

          {/* Descuentos */}
          {product.discounts.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Tag size={17} className="text-amber-500" /> Descuentos</CardTitle></CardHeader>
              <CardContent>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {product.discounts.map((d, i) => {
                    const base = chargePriceUsd(product) ?? 0;
                    const discountedPrice = d.type === "PERCENTAGE" ? base * (1 - d.value / 100) : base - d.value;
                    return (
                      <li key={i} className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{d.label || `Descuento ${i + 1}`}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            -{d.type === "PERCENTAGE" ? `${d.value}%` : formatUsd(Number(d.value))}
                          </p>
                        </div>
                        <p className="text-base font-semibold tabular-nums text-amber-600 dark:text-amber-400">{formatUsd(discountedPrice)}</p>
                      </li>
                    );
                  })}
                </ul>
              </CardContent>
            </Card>
          )}

          {/* Precios por pack / volumen */}
          {(packTiers.length > 0 || volumeTiers.length > 0) && (
            <div className="grid gap-6 sm:grid-cols-2">
              {packTiers.length > 0 && (
                <Card>
                  <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Package size={17} className="text-blue-500" /> Precios por pack</CardTitle></CardHeader>
                  <CardContent>
                    <ul className="space-y-2">
                      {packTiers.map((t, i) => (
                        <li key={i} className="flex items-center justify-between rounded-lg border px-4 py-2.5">
                          <span className="text-sm font-medium">{t.minQty} {t.minQty === 1 ? "rollo" : "rollos"}</span>
                          <span className="font-semibold tabular-nums">{formatUsd(Number(t.price))}</span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
              {volumeTiers.length > 0 && (
                <Card>
                  <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Layers size={17} className="text-green-500" /> Precios por volumen</CardTitle></CardHeader>
                  <CardContent>
                    <ul className="space-y-2">
                      {volumeTiers.map((t, i) => (
                        <li key={i} className="flex items-center justify-between rounded-lg border px-4 py-2.5">
                          <span className="text-sm font-medium">{t.minQty}+ unidades</span>
                          <span className="font-semibold tabular-nums">{formatUsd(Number(t.price))}/u</span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

      {/* ── Description ── */}
      {product?.description && (
        <Card>
          <CardHeader><CardTitle className="text-lg flex items-center gap-2"><Info size={18} className="text-primary" /> Descripción</CardTitle></CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap leading-relaxed">{product.description}</p>
          </CardContent>
        </Card>
      )}

      {/* Conciliación de rollos de garantía: va antes de las unidades porque
          es la pregunta previa — si el stock no tiene rollos detrás, generar
          códigos de trazabilidad no arregla que el Cliente no vea nada. */}
      {product && (
        <div className="mb-4">
          <WarrantyRollCoverage productId={product.id} />
        </div>
      )}

      {/* Venta por metro: solo si el producto tiene precio por metro. */}
      {product && product.meterPriceUsd !== null && (
        <div className="mb-4">
          <MeterRollsCard productId={product.id} onChange={fetchProduct} />
        </div>
      )}

      {/* ── Units section ── */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg flex items-center gap-2">
                <QrCode size={18} className="text-primary" />
                Unidades con código de trazabilidad
              </CardTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Cada unidad tiene un código único: <code className="bg-muted px-1 rounded text-xs">[SUBCATEGORÍA]-[TONALIDAD]-[SECUENCIA]</code>
              </p>
            </div>
            <Button
              onClick={() => {
                const gap = Math.max((product?.stock ?? 0) - (product?.units.length ?? 0), 0);
                setUnitsQty(String(gap || 1));
                setAddUnitsOpen(true);
                setNewCodes([]);
              }}
              className="gap-2"
            >
              <Plus size={16} /> Agregar unidades
            </Button>
          </div>
        </CardHeader>
        <CardContent>

          {/* Add units dialog */}
          <Dialog open={addUnitsOpen} onOpenChange={setAddUnitsOpen}>
            <DialogContent className="max-w-sm">
              <DialogHeader>
                <DialogTitle>Generar unidades</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleAddUnits} className="space-y-4">
                <div className="space-y-1">
                  <Label>Cantidad de unidades *</Label>
                  <Input type="number" min="1" max={Math.max((product?.stock ?? 0) - (product?.units.length ?? 0), 1)} value={unitsQty}
                    onChange={(e) => setUnitsQty(e.target.value)} required />
                  <p className="text-xs text-muted-foreground">
                    Se generará un código único por cada unidad. Stock actual: {product?.stock ?? 0}, con código: {product?.units.length ?? 0} — no se puede generar más de lo que falta para alcanzar el stock (esto no suma stock nuevo).
                  </p>
                </div>
                {product && !product.warrantyConfig && (
                  <div className="flex items-center gap-2 rounded-md border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-600">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Este producto no tiene garantía configurada — estos códigos serán solo de trazabilidad, sin garantía.
                  </div>
                )}
                {newCodes.length > 0 && (
                  <div className="rounded-md border p-3 space-y-1 max-h-40 overflow-y-auto">
                    <p className="text-xs font-medium text-green-700 mb-2">{"✓"} {newCodes.length} unidades creadas:</p>
                    {newCodes.map((code) => (
                      <code key={code} className="block text-xs bg-muted px-2 py-0.5 rounded font-mono">{code}</code>
                    ))}
                  </div>
                )}
                <DialogFooter>
                  <Button variant="outline" type="button" onClick={() => setAddUnitsOpen(false)}>Cerrar</Button>
                  <Button type="submit" disabled={addingUnits}>
                    {addingUnits ? "Generando..." : "Generar"}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>


          {/* Units table */}
          {!product?.units?.length ? (
            <div className="text-center py-12 text-muted-foreground">
              <Package size={40} className="mx-auto mb-3 opacity-30" />
              <p className="text-sm">Sin unidades generadas aún. Hacé clic en &quot;Agregar unidades&quot; para comenzar.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Código</TableHead>
                    <TableHead>Garantía</TableHead>
                    <TableHead>Venta</TableHead>
                    <TableHead>Fecha creación</TableHead>
                    <TableHead>Acción</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {product.units.map((unit) => {
                    const sale = unit.saleItem?.sale;
                    const paidAmount = sale ? sale.payments.reduce((s, p) => s + Number(p.amount), 0) : 0;
                    const isPaidComplete = sale ? paidAmount >= Number(sale.total) : false;
                    const hasActivatedWarranty = unit.warrantyRoll?.installations.some((i) => i.activatedAt) ?? false;
                    const isLocked = isPaidComplete || hasActivatedWarranty;

                    return (
                      <TableRow key={unit.id}>
                        <TableCell>
                          <code className="text-xs font-mono bg-muted px-2 py-0.5 rounded font-bold tracking-wide">
                            {unit.code}
                          </code>
                        </TableCell>
                        <TableCell>
                          {!product.warrantyConfig ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : !unit.warrantyRoll ? (
                            <span className="text-xs text-muted-foreground italic">Sin rollo</span>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <code className="text-[10px] font-mono bg-muted px-1.5 py-0.5 rounded">
                                {unit.warrantyRoll.fullRollCode}
                              </code>
                              <Badge variant="secondary" className="text-[10px]">
                                {ROLL_STATUS_LABEL[unit.warrantyRoll.status] ?? unit.warrantyRoll.status}
                              </Badge>
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          {sale ? (
                            <div>
                              <p className="text-sm font-medium">
                                #{sale.number} — {sale.contact.company || `${sale.contact.firstName} ${sale.contact.lastName}`}
                              </p>
                              {isLocked && (
                                <p className="text-xs text-muted-foreground">
                                  {isPaidComplete ? "Pagado" : "Garantía activada"}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground italic">Sin vender</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {new Date(unit.createdAt).toLocaleDateString("es-AR")}
                        </TableCell>
                        <TableCell>
                          {!sale ? (
                            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => goToSaleForUnit(unit)}>
                              <Send size={13} />
                              Enviar a
                            </Button>
                          ) : isLocked ? (
                            <span className="text-xs text-muted-foreground italic">Bloqueado</span>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              className="gap-1.5"
                              disabled={detachingUnitId === unit.id}
                              onClick={() => handleReassignUnit(unit)}
                            >
                              <Send size={13} />
                              {detachingUnitId === unit.id ? "Reasignando..." : "Reasignar"}
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {/* Summary */}
          {product && product.units.length > 0 && (
            <div className="mt-4 flex items-center gap-6 text-sm text-muted-foreground border-t pt-4">
              <span>Total: <strong className="text-foreground">{product.units.length}</strong> unidades</span>
              <span>Vendidas: <strong className="text-foreground">{product.units.filter((u) => u.saleItem).length}</strong></span>
              <span>Disponibles: <strong className="text-green-600">{product.units.filter((u) => !u.saleItem).length}</strong></span>
            </div>
          )}
        </CardContent>
      </Card>
        </div>
      </div>

    </div>
  );
}

/** Una fila de «etiqueta — valor» de las fichas laterales. */
function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right text-sm font-medium tabular-nums">{children}</dd>
    </div>
  );
}

const Empty = () => <span className="font-normal text-muted-foreground/60">—</span>;
