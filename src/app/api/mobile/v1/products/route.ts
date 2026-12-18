import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireMobileAuth } from "@/lib/mobile-auth";
import { getContactProductTags, type TagResumen } from "@/lib/discount-tags";
import { describeTag, tagOverPromo } from "@/lib/discount-tag-calc";
import { withMobileCors, mobileCorsPreflight } from "@/lib/mobile-cors";
import { createLogger } from "@/lib/logger";
import { getUsdRate } from "@/lib/exchange-rate";
import { chargePriceUsd, positive, usdToArs } from "@/lib/pricing";
import { ensureUsdPrices } from "@/lib/usd-price-migration";

const log = createLogger("api/mobile/v1/products");

const SELECT = {
  id: true,
  name: true,
  sku: true,
  listPriceUsd: true,
  promoPriceUsd: true,
  meterPriceUsd: true,
  stock: true,
  imageUrl: true,
  category: true,
} as const;

type ConPrecio = { id: string; listPriceUsd: unknown; promoPriceUsd: unknown; meterPriceUsd: unknown };

/**
 * El POS trabaja en pesos: `price` es el precio en dólares del producto (el
 * promocional si hay, IVA incluido) llevado a la cotización del día. Uno sin precio
 * va en 0, como siempre; la venta lo rechaza (POST /sales).
 */
function serializeProduct<T extends ConPrecio>({ listPriceUsd, promoPriceUsd, meterPriceUsd, ...product }: T, rate: number) {
  const precios = { listPriceUsd: positive(Number(listPriceUsd)), promoPriceUsd: positive(Number(promoPriceUsd)) };
  return {
    ...product,
    price: usdToArs(chargePriceUsd(precios), rate) ?? 0,
    // Pesos por metro lineal (IVA incluido), o null si no se vende por metro.
    // El POS lo multiplica por los metros del corte: POST /sales recalcula lo
    // mismo con precioDelCorteArs() y rechaza un precio que no coincida.
    meterPrice: usdToArs(positive(Number(meterPriceUsd)), rate),
  };
}

/**
 * Con `?contactId=`, cada producto viaja con **la etiqueta de descuento que le
 * corresponde a ese cliente en ese producto** — ya resuelta.
 *
 * Resuelta acá y no en el POS a propósito. La precedencia tiene una regla que no
 * es obvia (un contacto con acuerdos por producto deja de usar su etiqueta
 * general para todo, ver resolveLineTag en src/lib/discount-tags.ts), y si el POS
 * la reimplementara terminaría cantándole al taller un total distinto del que el
 * CRM registra. El POS no sabe nada de acuerdos: recibe la etiqueta de cada
 * producto y la aplica.
 *
 * Sin `contactId` devuelve el catálogo pelado, que es lo que hacía siempre — la
 * búsqueda por SKU del escáner puede pasar antes de elegir el cliente.
 */
async function conEtiquetas<T extends ConPrecio>(
  products: T[],
  contactId: string | null,
  rate: number
): Promise<(ReturnType<typeof serializeProduct<T>> & { discountTag?: TagResumen | null })[]> {
  const serialized = products.map((p) => serializeProduct(p, rate));
  const precios = new Map(
    products.map((p) => [
      p.id,
      { listPriceUsd: positive(Number(p.listPriceUsd)), promoPriceUsd: positive(Number(p.promoPriceUsd)) },
    ])
  );
  if (!contactId || serialized.length === 0) return serialized;

  const tags = await getContactProductTags(
    contactId,
    serialized.map((p) => p.id)
  );
  return serialized.map((p) => {
    const tag = tags[p.id];
    if (!tag) return { ...p, discountTag: null };
    // Con promoción, `value` ya es lo que hay que descontarle al precio
    // promocional: el POS no tiene que saber que no se acumulan.
    const final = tagOverPromo(tag, precios.get(p.id) ?? {});
    return { ...p, discountTag: { ...final, label: describeTag(final) } };
  });
}

export function OPTIONS() {
  return mobileCorsPreflight();
}

export async function GET(request: Request) {
  const gate = await requireMobileAuth(request);
  if (!gate.success) return withMobileCors(gate.response);

  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search")?.trim();
    // Exact SKU lookup, used right after a QR/barcode scan.
    const sku = searchParams.get("sku")?.trim();
    // El cliente de la venta en curso, si ya se eligió. Ver conEtiquetas().
    const contactId = searchParams.get("contactId")?.trim() || null;

    await ensureUsdPrices();
    const rate = (await getUsdRate())?.venta;
    if (!rate) {
      return withMobileCors(
        NextResponse.json({ error: "No hay cotización del dólar para calcular los precios. Probá de nuevo en un minuto." }, { status: 503 })
      );
    }

    if (sku) {
      // `active` tambien aca: el listado filtra los dados de baja, pero el
      // lookup por SKU no lo hacia, y en la ruta el escaneo es la via
      // principal — un producto discontinuado con stock remanente se vendia.
      const product = await prisma.product.findFirst({
        where: { sku, active: true },
        select: SELECT,
      });
      return withMobileCors(
        NextResponse.json({ products: await conEtiquetas(product ? [product] : [], contactId, rate) })
      );
    }

    const products = await prisma.product.findMany({
      where: {
        active: true,
        ...(search
          ? {
              OR: [
                { name: { contains: search } },
                { sku: { contains: search } },
                { brand: { contains: search } },
              ],
            }
          : {}),
      },
      select: SELECT,
      orderBy: { name: "asc" },
      take: 50,
    });

    return withMobileCors(NextResponse.json({ products: await conEtiquetas(products, contactId, rate) }));
  } catch (error) {
    log.error({ err: error }, "Error searching products");
    return withMobileCors(NextResponse.json({ error: "Error al buscar productos" }, { status: 500 }));
  }
}
