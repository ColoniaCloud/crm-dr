import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUsdRate } from "@/lib/exchange-rate";
import { chargePriceUsd, positive, usdToArs, type ProductPrices } from "@/lib/pricing";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
import { getContactProductTags, type TagResumen } from "@/lib/discount-tags";
import { describeTag, round2, tagOverPromo } from "@/lib/discount-tag-calc";

/**
 * Los precios de un contacto: qué le sale cada producto **a él**.
 *
 * ─── No hay ninguna tabla de precios detrás ────────────────────────────────
 *
 * El precio de lista es **uno solo para todos** (`Product.price`). Lo que varía
 * es el descuento, y sale de la misma precedencia que usa la venta
 * (`resolveLineTag`): el acuerdo por producto si lo hay, y si no la etiqueta
 * general del contacto — salvo que tenga acuerdos cargados, en cuyo caso la
 * general no se aplica a nada.
 *
 * **Que sea la misma función importa.** Si esta pantalla calculara aparte, el
 * revendedor podría ver un precio que la venta después no respeta, y el que
 * queda mal es el vendedor en el mostrador.
 */

/** Lo que hace falta de un producto para armar su ítem de precios. */
export interface ContactPriceProduct extends ProductPrices {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  subcategory: string | null;
  brand: string | null;
  shade: string | null;
  width: Prisma.Decimal | number | null;
  length: Prisma.Decimal | number | null;
  imageUrl: string | null;
}

/**
 * El ítem de precios de un producto. Pura: no consulta nada.
 * `pactada` es la etiqueta que le corresponde al contacto en este producto.
 */
export function buildContactPriceItem(
  product: ContactPriceProduct,
  rate: number,
  pactada: TagResumen | null
) {
  const tag = pactada && tagOverPromo(pactada, product);
  const precioLista = usdToArs(positive(product.listPriceUsd), rate) ?? 0;
  // Con promoción el escalafón no se acumula: descuenta solo si mejora el promocional.
  const base = usdToArs(chargePriceUsd(product), rate) ?? 0;
  // La misma aritmética que la venta: el descuento se calcula sobre el total
  // de la línea, que acá es el precio de una unidad.
  const descuento =
    tag && base > 0
      ? tag.type === "FIXED"
        ? Math.min(tag.value, base)
        : round2(base * (tag.value / 100))
      : 0;

  return {
    id: product.id,
    name: product.name,
    sku: product.sku,
    category: product.category,
    subcategory: product.subcategory,
    brand: product.brand,
    shade: product.shade,
    width: product.width ? Number(product.width) : null,
    length: product.length ? Number(product.length) : null,
    imageUrl: product.imageUrl,
    /** Precio de lista en pesos (dólar BNA del día), IVA incluido. Igual para todos. */
    precioLista,
    /** Lo que le sale a ESTE contacto. Igual al de lista si no lleva descuento. */
    precioConDescuento: round2(base - descuento),
    /** Lista menos lo que paga: la promoción más la etiqueta. */
    descuento: round2(precioLista - base + descuento),
    /** El producto está en promoción (precio promocional del CRM). */
    promocion: base < precioLista,
    /**
     * La etiqueta que le corresponde en este producto, o null si va a precio
     * de lista. `label` es el texto que ya se muestra en el CRM, para que las
     * dos pantallas digan lo mismo.
     */
    etiqueta: tag
      ? { code: tag.code, name: tag.name, type: tag.type, value: tag.value, label: describeTag(tag) }
      : null,
  };
}

/**
 * Los precios de todos los productos activos para un contacto.
 *
 * Devuelve `null` cuando no hay cotización del dólar (ni de la fuente ni
 * guardada): sin ella no hay precios en pesos y quien llama decide qué responder.
 * No valida que el contacto exista ni su nivel: eso es de la ruta.
 */
export async function getContactPrices(contactId: string) {
  await ensureUsdPrices();
  const rate = (await getUsdRate())?.venta ?? null;
  if (rate === null) return null;

  const products = await prisma.product.findMany({
    where: { active: true },
    orderBy: [{ category: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      sku: true,
      category: true,
      subcategory: true,
      brand: true,
      shade: true,
      width: true,
      length: true,
      listPriceUsd: true,
      promoPriceUsd: true,
      imageUrl: true,
    },
  });

  const tags = await getContactProductTags(
    contactId,
    products.map((p) => p.id)
  );

  const items = products.map((product) =>
    buildContactPriceItem(product, rate, tags[product.id] ?? null)
  );

  return {
    items,
    /**
     * Cuántos productos llevan descuento. La pantalla lo usa para decir algo
     * útil cuando son cero, en vez de mostrar una lista larga de precios de
     * lista sin explicar por qué.
     */
    conDescuento: items.filter((i) => i.descuento > 0).length,
    /** Para el pie: el precio de lista es final. Ver src/lib/pricing.ts. */
    ivaIncluido: true,
  };
}
