"use client";

import { canSeeFactoryCost } from "@/lib/money-visibility";
import { useState, useEffect, useRef, use } from "react";
import { WarrantyRollCoverage } from "@/components/products/warranty-roll-coverage";
import { ProductSkuQr } from "@/components/products/product-sku-qr";
import { WebLineLogoField } from "@/components/products/web-line-logo-field";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ArrowLeft, Package, Sparkles, Plus, Trash2, Send, QrCode, Check, ImagePlus,
  Pencil, DollarSign, Layers, Tag, BarChart3, Info, AlertTriangle, Globe,
} from "@/components/icons";
import { Switch } from "@/components/ui/switch";
import { UsdPriceField, UsdRateNote } from "@/components/products/usd-price-field";
import { activePromoUsd, chargePriceUsd, formatArs, formatUsd, positive, webPrices } from "@/lib/pricing";
import { useCurrency } from "@/contexts/currency-context";
import { similarExistingLine, suggestWebFields, type SuggestedField } from "@/lib/web-catalog-suggest";

type WebSuggestedSources = Partial<Record<SuggestedField, string>>;

// ── Constants ─────────────────────────────────────────────────────────────────
const SUBCATEGORIES: Record<string, { value: string; label: string }[]> = {
  AUTOMOTIVE: [
    { value: "PREMIUM", label: "Premium" },
    { value: "NANOCERAMIC", label: "Nanoceramic" },
    { value: "NANOCARBON", label: "Nanocarbon" },
    { value: "SAFETY", label: "Safety" },
    { value: "PPF", label: "PPF" },
  ],
  ARCHITECTURAL: [
    { value: "SOLAR", label: "Solar" },
    { value: "DECORATIVE", label: "Decorativa" },
    { value: "SAFETY", label: "Safety" },
    { value: "FROSTED", label: "Esmerilada" },
  ],
  PPF: [
    { value: "GLOSS", label: "Gloss" },
    { value: "MATTE", label: "Matte" },
    { value: "SATIN", label: "Satin" },
  ],
};

/** Campos del catálogo web, vacíos. Los valores son texto porque viven en inputs. */
const EMPTY_WEB_FORM = {
  webPublished: false, webPriceAuto: true, webPriceUsd: "", webLine: "", webTier: "", technology: "",
  vlt: "", uvr: "", ir: "", thicknessValue: "", thicknessUnit: "", warrantyYears: "",
};

/** Mismo criterio que isKristallBrand() en src/lib/web-catalog.ts. */
const esMarcaKristall = (brand: string) => brand.toLowerCase().includes("kristall");

/** Valor del select para «no aplica»: Radix no acepta "" como valor de un ítem. */
const SIN_TONALIDAD = "__sin_tonalidad__";

const SHADE_OPTIONS = Array.from({ length: 15 }, (_, i) => {
  const val = String((i + 1) * 5).padStart(2, "0");
  return { value: val, label: `${val}%` };
});

const CATEGORY_LABEL: Record<string, string> = {
  AUTOMOTIVE: "Automotriz",
  ARCHITECTURAL: "Arquitectónica",
  PPF: "PPF",
};

const CATEGORY_COLORS: Record<string, string> = {
  AUTOMOTIVE: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300",
  ARCHITECTURAL: "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300",
  PPF: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
};

const ROLL_STATUS_LABEL: Record<string, string> = {
  IN_STOCK: "En stock",
  SOLD: "Vendido",
  IN_USE: "En uso",
  EXHAUSTED: "Agotado",
  VOIDED: "Anulado",
};

// ── Types ─────────────────────────────────────────────────────────────────────
interface Discount {
  id?: string;
  type: "FIXED" | "PERCENTAGE";
  value: number;
  label: string;
}

