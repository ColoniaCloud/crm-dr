"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Check, ChevronDown, Globe, ImagePlus, Plus, Sparkles, Trash2 } from "@/components/icons";
import { UsdPriceField, UsdRateNote } from "@/components/products/usd-price-field";
import { WebLineLogoField } from "@/components/products/web-line-logo-field";
import { canSeeFactoryCost } from "@/lib/money-visibility";
import { formatUsd, positive, round2, webPrices } from "@/lib/pricing";
import { similarExistingLine, suggestWebFields, type SuggestedField } from "@/lib/web-catalog-suggest";

/**
 * Formulario de un producto, en pantalla completa: sirve para editar
 * (/products/[id]/edit, con `product`) y para crear (/products/new, con
 * `product={null}`). Antes la edición era un modal dentro de la ficha: en el
 * celular ocupaba casi 3,5 pantallas y un toque afuera lo cerraba con todo
 * lo cargado.
 */

export interface Discount {
  id?: string;
  type: "FIXED" | "PERCENTAGE";
  value: number;
  label: string;
}

export interface PriceTier {
  id?: string;
  tierType: "PACK" | "VOLUME";
  minQty: number;
  price: number;
}

/** Lo que el formulario necesita saber del producto: lo que devuelve GET /api/products/[id]. */
export interface ProductEditable {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  brand: string | null;
  sku: string | null;
  factoryCode: string | null;
  shade: string | null;
  width: string | number | null;
  length: string | number | null;
  stock: number;
  minStock: number;
  listPriceUsd: number | null;
  promoPriceUsd: number | null;
  /** Dólares por metro lineal. Null = no se vende por metro. */
  meterPriceUsd: number | null;
  costUsd: number | null;
  description: string | null;
  imageUrl: string | null;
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
  priceTiers?: PriceTier[];
  warrantyConfig: {
    rollWarrantyMonths: number;
    installWarrantyMonths: number;
    maxInstallations: number | null;
  } | null;
}

const CATEGORY_LABEL: Record<string, string> = {
  AUTOMOTIVE: "Automotriz",
  ARCHITECTURAL: "Arquitectónica",
  PPF: "PPF",
};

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
type WebFormFields = {
  webPublished: boolean; webPriceAuto: boolean; webPriceUsd: string; webLine: string; webTier: string; technology: string;
  vlt: string; uvr: string; ir: string; thicknessValue: string; thicknessUnit: string; warrantyYears: string;
};

/** Mismo criterio que isKristallBrand() en src/lib/web-catalog.ts. */
const esMarcaKristall = (brand: string) => brand.toLowerCase().includes("kristall");

/** Valor del select para «no aplica»: Radix no acepta "" como valor de un ítem. */
const SIN_TONALIDAD = "__sin_tonalidad__";

const SHADE_OPTIONS = Array.from({ length: 20 }, (_, i) => {
  const val = String((i + 1) * 5).padStart(2, "0");
  return { value: val, label: `${val}%` };
});


/** Un producto nuevo: todo vacío. Stock en 0 y sin garantía; el valor sin tope de instalaciones es el default de 15. */
const EMPTY_STATE = {
  form: {
    name: "", category: "AUTOMOTIVE", subcategory: "", brand: "", sku: "", factoryCode: "", width: "", length: "",
    shade: "", stock: "0", minStock: "0", listPriceUsd: "", promoPriceUsd: "", meterPriceUsd: "", costUsd: "", description: "", imageUrl: "",
    warrantyEnabled: false, rollWarrantyMonths: "24", installWarrantyMonths: "12", maxInstallations: "15",
    webPublished: false, webPriceAuto: true, webPriceUsd: "", webLine: "", webTier: "", technology: "",
    vlt: "", uvr: "", ir: "", thicknessValue: "", thicknessUnit: "", warrantyYears: "",
  },
  suggested: {} as WebSuggestedSources,
  discounts: [] as Discount[],
  priceTiers: [] as PriceTier[],
};

/** El formulario con los valores del producto. Los campos web vacíos se completan con lo que la ficha ya dice. */
function buildInitialState(data: ProductEditable | null) {
  if (!data) return EMPTY_STATE;
  const webNow = {
    vlt: data.vlt != null ? String(data.vlt) : "",
    technology: data.technology ?? "",
    warrantyYears: data.warrantyYears != null ? String(data.warrantyYears) : "",
  };
  const suggestions = suggestWebFields(data, webNow);
  const suggested = Object.fromEntries(
    Object.entries(suggestions).map(([k, s]) => [k, s.source]),
  ) as WebSuggestedSources;
  const form = {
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
    meterPriceUsd: data.meterPriceUsd != null ? String(data.meterPriceUsd) : "",
    costUsd: data.costUsd != null ? String(data.costUsd) : "",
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
  };
  const discounts: Discount[] = data.discounts.map((d) => ({ ...d, value: Number(d.value), label: d.label ?? "" }));
  const priceTiers: PriceTier[] = (data.priceTiers ?? []).map((t) => ({ ...t, price: Number(t.price) }));
  return { form, suggested, discounts, priceTiers };
}

