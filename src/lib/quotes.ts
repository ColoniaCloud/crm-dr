import { prisma } from "@/lib/prisma";
import { round2 } from "@/lib/pricing";
import { calcQuote, type QuoteItemInput } from "@/lib/quote-calc";

/**
 * Crea un presupuesto en borrador. Lo usan el formulario del CRM
 * (`POST /api/quotes`) y el asistente por WhatsApp, así los dos guardan el mismo
 * total: descuentos a mano por ítem más el escalafón del cliente
 * (`quote-calc.ts`).
 *
 * No valida permisos ni deja rastro de auditoría: eso es de quien llama.
 */
export async function createQuote(args: {
  contactId: string;
  userId: string;
  items: QuoteItemInput[];
  applyTier: boolean;
  /** Pesos por dólar con que se armaron los precios. */
  exchangeRate: number | null;
  requiresFactura: boolean;
  validUntil: Date | null;
  notes?: string | null;
}) {
  const { contactId, userId, items, applyTier, exchangeRate, requiresFactura, validUntil, notes } = args;
  const { items: processedItems, subtotal, tagDiscount, discountTagLabel } = await calcQuote(contactId, items, applyTier);

  return prisma.quote.create({
    data: {
      contactId,
      userId,
      subtotal,
      discount: tagDiscount,
      tagDiscount,
      discountTagLabel,
      // Igual que las ventas: el precio de lista ya incluye el IVA. El
      // presupuesto tiene que prometer el mismo número que después se cobra.
      total: round2(subtotal - tagDiscount),
      exchangeRate,
      requiresFactura,
      validUntil,
      notes,
      items: { create: processedItems },
    },
    include: {
      contact: {
        select: { id: true, firstName: true, lastName: true, company: true, email: true, address: true, city: true, state: true },
      },
      items: { include: { product: true } },
    },
  });
}
