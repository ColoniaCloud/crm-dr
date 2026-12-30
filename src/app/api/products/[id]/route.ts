import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";
import { logOperatorAction } from "@/lib/notifications";
import { completarM2DeRollos, faltanMedidas, faltanMedidasParaMetros } from "@/lib/product-medidas";
import { canSeeFactoryCost, hideFactoryCost } from "@/lib/money-visibility";
import { parseWebFields, webPublishBlocker } from "@/lib/web-catalog";
import { parsePriceFields, withPrices } from "@/lib/pricing";
import { getUsdRate } from "@/lib/exchange-rate";
import { ensureUsdPrices } from "@/lib/usd-price-migration";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;

  try {
    const { id } = await params;
    await ensureUsdPrices();
    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        discounts: true,
        priceTiers: { orderBy: { minQty: "asc" } },
        warrantyConfig: true,
        units: {
          include: {
            saleItem: {
              select: {
                sale: {
                  select: {
                    id: true,
                    number: true,
                    status: true,
                    total: true,
                    contact: { select: { firstName: true, lastName: true, company: true } },
                    payments: { select: { amount: true } },
                  },
                },
              },
            },
            warrantyRoll: {
              select: {
                fullRollCode: true,
                status: true,
                installations: { select: { activatedAt: true } },
              },
            },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!product) return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });
    // El costo de fábrica es solo de SUPERADMIN (lib/money-visibility.ts).
    return NextResponse.json(
      withPrices(hideFactoryCost(product, gate.session.user.role), (await getUsdRate())?.venta ?? null)
    );
  } catch {
    return NextResponse.json({ error: "Error al obtener producto" }, { status: 500 });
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

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireRole(["ADMIN", "SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { session } = gate;

  try {
    const { id } = await params;
    const body = await request.json();
    const { discounts, priceTiers, warrantyConfig, ...productData } = body;
    // ADMIN no ve el costo, así que su formulario lo manda vacío: si se
    // guardara, borraría el costo real. Para quien no lo ve, no se toca.
    if (!canSeeFactoryCost(session.user.role)) delete productData.costUsd;

    // Campos del catálogo de kristallfilm.com (lib/web-catalog.ts).
    const web = parseWebFields(productData);
    if (web.error) return NextResponse.json({ error: web.error }, { status: 400 });

    // Antes de guardar: si la conversión a dólares sigue pendiente, pisaría lo que se carga acá.
    await ensureUsdPrices();

    // Un PATCH puede ser parcial: lo que no viene, se toma de lo guardado.
    const actual = await prisma.product.findUnique({
      where: { id },
      select: {
        category: true, width: true, length: true, warrantyConfig: { select: { warrantyEnabled: true } },
        brand: true, sku: true, webLine: true, webPublished: true,
        listPriceUsd: true, promoPriceUsd: true, meterPriceUsd: true,
      },
    });
    if (!actual) return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });

    // Publicar en la web exige marca Kristall, SKU y línea. Se valida con el
    // estado final, para que sacarle el SKU a uno publicado también rebote.
    const publicado = web.data.webPublished ?? actual.webPublished;
    if (publicado) {
      const bloqueo = webPublishBlocker({
        brand: "brand" in productData ? productData.brand : actual.brand,
        sku: "sku" in productData ? productData.sku : actual.sku,
        webLine: "webLine" in web.data ? (web.data.webLine as string | null) : actual.webLine,
      });
      if (bloqueo) return NextResponse.json({ error: bloqueo }, { status: 400 });
    }
    const prices = parsePriceFields(productData, actual);
    if (prices.error) return NextResponse.json({ error: prices.error }, { status: 400 });
    Object.assign(productData, web.data, prices.data);
    // Solo se valida si el pedido toca algo de lo que depende: un PATCH que
    // desactiva el producto o le cambia el precio no puede rebotar porque al
    // producto le falten medidas desde antes.
    const tocaMedidas =
      warrantyConfig !== undefined || "category" in productData || "width" in productData || "length" in productData;
    const falta = tocaMedidas && faltanMedidas({
      category: productData.category ?? actual.category,
      conGarantia:
        warrantyConfig === undefined ? Boolean(actual.warrantyConfig?.warrantyEnabled) : warrantyConfig !== null,
      width: "width" in productData ? productData.width : actual.width,
      length: "length" in productData ? productData.length : actual.length,
    });
    if (falta) return NextResponse.json({ error: falta }, { status: 400 });
    const tocaMetros = "meterPriceUsd" in prices.data || "width" in productData || "length" in productData;
    const faltaMetros = tocaMetros && faltanMedidasParaMetros({
      meterPriceUsd: "meterPriceUsd" in prices.data ? prices.data.meterPriceUsd : actual.meterPriceUsd,
      width: "width" in productData ? productData.width : actual.width,
      length: "length" in productData ? productData.length : actual.length,
    });
    if (faltaMetros) return NextResponse.json({ error: faltaMetros }, { status: 400 });

    const product = await prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({ where: { id }, data: productData });
      // Con medidas cargadas, los rollos que nacieron sin m² los toman ahora.
      await completarM2DeRollos(tx, id);

      if (warrantyConfig !== undefined) {
        if (warrantyConfig === null) {
          await tx.warrantyConfig.deleteMany({ where: { productId: id } });
        } else {
          await tx.warrantyConfig.upsert({
            where: { productId: id },
            create: {
              productId: id,
              rollWarrantyMonths: warrantyConfig.rollWarrantyMonths,
              installWarrantyMonths: warrantyConfig.installWarrantyMonths,
              maxInstallations: topeAGuardar(warrantyConfig.maxInstallations),
            },
            update: {
              rollWarrantyMonths: warrantyConfig.rollWarrantyMonths,
              installWarrantyMonths: warrantyConfig.installWarrantyMonths,
              maxInstallations: topeAGuardar(warrantyConfig.maxInstallations),
            },
          });
        }
      }

      if (discounts !== undefined) {
        await tx.productDiscount.deleteMany({ where: { productId: id } });
        if (discounts.length > 0) {
          await tx.productDiscount.createMany({
            data: discounts.map((d: { type: string; value: number; label?: string }) => ({
              productId: id,
              type: d.type,
              value: d.value,
              currency: "USD",
              label: d.label ?? null,
            })),
          });
        }
      }

      if (priceTiers !== undefined) {
        await tx.priceTier.deleteMany({ where: { productId: id } });
        if (priceTiers.length > 0) {
          await tx.priceTier.createMany({
            data: priceTiers.map((t: { tierType: string; minQty: number; price: number }) => ({
              productId: id,
              tierType: t.tierType,
              minQty: t.minQty,
              price: t.price,
              currency: "USD",
            })),
          });
        }
      }

      return updated;
    });

    await logOperatorAction({ userId: session.user.id, action: "UPDATE_PRODUCT", entityType: "PRODUCT", entityId: id, description: `Actualizó producto "${product.name}"`, link: `/products/${id}` });
    return NextResponse.json(
      withPrices(hideFactoryCost(product, session.user.role), (await getUsdRate())?.venta ?? null)
    );
  } catch (error: unknown) {
    if ((error as { code?: string }).code === "P2002")
      return NextResponse.json({ error: "Ya existe un producto con ese SKU" }, { status: 409 });
    return NextResponse.json({ error: "Error al actualizar producto" }, { status: 500 });
  }
}
