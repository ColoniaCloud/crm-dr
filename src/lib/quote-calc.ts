import { resolveSaleDiscount } from "@/lib/discount-tags";
import { round2 } from "@/lib/pricing";

export interface QuoteItemInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
  discountType?: string;
}

/**
 * Los ítems de un presupuesto con su descuento a mano y el del escalafón del
 * cliente, listos para guardar.
 *
 * Es el mismo motor que la venta (`resolveSaleDiscount`), así el presupuesto
 * promete el número que después se cobra. Queda escrito: convertirlo en venta lo
 * copia, aunque al cliente le hayan cambiado el escalafón en el medio.
 *
 * `total` de cada ítem y `subtotal` van sin restar el escalafón, que se resta una
 * sola vez en `Quote.discount`.
 */
export async function calcQuote(contactId: string, items: QuoteItemInput[], applyTier: boolean) {
  const base = items.map((item) => {
    const gross = item.quantity * item.unitPrice;
    const manual = !item.discount || item.discount <= 0
      ? 0
      : item.discountType === "PERCENT" ? gross * (item.discount / 100) : item.discount;
    return {
      productId: item.productId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      discount: item.discount || 0,
      discountType: item.discountType || "FIXED",
      total: gross - manual,
    };
  });

  const resolved = applyTier
    ? await resolveSaleDiscount(
        contactId,
        // Sobre lo que queda de la línea después de lo descontado a mano.
        base.map((i) => ({ productId: i.productId, total: i.total, unitPrice: i.unitPrice })),
        0,
        { allowOverride: false }
      )
    : null;
  const tier = resolved?.ok ? resolved : null;

  return {
    items: base.map((item, i) => ({
      ...item,
      tagDiscount: tier?.lines[i].tagDiscount ?? 0,
      discountTagLabel: tier?.lines[i].discountTagLabel ?? null,
    })),
    subtotal: round2(base.reduce((sum, i) => sum + i.total, 0)),
    tagDiscount: tier?.tagDiscount ?? 0,
    discountTagLabel: tier?.discountTagLabel ?? null,
  };
}