interface PriceTier {
  id?: string;
  tierType: "PACK" | "VOLUME";
  minQty: number;
  price: number;
}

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
  const isAdmin = session?.user?.role === "ADMIN" || session?.user?.role === "SUPERADMIN";
  // Costo landed y margen: solo SUPERADMIN (lib/money-visibility.ts).
  const canSeeCost = canSeeFactoryCost(session?.user?.role);
  const { id } = use(params);
  const router = useRouter();

  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveOk, setSaveOk] = useState(false);

  // Edit modal
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState({
    name: "", category: "AUTOMOTIVE", subcategory: "", brand: "", sku: "", factoryCode: "", width: "", length: "",
    shade: "", stock: "0", minStock: "0", listPriceUsd: "", promoPriceUsd: "", cost: "", description: "", imageUrl: "",
    warrantyEnabled: false, rollWarrantyMonths: "24", installWarrantyMonths: "12", maxInstallations: "15",
    ...EMPTY_WEB_FORM,
  });
  /** Campos web que se completaron solos al abrir, y de dónde salió cada uno. */
  const [webSuggested, setWebSuggested] = useState<WebSuggestedSources>({});
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [priceTiers, setPriceTiers] = useState<PriceTier[]>([]);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [improvingDesc, setImprovingDesc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
      populateForm(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error desconocido");
    } finally {
      setLoading(false);
    }
  }

  function populateForm(data: ProductDetail) {
    const webNow = {
      vlt: data.vlt != null ? String(data.vlt) : "",
      technology: data.technology ?? "",
      warrantyYears: data.warrantyYears != null ? String(data.warrantyYears) : "",
    };
    // Campos web vacíos: se completan con lo que la ficha ya dice (lib/web-catalog-suggest.ts).
    const suggestions = suggestWebFields(data, webNow);
    setWebSuggested(
      Object.fromEntries(Object.entries(suggestions).map(([k, s]) => [k, s.source])) as WebSuggestedSources,
    );
    setForm({
      name: data.name,
      category: data.category,
      subcategory: data.subcategory ?? "",
      brand: data.brand ?? "",
      sku: data.sku ?? "",
      factoryCode: data.factoryCode ?? "",
      width: data.width != null ? String(data.width) : "",
      length: data.length != null ? String(data.length) : "",
      shade: data.shade ?? "",
      stock: String(data.stock),
      minStock: String(data.minStock),
      listPriceUsd: data.listPriceUsd != null ? String(data.listPriceUsd) : "",
      promoPriceUsd: data.promoPriceUsd != null ? String(data.promoPriceUsd) : "",
      cost: data.cost != null ? String(data.cost) : "",
      description: data.description ?? "",
      imageUrl: data.imageUrl ?? "",
      warrantyEnabled: !!data.warrantyConfig,
      rollWarrantyMonths: String(data.warrantyConfig?.rollWarrantyMonths ?? 24),
      installWarrantyMonths: String(data.warrantyConfig?.installWarrantyMonths ?? 12),
      // Sin config: el default de 15. Config con null: sin límite, campo vacío.
      maxInstallations: data.warrantyConfig ? String(data.warrantyConfig.maxInstallations ?? "") : "15",
      webPublished: data.webPublished,
      webPriceAuto: data.webPriceAuto,
      webPriceUsd: data.webPriceUsd != null ? String(data.webPriceUsd) : "",
      webLine: data.webLine ?? "",
      webTier: data.webTier ?? "",
      technology: suggestions.technology?.value ?? webNow.technology,
      vlt: suggestions.vlt?.value ?? webNow.vlt,
      uvr: data.uvr != null ? String(data.uvr) : "",
      ir: data.ir != null ? String(data.ir) : "",
      thicknessValue: data.thicknessValue != null ? String(Number(data.thicknessValue)) : "",
      thicknessUnit: data.thicknessUnit ?? "",
      warrantyYears: suggestions.warrantyYears?.value ?? webNow.warrantyYears,
    });
    setDiscounts(data.discounts.map((d) => ({ ...d, value: Number(d.value), label: d.label ?? "" })));
    const rawTiers = (data as ProductDetail & { priceTiers?: PriceTier[] }).priceTiers ?? [];
    setPriceTiers(rawTiers.map((t) => ({ ...t, price: Number(t.price) })));
    if (data.imageUrl) setImagePreview(data.imageUrl);
  }

  useEffect(() => { fetchProduct(); }, [id]);

  function openEditModal() {
    if (product) populateForm(product);
    setEditOpen(true);
  }

  // ── Save product ────────────────────────────────────────────────────────────
  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/products/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          category: form.category,
          subcategory: form.subcategory || null,
          brand: form.brand || null,
          sku: form.sku.trim() || null,
          factoryCode: form.factoryCode || null,
          width: form.width ? parseFloat(form.width) : null,
          length: form.length ? parseFloat(form.length) : null,
          shade: form.shade || null,
          stock: parseInt(form.stock) || 0,
          minStock: parseInt(form.minStock) || 0,
          listPriceUsd: parseFloat(form.listPriceUsd) || 0,
          promoPriceUsd: form.promoPriceUsd ? parseFloat(form.promoPriceUsd) : null,
          cost: form.cost ? parseFloat(form.cost) : null,
          description: form.description || null,
          imageUrl: form.imageUrl || null,
          webPublished: form.webPublished,
          webPriceAuto: form.webPriceAuto,
          webPriceUsd: form.webPriceUsd || null,
          webLine: form.webLine,
          webTier: form.webTier || null,
          technology: form.technology,
          vlt: form.vlt,
          uvr: form.uvr,
          ir: form.ir,
          thicknessValue: form.thicknessValue || null,
          thicknessUnit: form.thicknessUnit || null,
          warrantyYears: form.warrantyYears,
          discounts: discounts.filter((d) => d.value > 0),
          priceTiers: priceTiers.filter((t) => t.price > 0 && t.minQty > 0),
          warrantyConfig: form.warrantyEnabled
            ? {
                rollWarrantyMonths: parseInt(form.rollWarrantyMonths) || 24,
                installWarrantyMonths: parseInt(form.installWarrantyMonths) || 12,
                // Vacío = sin límite.
                maxInstallations: parseInt(form.maxInstallations) || null,
              }
            : null,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "Error al guardar");
      }
      setSaveOk(true);
      setTimeout(() => { setSaveOk(false); setEditOpen(false); }, 1200);
      fetchProduct();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al guardar");
    } finally {
      setSaving(false);
    }
  }

  // ── Image (crop & resize to 750×750) ──────────────────────────────────────
  function processImageFile(file: File) {
    if (!file.type.startsWith("image/")) return;
    const img = new Image();
    img.onload = () => {
      const size = 750;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d")!;
      const min = Math.min(img.width, img.height);
      const sx = (img.width - min) / 2;
      const sy = (img.height - min) / 2;
      ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
      const b64 = canvas.toDataURL("image/jpeg", 0.85);
      setForm((f) => ({ ...f, imageUrl: b64 }));
      setImagePreview(b64);
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
  }

  function handleImageFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) processImageFile(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) processImageFile(file);
  }

  // ── AI description ──────────────────────────────────────────────────────────
  async function improveDescription() {
    setImprovingDesc(true);
    try {
      const res = await fetch("/api/ai/describe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: form.description,
          productName: form.name,
          category: CATEGORY_LABEL[form.category],
          subcategory: form.subcategory,
          shade: form.shade,
          brand: form.brand,
        }),
      });
      const json = await res.json();
      if (res.ok && json.description) setForm((f) => ({ ...f, description: json.description }));
    } catch { /* silent */ }
    finally { setImprovingDesc(false); }
  }

  // ── Discounts ───────────────────────────────────────────────────────────────
  function addDiscount() { setDiscounts((d) => [...d, { type: "PERCENTAGE", value: 0, label: "" }]); }
  function removeDiscount(idx: number) { setDiscounts((d) => d.filter((_, i) => i !== idx)); }
  function updateDiscount(idx: number, patch: Partial<Discount>) {
    setDiscounts((d) => d.map((item, i) => i === idx ? { ...item, ...patch } : item));
  }

  // ── Price Tiers ─────────────────────────────────────────────────────────────
  function addPriceTier(tierType: "PACK" | "VOLUME") {
    setPriceTiers((t) => [...t, { tierType, minQty: 1, price: 0 }]);
  }
  function removePriceTier(idx: number) { setPriceTiers((t) => t.filter((_, i) => i !== idx)); }
  function updatePriceTier(idx: number, patch: Partial<PriceTier>) {
    setPriceTiers((t) => t.map((item, i) => i === idx ? { ...item, ...patch } : item));
  }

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

  const isPPF = form.category === "AUTOMOTIVE" && form.subcategory === "PPF";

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

  return (
    <div className="space-y-6 pb-10">

      {/* ── Hero ── */}
      <div className="relative rounded-xl overflow-hidden">
        {/* Background image */}
        {product?.imageUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={product.imageUrl}
              alt={product.name}
              className="absolute inset-0 w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/60 to-black/90" />
          </>
        ) : (
          <div className="absolute inset-0 bg-gradient-to-b from-zinc-800 to-zinc-950" />
        )}

        {/* Hero content */}
        <div className="relative z-10 px-6 py-10 md:px-10 md:py-14">
          <button
            onClick={() => router.back()}
            className="flex items-center gap-1.5 text-sm text-white/70 hover:text-white transition-colors mb-6"
          >
            <ArrowLeft size={16} /> Volver a productos
          </button>

          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-3xl md:text-4xl font-bold text-white">{product?.name}</h1>
              <div className="flex flex-wrap items-center gap-2 mt-3">
                <Badge className={`text-xs border-0 ${CATEGORY_COLORS[product?.category ?? ""] ?? ""}`}>
                  {CATEGORY_LABEL[product?.category ?? ""] ?? product?.category}
                </Badge>
                {product?.subcategory && (
                  <Badge variant="secondary" className="text-xs">{product.subcategory}</Badge>
                )}
                {product?.webPublished && (
                  <Badge variant="outline" className="text-xs text-white/80 border-white/30 gap-1">
                    <Globe size={11} /> En kristallfilm.com
                  </Badge>
                )}
                {product?.brand && (
                  <Badge variant="outline" className="text-xs text-white/80 border-white/30">{product.brand}</Badge>
                )}
                {product?.sku && (
                  <Badge variant="outline" className="text-xs text-white/80 border-white/30">SKU: {product.sku}</Badge>
                )}
                {product?.factoryCode && (
                  <Badge variant="outline" className="text-xs text-white/80 border-white/30">Cód. fábrica: {product.factoryCode}</Badge>
                )}
                {product?.shade && (
                  <Badge variant="outline" className="text-xs text-white/80 border-white/30">Tonalidad: {product.shade}%</Badge>
                )}
                {product && product.stock <= product.minStock && (
                  <Badge variant="destructive" className="text-xs">Stock Bajo</Badge>
                )}
              </div>
              {product?.description && (
                <p className="text-white/70 text-sm mt-4 max-w-2xl line-clamp-2">{product.description}</p>
              )}
            </div>
            <Button onClick={openEditModal} className="gap-2 bg-white/15 hover:bg-white/25 backdrop-blur-sm text-white border border-white/20 shrink-0">
              <Pencil size={15} />
              Editar producto
            </Button>
          </div>
        </div>
      </div>

      {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-600">{error}</div>}

      {/* ── Info cards ── */}
      {product && (
        <TooltipProvider>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Tooltip>
              <TooltipTrigger asChild>
                <Card
                  className="relative overflow-hidden border border-zinc-800 cursor-default"
                  style={{ background: "radial-gradient(circle at top right, #27272a 0%, #000000 65%)" }}
                >
                  <CardContent className="flex flex-col items-center justify-center text-center py-6">
                    <div className="flex items-center gap-1.5 text-zinc-400 mb-2">
                      <DollarSign size={14} />
                      <span className="text-xs">Precio de lista (IVA incluido)</span>
                    </div>
                    <p className="text-2xl font-bold text-white">
                      {product.listPriceUsd !== null ? formatUsd(product.listPriceUsd) : "Sin precio"}
                    </p>
                    {activePromoUsd(product) !== null && (
                      <p className="mt-1 text-sm font-semibold text-amber-400">Promo {formatUsd(activePromoUsd(product)!)}</p>
                    )}
                    {product.price !== null && (
                      <p className="mt-1 text-xs text-zinc-400">{formatArs(product.price)} al dólar BNA</p>
                    )}
                  </CardContent>
                </Card>
              </TooltipTrigger>
              <TooltipContent>Dólares, con el IVA incluido. En pesos, lo que se cobra hoy por unidad.</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Card
                  className="relative overflow-hidden border border-zinc-800 cursor-default"
                  style={{ background: "radial-gradient(circle at top right, #27272a 0%, #000000 65%)" }}
                >
                  <CardContent className="flex flex-col items-center justify-center text-center py-6">
                    <div className="flex items-center gap-1.5 text-zinc-400 mb-2">
                      <Layers size={14} />
                      <span className="text-xs">Stock</span>
                    </div>
                    <p className={`text-2xl font-bold ${product.stock <= product.minStock ? "text-red-400" : "text-white"}`}>
                      {product.stock}
                      <span className="text-sm font-normal text-zinc-500 ml-1">/ {product.minStock} m&#237;n.</span>
                    </p>
                  </CardContent>
                </Card>
              </TooltipTrigger>
              <TooltipContent>Stock disponible</TooltipContent>
            </Tooltip>

            {canSeeCost && product.cost != null && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Card
                    className="relative overflow-hidden border border-zinc-800 cursor-default"
                    style={{ background: "radial-gradient(circle at top right, #27272a 0%, #000000 65%)" }}
                  >
                    <CardContent className="flex flex-col items-center justify-center text-center py-6">
                      <div className="flex items-center gap-1.5 text-zinc-400 mb-2">
                        <Tag size={14} />
                        <span className="text-xs">Costo landed</span>
                      </div>
                      <p className="text-2xl font-bold text-white">{formatCurrency(product.cost)}</p>
                    </CardContent>
                  </Card>
                </TooltipTrigger>
                <TooltipContent>Precio de costo del rollo en Argentina</TooltipContent>
              </Tooltip>
            )}

            {canSeeCost && product.cost != null && product.price != null && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Card
                    className="relative overflow-hidden border border-zinc-800 cursor-default"
                    style={{ background: "radial-gradient(circle at top right, #27272a 0%, #000000 65%)" }}
                  >
                    <CardContent className="flex flex-col items-center justify-center text-center py-6">
                      <div className="flex items-center gap-1.5 text-zinc-400 mb-2">
                        <BarChart3 size={14} />
                        <span className="text-xs">Margen</span>
                      </div>
                      <p className="text-2xl font-bold text-green-400">
                        {(((product.price - product.cost) / product.price) * 100).toFixed(1)}%
                        <span className="text-sm font-normal text-zinc-500 ml-1">
                          ({formatCurrency(product.price - product.cost)})
                        </span>
                      </p>
                    </CardContent>
                  </Card>
                </TooltipTrigger>
                <TooltipContent>Margen de ganancia</TooltipContent>
              </Tooltip>
            )}
          </div>
        </TooltipProvider>
      )}

      {/* ── QR del SKU: lo que va impreso en la caja y lee el POS ── */}
      {product && <ProductSkuQr sku={product.sku} name={product.name} />}

      {/* ── Discounts display ── */}
      {product && product.discounts.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-lg flex items-center gap-2"><Tag size={18} className="text-amber-500" /> Descuentos</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {product.discounts.map((d, i) => {
                const base = chargePriceUsd(product) ?? 0;
                const discountedPrice = d.type === "PERCENTAGE"
                  ? base * (1 - d.value / 100)
                  : base - d.value;
                return (
                  <div key={i} className="rounded-lg border p-4 flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium">{d.label || `Descuento ${i + 1}`}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        -{d.type === "PERCENTAGE" ? `${d.value}%` : formatUsd(Number(d.value))}
                      </p>
                    </div>
                    <p className="text-lg font-bold text-amber-600">{formatUsd(discountedPrice)}</p>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Price Tiers display ── */}
      {product && (product as ProductDetail & { priceTiers?: PriceTier[] }).priceTiers && (product as ProductDetail & { priceTiers?: PriceTier[] }).priceTiers!.length > 0 && (() => {
        const tiers = (product as ProductDetail & { priceTiers?: PriceTier[] }).priceTiers!;
        const packTiers = tiers.filter((t) => t.tierType === "PACK");
        const volumeTiers = tiers.filter((t) => t.tierType === "VOLUME");
        return (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {packTiers.length > 0 && (
              <Card>
                <CardHeader><CardTitle className="text-lg flex items-center gap-2"><Package size={18} className="text-blue-500" /> Precios por Pack</CardTitle></CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    {packTiers.map((t, i) => (
                      <div key={i} className="rounded-lg border p-3 flex items-center justify-between">
                        <span className="text-sm font-medium">{t.minQty} {t.minQty === 1 ? "rollo" : "rollos"}</span>
                        <span className="text-lg font-bold text-blue-600">{formatUsd(Number(t.price))}</span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
            {volumeTiers.length > 0 && (
              <Card>
                <CardHeader><CardTitle className="text-lg flex items-center gap-2"><Layers size={18} className="text-green-500" /> Precios por Volumen</CardTitle></CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    {volumeTiers.map((t, i) => (
                      <div key={i} className="rounded-lg border p-3 flex items-center justify-between">
                        <span className="text-sm font-medium">{t.minQty}+ unidades</span>
                        <span className="text-lg font-bold text-green-600">{formatUsd(Number(t.price))}/u</span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        );
      })()}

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

      {/* ── Edit Product Modal ── */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil size={16} className="text-primary" />
              Editar producto
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4">

            <div className="space-y-1">
              <Label>Nombre *</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Categoría *</Label>
                <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v, subcategory: "" })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="AUTOMOTIVE">Automotriz</SelectItem>
                    <SelectItem value="ARCHITECTURAL">Arquitectónica</SelectItem>
                    <SelectItem value="PPF">PPF</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Subcategoría</Label>
                <Select value={form.subcategory || undefined} onValueChange={(v) => setForm({ ...form, subcategory: v })}>
                  <SelectTrigger><SelectValue placeholder="Seleccionar..." /></SelectTrigger>
                  <SelectContent>
                    {(SUBCATEGORIES[form.category] ?? []).map((sub) => (
                      <SelectItem key={sub.value} value={sub.value}>{sub.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Tonalidad (VLT)</Label>
                {isPPF ? (
                  <Input value={form.shade} onChange={(e) => setForm({ ...form, shade: e.target.value })} placeholder="Ej: Gloss, Matte..." />
                ) : (
                  <Select
                    value={form.shade || SIN_TONALIDAD}
                    onValueChange={(v) => setForm({ ...form, shade: v === SIN_TONALIDAD ? "" : v })}
                  >
                    <SelectTrigger><SelectValue placeholder="Seleccionar..." /></SelectTrigger>
                    <SelectContent>
                      {/* No todas las láminas tienen VLT: una decorativa o una
                          esmerilada no se miden así. Sin esta opción, una vez
                          elegido un tono no había forma de volver a dejarlo vacío. */}
                      <SelectItem value={SIN_TONALIDAD}>Sin tonalidad / no aplica</SelectItem>
                      {SHADE_OPTIONS.map((s) => (
                        <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div className="space-y-1">
                <Label>Marca</Label>
                <Input value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>SKU</Label>
                <Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} placeholder="Código interno del rollo" />
              </div>
              <div className="space-y-1">
                <Label>Código de fábrica</Label>
                <Input value={form.factoryCode} onChange={(e) => setForm({ ...form, factoryCode: e.target.value })} placeholder="Código con el que el proveedor identifica el producto" />
              </div>
            </div>

            {/* Medidas del rollo. En arquitectura con garantía son obligatorias:
                los rollos se controlan por m² (ancho × largo), y sin medidas un
                rollo no puede generar instalaciones. */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Ancho del rollo (m){form.category === "ARCHITECTURAL" && form.warrantyEnabled && " *"}</Label>
                <Input
                  type="number" step="0.01" min="0" placeholder="Ej: 1.52"
                  value={form.width}
                  onChange={(e) => setForm({ ...form, width: e.target.value })}
                  required={form.category === "ARCHITECTURAL" && form.warrantyEnabled}
                />
              </div>
              <div className="space-y-1">
                <Label>Largo del rollo (m){form.category === "ARCHITECTURAL" && form.warrantyEnabled && " *"}</Label>
                <Input
                  type="number" step="0.01" min="0" placeholder="Ej: 30"
                  value={form.length}
                  onChange={(e) => setForm({ ...form, length: e.target.value })}
                  required={form.category === "ARCHITECTURAL" && form.warrantyEnabled}
                />
              </div>
              {Number(form.width) > 0 && Number(form.length) > 0 && (
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  Cada rollo trae {(Number(form.width) * Number(form.length)).toLocaleString("es-AR", { maximumFractionDigits: 2 })} m².
                  {form.category === "ARCHITECTURAL" && " Las instalaciones se generan hasta agotarlos."}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Stock</Label>
                <Input type="number" min="0" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Stock mínimo</Label>
                <Input type="number" min="0" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} />
              </div>
            </div>

            <div className="space-y-3 rounded-md border px-3 py-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <UsdPriceField
                  id="listPriceUsd"
                  label="Precio de lista * (IVA incluido)"
                  value={form.listPriceUsd}
                  onChange={(v) => setForm({ ...form, listPriceUsd: v })}
                  required
                />
                <UsdPriceField
                  id="promoPriceUsd"
                  label="Precio promocional (IVA incluido)"
                  value={form.promoPriceUsd}
                  onChange={(v) => setForm({ ...form, promoPriceUsd: v })}
                  placeholder="Opcional"
                  help={
                    Number(form.promoPriceUsd) > 0 && Number(form.promoPriceUsd) >= Number(form.listPriceUsd)
                      ? <span className="text-destructive">Tiene que ser menor al precio de lista.</span>
                      : "Si lo cargás, reemplaza al de lista en las ventas y en la web."
                  }
                />
              </div>
              <UsdRateNote />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {canSeeCost && (
                <div className="space-y-1">
                  <Label>Costo landed (ARS)</Label>
                  <Input type="number" step="0.01" min="0" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} placeholder="Opcional" />
                </div>
              )}
            </div>

            <WebCatalogSection form={form} setForm={setForm} suggested={webSuggested} setSuggested={setWebSuggested} />

            {/* Garantía */}
            <div className="space-y-2 rounded-md border px-3 py-3">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="warrantyEnabledEdit"
                  checked={form.warrantyEnabled}
                  onChange={(e) => setForm({ ...form, warrantyEnabled: e.target.checked })}
                  className="h-4 w-4"
                />
                <Label htmlFor="warrantyEnabledEdit" className="cursor-pointer">Este producto tiene garantía</Label>
              </div>
              {form.warrantyEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div className="space-y-1">
                    <Label className="text-xs">Meses garantía del rollo</Label>
                    <Input type="number" min="0" value={form.rollWarrantyMonths} onChange={(e) => setForm({ ...form, rollWarrantyMonths: e.target.value })} />
                    <p className="text-xs text-muted-foreground">Garantía del rollo entero sin fraccionar, válida solo para el taller o distribuidor.</p>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Meses garantía instalación</Label>
                    <Input type="number" min="0" value={form.installWarrantyMonths} onChange={(e) => setForm({ ...form, installWarrantyMonths: e.target.value })} />
                    <p className="text-xs text-muted-foreground">Garantía correspondiente al cliente final.</p>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Máx. instalaciones por rollo</Label>
                    <Input
                      type="number"
                      min="1"
                      placeholder="Sin límite"
                      value={form.maxInstallations}
                      onChange={(e) => setForm({ ...form, maxInstallations: e.target.value })}
                    />
                  </div>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                Activar garantía no genera códigos retroactivos para stock o unidades ya existentes — solo aplica a partir de la próxima entrada de stock.
              </p>
            </div>

            {/* Imagen */}
            <div className="space-y-1">
              <Label>Foto del producto</Label>
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                className="relative flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-muted-foreground/30 hover:border-primary/50 bg-muted/30 hover:bg-muted/50 transition-colors cursor-pointer py-8"
              >
                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleImageFile} className="hidden" />
                {imagePreview ? (
                  <div className="w-24 h-24 rounded-lg border overflow-hidden">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imagePreview} alt="preview" className="w-full h-full object-cover" />
                  </div>
                ) : (
                  <ImagePlus size={36} className="text-muted-foreground/50" />
                )}
                <p className="text-sm text-muted-foreground">Elige o arrastra la foto del producto aquí</p>
                <p className="text-xs text-muted-foreground/60">Ajusta el tamaño automáticamente a 750x750</p>
              </div>
            </div>

            {/* Descripción + IA */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label>Descripción</Label>
                <Button type="button" variant="outline" size="sm" onClick={improveDescription} disabled={improvingDesc} className="gap-1.5 h-7 text-xs">
                  <Sparkles size={13} className="text-primary" />
                  {improvingDesc ? "Procesando..." : "Mejorar con IA"}
                </Button>
              </div>
              <Textarea
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                rows={3}
                placeholder="Descripción técnica del producto..."
              />
            </div>

            {/* Descuentos */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Descuentos</Label>
                <Button type="button" variant="outline" size="sm" onClick={addDiscount} className="gap-1.5 h-7 text-xs">
                  <Plus size={12} /> Agregar
                </Button>
              </div>
              {discounts.length === 0 && <p className="text-xs text-muted-foreground">Sin descuentos.</p>}
              {discounts.map((discount, idx) => (
                <div key={idx} className="flex items-center gap-2 rounded-md border px-3 py-2">
                  <Input
                    placeholder="Etiqueta"
                    value={discount.label}
                    onChange={(e) => updateDiscount(idx, { label: e.target.value })}
                    className="h-7 text-xs border-0 px-0 focus-visible:ring-0 bg-transparent flex-1"
                  />
                  <Select value={discount.type} onValueChange={(v) => updateDiscount(idx, { type: v as "FIXED" | "PERCENTAGE" })}>
                    <SelectTrigger className="h-7 w-24 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PERCENTAGE">%</SelectItem>
                      <SelectItem value="FIXED">USD Fijo</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    type="number" step="0.01" min="0" value={discount.value}
                    onChange={(e) => updateDiscount(idx, { value: parseFloat(e.target.value) || 0 })}
                    className="h-7 w-20 text-xs"
                  />
                  <button type="button" onClick={() => removeDiscount(idx)} className="text-muted-foreground hover:text-destructive transition-colors">
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>

            {/* Precios por Pack / Volumen */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Precios por Pack / Volumen</Label>
                <div className="flex gap-1">
                  <Button type="button" variant="outline" size="sm" onClick={() => addPriceTier("PACK")} className="gap-1.5 h-7 text-xs">
                    <Plus size={12} /> Pack
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => addPriceTier("VOLUME")} className="gap-1.5 h-7 text-xs">
                    <Plus size={12} /> Volumen
                  </Button>
                </div>
              </div>
              {priceTiers.length === 0 && <p className="text-xs text-muted-foreground">Sin precios especiales.</p>}
              {priceTiers.map((tier, idx) => (
                <div key={idx} className="flex items-center gap-2 rounded-md border px-3 py-2">
                  <Badge variant="outline" className="text-xs shrink-0">{tier.tierType === "PACK" ? "Pack" : "Volumen"}</Badge>
                  <Input
                    type="number" min="1" value={tier.minQty}
                    onChange={(e) => updatePriceTier(idx, { minQty: parseInt(e.target.value) || 1 })}
                    className="h-7 w-20 text-xs"
                    placeholder="Cant."
                  />
                  <span className="text-xs text-muted-foreground shrink-0">{tier.tierType === "PACK" ? "uds → USD" : "uds+ → USD/u"}</span>
                  <Input
                    type="number" step="0.01" min="0" value={tier.price}
                    onChange={(e) => updatePriceTier(idx, { price: parseFloat(e.target.value) || 0 })}
                    className="h-7 w-24 text-xs"
                    placeholder="Precio"
                  />
                  <button type="button" onClick={() => removePriceTier(idx)} className="text-muted-foreground hover:text-destructive transition-colors">
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>

            {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-600">{error}</div>}

            <DialogFooter className="pt-2">
              <Button variant="outline" type="button" onClick={() => setEditOpen(false)}>Cancelar</Button>
              <Button type="submit" disabled={saving} className="gap-2">
                {saveOk ? <><Check size={16} /> Guardado</> : saving ? "Guardando..." : "Guardar cambios"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Catálogo de kristallfilm.com ───────────────────────────────────────────────
type WebForm = typeof EMPTY_WEB_FORM & { brand: string; sku: string; listPriceUsd: string; promoPriceUsd: string; category: string };

/**
 * «Publicar en la web», precio para la web y ficha técnica. Lo que se carga acá es lo
 * que muestra kristallfilm.com (y lo que leen Google y Meta), unos minutos
 * después de guardar. Ver src/lib/web-catalog.ts.
 */
function WebCatalogSection<F extends WebForm>({
  form, setForm, suggested, setSuggested,
}: {
  form: F;
  setForm: (f: F) => void;
  suggested: WebSuggestedSources;
  setSuggested: (s: WebSuggestedSources) => void;
}) {
  const set = (patch: Partial<WebForm>) => {
    setForm({ ...form, ...patch });
    // Lo que el usuario toca deja de ser una sugerencia.
    const touched = Object.keys(patch).filter((k) => k in suggested);
    if (touched.length) {
      const next = { ...suggested };
      for (const k of touched) delete next[k as SuggestedField];
      setSuggested(next);
    }
  };
  const lineas = useWebLines();
  const marcaOk = esMarcaKristall(form.brand);
  const faltaParaPublicar = !marcaOk
    ? "Solo se publican productos de marca Kristall (campo Marca)."
    : !form.sku.trim()
      ? "Necesita SKU: es el código y la dirección de su ficha en la web."
      : !form.webLine.trim()
        ? "Necesita la línea (ej. Klass, Keram X)."
        : null;
  const lista = positive(form.listPriceUsd);
  const listaTexto = lista !== null ? String(lista) : "";
  const enLaWeb = webPrices(form);

  return (
    <div className="space-y-3 rounded-md border px-3 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor="webPublished" className="flex items-center gap-1.5 cursor-pointer">
            <Globe size={14} className="text-primary" /> Publicar en kristallfilm.com
          </Label>
          <p id="webPublishedHelp" className="text-xs text-muted-foreground">
            {form.webPublished && faltaParaPublicar
              ? faltaParaPublicar
              : form.webPublished
                ? "Se ve en la web unos minutos después de guardar."
                : "Apagado, el producto no aparece en la web."}
          </p>
        </div>
        <Switch
          id="webPublished"
          checked={form.webPublished}
          onCheckedChange={(v) => set({ webPublished: v })}
          disabled={!form.webPublished && !marcaOk}
          aria-describedby="webPublishedHelp"
        />
      </div>

      {Object.keys(suggested).length > 0 && (
        <p className="flex items-start gap-1.5 rounded-md bg-primary/5 px-2.5 py-2 text-xs text-muted-foreground">
          <Sparkles size={13} className="mt-0.5 shrink-0 text-primary" />
          Completamos los campos marcados con los datos de la ficha. Revisalos: se guardan recién al apretar Guardar.
        </p>
      )}

      <UsdPriceField
        id="webPriceUsd"
        label="Precio en la web"
        value={form.webPriceAuto ? listaTexto : form.webPriceUsd}
        onChange={(v) => set({ webPriceUsd: v })}
        disabled={form.webPriceAuto}
        placeholder={form.webPriceAuto ? "Cargá el precio de lista" : "Vacío: el de lista"}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (!form.webPriceAuto) return set({ webPriceAuto: true, webPriceUsd: "" });
              // El campo arranca con el valor que se estaba viendo.
              set({ webPriceAuto: false, webPriceUsd: listaTexto });
              requestAnimationFrame(() => document.getElementById("webPriceUsd")?.focus());
            }}
          >
            {form.webPriceAuto ? "Editar precio para la web" : "Usar el precio de lista"}
          </Button>
        }
        help={
          !enLaWeb
            ? "Sin precio, la web dice «Consultá el precio»."
            : enLaWeb.antes !== null
              ? `En la web: ${formatUsd(enLaWeb.usd)} (promocional), con ${formatUsd(enLaWeb.antes)} tachado.`
              : form.webPriceAuto
                ? "Es el precio de lista."
                : "Precio propio de la web: no cambia cuando cambiás el de lista ni el promocional."
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <WebLineField
          value={form.webLine}
          onChange={(v) => set({ webLine: v })}
          lines={lineas}
          required={form.webPublished}
        />
        <div className="space-y-1">
          <Label className="text-xs">Gama</Label>
          <Select value={form.webTier || undefined} onValueChange={(v) => set({ webTier: v })}>
            <SelectTrigger><SelectValue placeholder="Seleccionar..." /></SelectTrigger>
            <SelectContent>
              <SelectItem value="standard">Standard</SelectItem>
              <SelectItem value="premium">Premium</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Tecnología</Label>
          <Input value={form.technology} onChange={(e) => set({ technology: e.target.value })} placeholder="Ej: Nano Ceramic" />
          <SuggestedHint source={suggested.technology} />
        </div>
      </div>

      {form.webLine.trim() && <WebLineLogoField lineName={form.webLine} />}

      <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
        <div className="space-y-1">
          <Label className="text-xs">VLT %</Label>
          <Input type="number" min="0" max="100" step="1" value={form.vlt} onChange={(e) => set({ vlt: e.target.value })} />
          <SuggestedHint source={suggested.vlt} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">UVR %</Label>
          <Input type="number" min="0" max="100" step="1" value={form.uvr} onChange={(e) => set({ uvr: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">IR %</Label>
          <Input type="number" min="0" max="100" step="1" value={form.ir} onChange={(e) => set({ ir: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Espesor</Label>
          <Input type="number" min="0" step="0.5" value={form.thicknessValue} onChange={(e) => set({ thicknessValue: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Unidad</Label>
          <Select value={form.thicknessUnit || undefined} onValueChange={(v) => set({ thicknessUnit: v })}>
            <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ply">ply</SelectItem>
              <SelectItem value="mil">mil</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Garantía (años)</Label>
          <Input type="number" min="0" step="1" value={form.warrantyYears} onChange={(e) => set({ warrantyYears: e.target.value })} />
          <SuggestedHint source={suggested.warrantyYears} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        La ficha técnica es la que muestra la web. La descripción y la foto de la web siguen siendo las del sitio.
      </p>
    </div>
  );
}

/** Debajo del campo: de dónde salió el valor sugerido. Abajo, para no desalinear los campos. */
function SuggestedHint({ source }: { source?: string }) {
  if (!source) return null;
  return <p className="text-[11px] leading-tight text-primary">de {source}</p>;
}

/** Líneas que ya usa algún producto. Null mientras carga o si falló (se escribe a mano). */
function useWebLines(): string[] | null {
  const [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/products/web-lines")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { lines?: { name: string }[] } | null) => {
        if (!cancelled && data?.lines) setLines(data.lines.map((l) => l.name));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return lines;
}

const OTRA_LINEA = "__otra_linea__";

/**
 * Línea del catálogo web: se elige de las que ya existen, o se escribe una
 * nueva. Si lo escrito es una línea existente con otra escritura («KeramX»),
 * ofrece usar la existente: dos escrituras parten la línea en dos en la web.
 */
function WebLineField({
  value, onChange, lines, required,
}: {
  value: string;
  onChange: (v: string) => void;
  lines: string[] | null;
  required: boolean;
}) {
  const [typing, setTyping] = useState(false);
  const enLista = !!lines && lines.includes(value);
  const showInput = lines === null || lines.length === 0 || typing || (!!value && !enLista);
  const parecida = lines ? similarExistingLine(value, lines) : null;
  const label = <Label className="text-xs">Línea{required && " *"}</Label>;

  if (!showInput) {
    return (
      <div className="space-y-1">
        {label}
        <Select
          value={value || undefined}
          onValueChange={(v) => {
            if (v === OTRA_LINEA) { setTyping(true); onChange(""); } else onChange(v);
          }}
        >
          <SelectTrigger><SelectValue placeholder="Seleccionar..." /></SelectTrigger>
          <SelectContent>
            {lines!.map((l) => <SelectItem key={l} value={l}>{l}</SelectItem>)}
            <SelectItem value={OTRA_LINEA}>
              <span className="flex items-center gap-1 text-primary"><Plus size={12} /> Línea nueva…</span>
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {label}
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Ej: Keram X"
        autoFocus={typing}
      />
      {parecida ? (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          Ya existe «{parecida}».{" "}
          <button
            type="button"
            className="underline underline-offset-2 font-medium"
            onClick={() => { onChange(parecida); setTyping(false); }}
          >
            Usar esa
          </button>
        </p>
      ) : lines && lines.length > 0 ? (
        <button
          type="button"
          className="text-xs text-muted-foreground underline underline-offset-2"
          onClick={() => { setTyping(false); onChange(""); }}
        >
          Elegir de la lista
        </button>
      ) : null}
    </div>
  );
}
