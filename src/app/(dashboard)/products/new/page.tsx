"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { canSeeFactoryCost } from "@/lib/money-visibility";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { UsdPriceField, UsdRateNote } from "@/components/products/usd-price-field";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Plus, Trash2, Sparkles, ArrowLeft, ImagePlus, CheckCircle2, PackagePlus,
} from "@/components/icons";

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

interface Discount {
  id?: string;
  type: "FIXED" | "PERCENTAGE";
  value: number;
  label: string;
}

const EMPTY_FORM = {
  name: "",
  category: "AUTOMOTIVE",
  subcategory: "",
  brand: "",
  sku: "",
  factoryCode: "",
  width: "",
  length: "",
  shade: "",
  stock: "0",
  minStock: "0",
  listPriceUsd: "",
  promoPriceUsd: "",
  cost: "",
  description: "",
  imageUrl: "",
  warrantyEnabled: false,
  rollWarrantyMonths: "24",
  installWarrantyMonths: "12",
  maxInstallations: "15",
};

// ── Page ──────────────────────────────────────────────────────────────────────
export default function NewProductPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [improvingDesc, setImprovingDesc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Image handling (crop & resize to 750×750) ────────────────────────────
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

  // ── AI description ─────────────────────────────────────────────────────────
  async function improveDescription() {
    setImprovingDesc(true);
    try {
      const res = await fetch("/api/ai/describe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: form.description,
          productName: form.name,
          category: CATEGORY_LABEL[form.category] ?? form.category,
          subcategory: form.subcategory,
          shade: form.shade,
          brand: form.brand,
        }),
      });
      const json = await res.json();
      if (res.ok && json.description) {
        setForm((f) => ({ ...f, description: json.description }));
      }
    } catch { /* silent */ }
    finally { setImprovingDesc(false); }
  }

  // ── Discounts ─────────────────────────────────────────────────────────────
  function addDiscount() {
    setDiscounts((d) => [...d, { type: "PERCENTAGE", value: 0, label: "" }]);
  }

  function removeDiscount(idx: number) {
    setDiscounts((d) => d.filter((_, i) => i !== idx));
  }

  function updateDiscount(idx: number, patch: Partial<Discount>) {
    setDiscounts((d) => d.map((item, i) => i === idx ? { ...item, ...patch } : item));
  }

  // ── Create product ────────────────────────────────────────────────────────
  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/products", {
        method: "POST",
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
          discounts: discounts.filter((d) => d.value > 0),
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
        throw new Error(data?.error ?? "Error al crear producto");
      }
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al crear producto");
    } finally {
      setCreating(false);
    }
  }

  function resetForm() {
    setForm({ ...EMPTY_FORM });
    setDiscounts([]);
    setImagePreview(null);
    setSuccess(false);
    setError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  const isPPF = form.category === "AUTOMOTIVE" && form.subcategory === "PPF";

  return (
    <div className="space-y-6 max-w-2xl mx-auto">

      {/* ── Header ── */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" aria-label="Volver a productos" onClick={() => router.push("/products")}>
          <ArrowLeft size={20} />
        </Button>
        <h1 className="text-3xl font-bold">Nuevo Producto</h1>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PackagePlus size={20} />
            Datos del producto
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="space-y-4">

            {/* Nombre */}
            <div className="space-y-1">
              <Label>Nombre del producto *</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="Ej: Lámina Premium Negro" />
            </div>

            {/* Categoría + Subcategoría */}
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

            {/* Tonalidad + Marca */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Tonalidad (VLT) {isPPF && <span className="text-muted-foreground text-xs">(manual)</span>}</Label>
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
                <Input value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder="Ej: 3M, Llumar..." />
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

            {/* Stock + Min Stock */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Stock inicial</Label>
                <Input type="number" min="0" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Stock mínimo</Label>
                <Input type="number" min="0" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} />
              </div>
            </div>

            {/* Precios (en dólares) + Costo */}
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
              {canSeeFactoryCost(session?.user?.role) && (
                <div className="space-y-1">
                  <Label>Costo (ARS)</Label>
                  <Input type="number" step="0.01" min="0" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} placeholder="Opcional" />
                </div>
              )}
            </div>

            {/* Garantía */}
            <div className="space-y-2 rounded-md border px-3 py-3">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="warrantyEnabled"
                  checked={form.warrantyEnabled}
                  onChange={(e) => setForm({ ...form, warrantyEnabled: e.target.checked })}
                  className="h-4 w-4"
                />
                <Label htmlFor="warrantyEnabled" className="cursor-pointer">Este producto tiene garantía</Label>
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
                {(imagePreview || form.imageUrl) ? (
                  <div className="w-24 h-24 rounded-lg border overflow-hidden">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imagePreview ?? form.imageUrl ?? ""} alt="preview" className="w-full h-full object-cover" />
                  </div>
                ) : (
                  <ImagePlus size={36} className="text-muted-foreground/50" />
                )}
                <p className="text-sm text-muted-foreground">Elige o arrastra la foto del producto aquí</p>
                <p className="text-xs text-muted-foreground/60">Este CRM es tan genial que ajusta el tamaño de la foto automáticamente</p>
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
                  <Plus size={12} /> Agregar descuento
                </Button>
              </div>
              {discounts.length === 0 && (
                <p className="text-xs text-muted-foreground">Sin descuentos configurados.</p>
              )}
              {discounts.map((discount, idx) => (
                <div key={idx} className="flex items-center gap-2 rounded-md border px-3 py-2">
                  <div className="flex-1 space-y-0">
                    <Input
                      placeholder="Etiqueta (ej: Mayorista)"
                      value={discount.label}
                      onChange={(e) => updateDiscount(idx, { label: e.target.value })}
                      className="h-7 text-xs border-0 px-0 focus-visible:ring-0 bg-transparent"
                    />
                  </div>
                  <Select value={discount.type} onValueChange={(v) => updateDiscount(idx, { type: v as "FIXED" | "PERCENTAGE" })}>
                    <SelectTrigger className="h-7 w-28 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PERCENTAGE">%</SelectItem>
                      <SelectItem value="FIXED">USD Fijo</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    type="number" step="0.01" min="0"
                    value={discount.value}
                    onChange={(e) => updateDiscount(idx, { value: parseFloat(e.target.value) || 0 })}
                    className="h-7 w-20 text-xs"
                  />
                  <button type="button" onClick={() => removeDiscount(idx)} className="text-muted-foreground hover:text-destructive transition-colors">
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>

            {/* Error */}
            {error && (
              <div className="alert-error">
                {error}
              </div>
            )}

            {/* Submit button + success message */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center gap-3">
                <Button variant="outline" type="button" onClick={() => router.push("/products")}>Cancelar</Button>
                <Button
                  type="submit"
                  disabled={creating || success}
                >
                  {creating ? "Creando..." : "Crear Producto"}
                </Button>
              </div>

              {success && (
                <div className="alert-success space-y-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 size={20} />
                    <span className="font-medium">¡Producto creado exitosamente!</span>
                  </div>
                  <p className="text-sm">¿Qué deseas hacer ahora?</p>
                  <div className="flex items-center gap-3">
                    <Button
                      type="button"
                      onClick={resetForm}
                      className="gap-2"
                    >
                      <Plus size={16} />
                      Crear otro producto
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => router.push("/products")}
                    >
                      Volver a productos
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
