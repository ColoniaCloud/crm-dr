import { NextResponse } from "next/server";
import { parseWebFields } from "@/lib/web-catalog";
import { ensureWarrantyRolls } from "@/lib/warranty";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { faltanMedidas, faltanMedidasParaMetros } from "@/lib/product-medidas";
import { canSeeFactoryCost, hideFactoryCost } from "@/lib/money-visibility";
import { parsePriceFields, withPrices } from "@/lib/pricing";
import { getUsdRate } from "@/lib/exchange-rate";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
const log = createLogger("api/products");

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search");
    const category = searchParams.get("category");
    const subcategory = searchParams.get("subcategory");

    const where: Record<string, unknown> = {};

    const active = searchParams.get("active");
    if (active === "false") where.active = false;
    else if (active === "true" || active === null) where.active = true;

    if (category) where.category = category;
    if (subcategory) where.subcategory = subcategory;

    if (search) {
      where.OR = [
        { name: { contains: search } },
        { description: { contains: search } },
        { brand: { contains: search } },
        { sku: { contains: search } },
        { subcategory: { contains: search } },
      ];
    }

    await ensureUsdPrices();
    const rate = (await getUsdRate())?.venta ?? null;
    const products = await prisma.product.findMany({
      where,
      include: {
        discounts: true,
        warrantyConfig: { select: { id: true } },
        _count: { select: { units: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    // El costo de fábrica es solo de SUPERADMIN (lib/money-visibility.ts).
    return NextResponse.json(products.map((p) => withPrices(hideFactoryCost(p, session.user.role), rate)));
  } catch (error) {
    log.error({ err: error }, "Error fetching products");
    return NextResponse.json({ error: "Error fetching products" }, { status: 500 });
  }
}


/**
 * El tope de instalaciones que se guarda. Vacío o inválido = null = sin
 * límite (ver limiteDeInstalaciones en warranty.ts).
 */
function topeAGuardar(valor: unknown): number | null {
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  if (session.user.role !== "ADMIN" && session.user.role !== "SUPERADMIN") {
    return NextResponse.json({ error: "Sin permisos" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { discounts, priceTiers, warrantyConfig, ...productData } = body;
    // Quien no ve el costo de fábrica tampoco lo carga.
    if (!canSeeFactoryCost(session.user.role)) delete productData.costUsd;
    // Se publica en la web desde la ficha, una vez que tiene SKU, marca y línea.
    delete productData.webPublished;
    const web = parseWebFields(productData);
    if (web.error) return NextResponse.json({ error: web.error }, { status: 400 });
    const prices = parsePriceFields(productData);
    if (prices.error) return NextResponse.json({ error: prices.error }, { status: 400 });
    Object.assign(productData, web.data, prices.data);

    const falta = faltanMedidas({
      category: productData.category,
      conGarantia: Boolean(warrantyConfig),
      width: productData.width,
      length: productData.length,
    });
    if (falta) return NextResponse.json({ error: falta }, { status: 400 });
    const faltaMetros = faltanMedidasParaMetros(productData);
    if (faltaMetros) return NextResponse.json({ error: faltaMetros }, { status: 400 });

    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({ data: productData });

      if (warrantyConfig) {
        await tx.warrantyConfig.create({
          data: {
            productId: created.id,
            rollWarrantyMonths: warrantyConfig.rollWarrantyMonths,
            installWarrantyMonths: warrantyConfig.installWarrantyMonths,
            maxInstallations: topeAGuardar(warrantyConfig.maxInstallations),
          },
        });

        // Stock inicial con garantía = esa cantidad de rollos físicos.
        //
        // Este era el cuarto camino por el que entra stock, y el único que no
        // creaba rollos: recibir una orden de compra, ajustar stock y dar de
        // alta unidades sí lo hacen. Por eso un producto creado con stock
        // inicial arrancaba con mercadería y cero rollos, y al venderlo el
        // Cliente no veía nada en su panel. Ver el hallazgo P-6.
        const stockInicial = Number(created.stock ?? 0);
        if (stockInicial > 0) {
          await ensureWarrantyRolls(tx, created.id, stockInicial, {
            type: "MANUAL_ADJUSTMENT",
          });
        }
      }

      if (discounts && discounts.length > 0) {
        await tx.productDiscount.createMany({
          data: discounts.map((d: { type: string; value: number; label?: string }) => ({
            productId: created.id,
            type: d.type,
            value: d.value,
            currency: "USD",
            label: d.label ?? null,
          })),
        });
      }

      if (priceTiers && priceTiers.length > 0) {
        await tx.priceTier.createMany({
          data: priceTiers.map((t: { tierType: string; minQty: number; price: number }) => ({
            productId: created.id,
            tierType: t.tierType,
            minQty: t.minQty,
            price: t.price,
            currency: "USD",
          })),
        });
      }

      return tx.product.findUnique({
        where: { id: created.id },
        include: {
          discounts: true,
          priceTiers: { orderBy: { minQty: "asc" } },
          warrantyConfig: true,
          _count: { select: { units: true } },
        },
      });
    });

    await logOperatorAction({ userId: session.user.id, action: "CREATE_PRODUCT", entityType: "PRODUCT", entityId: product?.id, description: `Creó producto "${productData.name}"`, link: `/products/${product?.id}` });
    return NextResponse.json(
      product && withPrices(hideFactoryCost(product, session.user.role), (await getUsdRate())?.venta ?? null),
      { status: 201 }
    );
  } catch (error) {
    if ((error as { code?: string }).code === "P2002")
      return NextResponse.json({ error: "Ya existe un producto con ese SKU" }, { status: 409 });
    log.error({ err: error }, "Error creating product");
    return NextResponse.json({ error: "Error creating product" }, { status: 500 });
  }
}
