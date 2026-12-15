import type { Prisma, ProductCategory } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import planilla from "@/data/catalogo-planilla.json";
import { THICKNESS_UNITS } from "@/lib/web-catalog";

/**
 * Carga única de la ficha técnica desde la planilla «Catalogo kristall».
 *
 * Hasta diciembre 2026 kristallfilm.com armaba su catálogo desde esa planilla de
 * Drive. Ahora lo arma desde el CRM (src/lib/web-catalog.ts), así que los datos
 * técnicos tienen que vivir acá. `src/data/catalogo-planilla.json` es la copia
 * de la planilla tal como la publicaba la web el 2026-12-04; esta carga la pasa
 * a los productos, para que la web siga mostrando lo mismo el día del cambio.
 *
 * Reglas:
 * - Se cruza por SKU = código de la planilla (activo o no). No se cruza por nombre.
 * - Producto que ya existe: se completan solo los campos de la web que están
 *   vacíos (nunca se pisa algo cargado a mano), y se prende «Publicar en la web»
 *   si todavía no tenía línea — es decir, la primera vez. La marca vacía pasa a
 *   «Kristall».
 * - Producto que falta: se crea con stock 0, precio 0 e inactivo (el POS no lo
 *   vende a $0), con su ficha y publicado, porque hoy está en la web. Sin
 *   WarrantyConfig: el alta con garantía exige medidas del rollo.
 * - Se puede correr más de una vez: la segunda no cambia nada.
 */

interface PlanillaProduct {
  codigo: string;
  linea: string;
  nicho: "autos" | "arquitectura";
  categoria: string;
  tecnologia: string | null;
  vlt: number | null;
  uvr: number | null;
  ir: number | null;
  garantiaAnios: number | null;
  espesor: { valor: number; unidad: string } | null;
}

export interface ImportPlan {
  catalogGeneratedAt: string | null;
  totalInWeb: number;
  /** Ya existen: se les completa la ficha. */
  toUpdate: { id: string; sku: string; name: string; fields: string[]; publish: boolean }[];
  /** Ya existen y no hay nada que completar. */
  upToDate: string[];
  /** No existen: se crean. */
  missing: { sku: string; data: Prisma.ProductCreateInput }[];
}

const PRODUCTOS = (planilla as { productos: PlanillaProduct[] }).productos;

/** Las mismas subcategorías que ofrece el formulario de productos. */
const SUBCATEGORY_BY_TECHNOLOGY: Record<string, string> = {
  "Dyed": "PREMIUM",
  "Dyed + Sputtering": "PREMIUM",
  "Nano Carbon": "NANOCARBON",
  "Nano Ceramic": "NANOCERAMIC",
  "Seguridad": "SAFETY",
  "TPU Self-healing": "PPF",
  "Arq Nano ceramic + sputtering": "SOLAR",
  "Arquitectura Espejado": "SOLAR",
  "Arquitectura Seguridad": "SAFETY",
  "Black out Mate": "DECORATIVE",
  "Frost Blanco": "DECORATIVE",
  "Arquitectura Decoracion": "DECORATIVE",
};

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Los campos de la web, tal como salen de la planilla. */
function webFields(p: PlanillaProduct) {
  const unidad = THICKNESS_UNITS.find((u) => u === p.espesor?.unidad) ?? null;
  return {
    webLine: p.linea.trim(),
    webTier: p.categoria === "premium" ? "premium" : "standard",
    technology: p.tecnologia,
    vlt: p.vlt,
    uvr: p.uvr,
    ir: p.ir,
    thicknessValue: p.espesor && unidad ? p.espesor.valor : null,
    thicknessUnit: p.espesor && unidad ? unidad : null,
    warrantyYears: p.garantiaAnios,
  };
}

function productName(p: PlanillaProduct): string {
  const sameLineAndVlt = PRODUCTOS.filter((o) => o.linea === p.linea && o.vlt === p.vlt);
  if (sameLineAndVlt.length > 1 && p.espesor) return `${p.linea} ${p.espesor.valor} ${p.espesor.unidad}`;
  return p.vlt != null ? `${p.linea} ${pad2(p.vlt)}` : p.linea;
}