/** Una sección plegable del formulario. Abierta por defecto: plegar es para quien quiere acortar la página. */
function Section({
  title, hint, defaultOpen = true, children,
}: { title: string; hint?: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <details open={defaultOpen} className="group rounded-xl border bg-card">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-base font-semibold">{title}</span>
          {hint && <span className="block text-sm text-muted-foreground">{hint}</span>}
        </span>
        <ChevronDown size={18} className="shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-4 border-t px-5 py-5">{children}</div>
    </details>
  );
}

export function ProductEditForm({
  product, onSaved, onCancel,
}: {
  /** El producto a editar, o null para crear uno nuevo. */
  product: ProductEditable | null;
  /** Se llama después de guardar, con el id del producto (el nuevo, si se creó). */
  onSaved: (saved: { id: string }) => void;
  onCancel: () => void;
}) {
  const isCreate = product === null;
  const { data: session } = useSession();
  // Costo landed: solo SUPERADMIN (lib/money-visibility.ts).
  const canSeeCost = canSeeFactoryCost(session?.user?.role);

  const initial = useMemo(() => buildInitialState(product), [product]);
  const [form, setForm] = useState(initial.form);
  const [webSuggested, setWebSuggested] = useState<WebSuggestedSources>(initial.suggested);
  const [discounts, setDiscounts] = useState<Discount[]>(initial.discounts);
  const [priceTiers, setPriceTiers] = useState<PriceTier[]>(initial.priceTiers);
  const [improvingDesc, setImprovingDesc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveOk, setSaveOk] = useState(false);
  const [error, setError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Hay cambios sin guardar si lo que se ve difiere de lo que se cargó al abrir.
  const [baseline, setBaseline] = useState(() =>
    JSON.stringify({ form: initial.form, discounts: initial.discounts, priceTiers: initial.priceTiers }),
  );
  const dirty = JSON.stringify({ form, discounts, priceTiers }) !== baseline;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const isPPF = form.category === "AUTOMOTIVE" && form.subcategory === "PPF";

  function cancel() {
    if (dirty && !confirm("Tenés cambios sin guardar. ¿Salir igual?")) return;
    onCancel();
  }

  // Un campo obligatorio dentro de una sección plegada no se puede enfocar y el
  // navegador no avisa: antes de mostrar el error, se abren todas.
  function openAllSections() {
    formRef.current?.querySelectorAll("details").forEach((d) => { d.open = true; });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const res = await fetch(isCreate ? "/api/products" : `/api/products/${product.id}`, {
        method: isCreate ? "POST" : "PATCH",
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
          meterPriceUsd: form.meterPriceUsd ? parseFloat(form.meterPriceUsd) : null,
          costUsd: form.costUsd ? parseFloat(form.costUsd) : null,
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
        throw new Error(data?.error ?? (isCreate ? "Error al crear el producto" : "Error al guardar"));
      }
      const saved = (await res.json().catch(() => null)) as { id?: string } | null;
      const savedId = saved?.id ?? product?.id;
      if (!savedId) throw new Error("El producto se guardó pero no pude abrirlo. Volvé a la lista.");
      // Lo guardado pasa a ser lo «sin cambios»: así al salir no pregunta.
      setBaseline(JSON.stringify({ form, discounts, priceTiers }));
      setSaveOk(true);
      setTimeout(() => onSaved({ id: savedId }), 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : isCreate ? "Error al crear el producto" : "Error al guardar");
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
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

  return (
    <form ref={formRef} onSubmit={handleSave} onInvalidCapture={openAllSections} className="space-y-4">

      <Section title="Datos del producto" hint="Nombre, categoría, marca y códigos">
        <div className="space-y-1">
              <Label>Nombre *</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder={isCreate ? "Ej: Lámina Premium Negro" : undefined} />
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

            
      </Section>

      <Section title="Foto y descripción">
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
                {form.imageUrl ? (
                  <div className="w-24 h-24 rounded-lg border overflow-hidden">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={form.imageUrl} alt="preview" className="w-full h-full object-cover" />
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

            
      </Section>

      <Section title="Rollo y stock" hint="Medidas del rollo y stock mínimo">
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
                <Label>{isCreate ? "Stock inicial" : "Stock"}</Label>
                <Input type="number" min="0" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Stock mínimo</Label>
                <Input type="number" min="0" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} />
              </div>
            </div>

            
      </Section>

      <Section title="Precios y descuentos" hint="En dólares, con IVA incluido">
        <div className="space-y-3">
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
                <UsdPriceField
                  id="meterPriceUsd"
                  label="Precio por metro (IVA incluido)"
                  value={form.meterPriceUsd}
                  onChange={(v) => setForm({ ...form, meterPriceUsd: v })}
                  placeholder="Opcional"
                  help={<MeterPriceHelp form={form} />}
                />
              </div>
              <UsdRateNote />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {canSeeCost && (
                <UsdPriceField
                  id="costUsd"
                  label="Costo landed"
                  value={form.costUsd}
                  onChange={(v) => setForm({ ...form, costUsd: v })}
                  placeholder="Opcional"
                />
              )}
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

            
      </Section>

      <Section title="Catálogo web" hint="Lo que se publica en kristallfilm.com" defaultOpen={!isCreate}>
        <WebCatalogSection form={form} setForm={setForm} suggested={webSuggested} setSuggested={setWebSuggested} createMode={isCreate} />

            
      </Section>

      <Section title="Garantía" defaultOpen={form.warrantyEnabled}>
        {/* Garantía */}
            <div className="space-y-3">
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

            
      </Section>

      {error && <div role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-600">{error}</div>}

      {/* Barra de acciones: queda a la vista mientras se baja por el formulario.
          En el celular se apoya sobre la barra de navegación inferior (h-16). */}
      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 -mx-3 flex items-center justify-between gap-3 border-t bg-background/95 px-3 py-3 backdrop-blur-sm sm:-mx-6 sm:px-6 md:bottom-0">
        <p className="hidden text-sm text-muted-foreground sm:block" aria-live="polite">
          {dirty ? "Hay cambios sin guardar" : "Sin cambios"}
        </p>
        <div className="flex w-full gap-2 sm:w-auto">
          <Button variant="outline" type="button" onClick={cancel} className="h-11 flex-1 sm:flex-none">Cancelar</Button>
          <Button type="submit" disabled={saving || saveOk} className="h-11 flex-1 gap-2 sm:flex-none">
            {saveOk
              ? <><Check size={16} /> {isCreate ? "Creado" : "Guardado"}</>
              : saving
                ? (isCreate ? "Creando..." : "Guardando...")
                : (isCreate ? "Crear producto" : "Guardar cambios")}
          </Button>
        </div>
      </div>
    </form>
  );
}

// ── Catálogo de kristallfilm.com ───────────────────────────────────────────────
/** Ayuda del precio por metro: avisa si faltan medidas y, si no, cuánto sale el metro comprando el rollo. */
function MeterPriceHelp({ form }: { form: { meterPriceUsd: string; listPriceUsd: string; width: string; length: string } }) {
  const largo = Number(form.length);
  // Mismo criterio que faltanMedidasParaMetros() (src/lib/product-medidas.ts, solo servidor).
  if (Number(form.meterPriceUsd) > 0 && !(Number(form.width) > 0 && largo >= 1)) {
    return <span className="text-destructive">Cargá el ancho y el largo en «Rollo y stock» para vender por metro.</span>;
  }
  const lista = Number(form.listPriceUsd);
  const referencia = lista > 0 && largo >= 1 ? ` En el rollo entero, el metro sale ${formatUsd(round2(lista / largo))}.` : "";
  return <>Para vender el rollo fraccionado. Vacío: no se vende por metro.{referencia}</>;
}

type WebForm = WebFormFields & { brand: string; sku: string; listPriceUsd: string; promoPriceUsd: string; category: string };

/**
 * «Publicar en la web», precio para la web y ficha técnica. Lo que se carga acá es lo
 * que muestra kristallfilm.com (y lo que leen Google y Meta), unos minutos
 * después de guardar. Ver src/lib/web-catalog.ts.
 */
function WebCatalogSection<F extends WebForm>({
  form, setForm, suggested, setSuggested, createMode = false,
}: {
  /** Producto nuevo: todavía no se puede publicar, eso se hace desde su ficha (el alta ignora el interruptor). */
  createMode?: boolean;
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
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor="webPublished" className="flex items-center gap-1.5 cursor-pointer">
            <Globe size={14} className="text-primary" /> Publicar en kristallfilm.com
          </Label>
          <p id="webPublishedHelp" className="text-xs text-muted-foreground">
            {createMode
              ? "Se publica desde la ficha del producto, una vez creado."
              : form.webPublished && faltaParaPublicar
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
          disabled={createMode || (!form.webPublished && !marcaOk)}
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
              <SelectItem value="micrones">micrones</SelectItem>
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