function toCreateInput(p: PlanillaProduct): Prisma.ProductCreateInput {
  const category: ProductCategory = p.nicho === "autos" ? "AUTOMOTIVE" : "ARCHITECTURAL";
  return {
    name: productName(p),
    description: "Importado del catálogo de kristallfilm.com. Cargar precio y activar.",
    category,
    subcategory: (p.tecnologia && SUBCATEGORY_BY_TECHNOLOGY[p.tecnologia]) || null,
    brand: "Kristall",
    shade: p.vlt != null ? pad2(p.vlt) : null,
    sku: p.codigo.trim(),
    stock: 0,
    minStock: 0,
    active: false,
    webPublished: true,
    ...webFields(p),
  };
}

const FIELD_LABEL: Record<string, string> = {
  webLine: "línea", webTier: "gama", technology: "tecnología", vlt: "VLT", uvr: "UVR", ir: "IR",
  thicknessValue: "espesor", thicknessUnit: "espesor", warrantyYears: "garantía", brand: "marca",
};

/** Compara la planilla contra la base en este momento. No escribe nada. */
export async function planWebCatalogImport(): Promise<ImportPlan & { updates: Map<string, Prisma.ProductUpdateInput> }> {
  const codes = PRODUCTOS.map((p) => p.codigo.trim());
  const existing = await prisma.product.findMany({ where: { sku: { in: codes } } });
  const bySku = new Map(existing.map((e) => [e.sku!, e]));

  const plan: ImportPlan & { updates: Map<string, Prisma.ProductUpdateInput> } = {
    catalogGeneratedAt: (planilla as { generadoEl?: string }).generadoEl ?? null,
    totalInWeb: PRODUCTOS.length,
    toUpdate: [],
    upToDate: [],
    missing: [],
    updates: new Map(),
  };

  const seen = new Set<string>();
  for (const p of PRODUCTOS) {
    const sku = p.codigo.trim();
    if (seen.has(sku)) continue;
    seen.add(sku);
    const actual = bySku.get(sku);
    if (!actual) {
      plan.missing.push({ sku, data: toCreateInput(p) });
      continue;
    }
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(webFields(p))) {
      if (value != null && actual[key as keyof typeof actual] == null) data[key] = value;
    }
    if (!actual.brand?.trim()) data.brand = "Kristall";
    // Primera vez = todavía no tenía línea: queda publicado como lo está hoy en la web.
    const publish = actual.webLine == null && !actual.webPublished;
    if (publish) data.webPublished = true;

    if (Object.keys(data).length === 0) {
      plan.upToDate.push(sku);
      continue;
    }
    const fields = [...new Set(Object.keys(data).filter((k) => k !== "webPublished").map((k) => FIELD_LABEL[k] ?? k))];
    plan.toUpdate.push({ id: actual.id, sku, name: actual.name, fields, publish });
    plan.updates.set(actual.id, data);
  }
  return plan;
}

/**
 * Aplica la carga. Vuelve a comparar adentro: si dos personas aprietan a la
 * vez, o alguien cargó algo entre la vista previa y el clic, no se pisa nada.
 */
export async function runWebCatalogImport(): Promise<{
  created: { id: string; name: string; sku: string }[];
  updated: { id: string; name: string; sku: string }[];
}> {
  const plan = await planWebCatalogImport();
  const created: { id: string; name: string; sku: string }[] = [];
  const updated: { id: string; name: string; sku: string }[] = [];

  for (const u of plan.toUpdate) {
    await prisma.product.update({ where: { id: u.id }, data: plan.updates.get(u.id)! });
    updated.push({ id: u.id, name: u.name, sku: u.sku });
  }
  for (const candidate of plan.missing) {
    try {
      const product = await prisma.product.create({ data: candidate.data, select: { id: true, name: true } });
      created.push({ ...product, sku: candidate.sku });
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err;
    }
  }
  return { created, updated };
}
