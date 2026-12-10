import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUsdRate } from "@/lib/exchange-rate";
import { round2, saleTax } from "@/lib/pricing";
import { auth } from "@/lib/auth";
import { logOperatorAction, notifyAdmins, escapeHtml } from "@/lib/notifications";
import { z } from "zod";
import { validateBody } from "@/lib/api-validation";
import { calcQuote } from "@/lib/quote-calc";
import { createLogger } from "@/lib/logger";
const log = createLogger("api/quotes");

const quoteItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  discount: z.number().nonnegative().optional(),
  discountType: z.enum(["FIXED", "PERCENT"]).optional(),
});

const createQuoteSchema = z.object({
  contactId: z.string().min(1),
  items: z.array(quoteItemSchema).min(1),
  validUntil: z.string().optional(),
  notes: z.string().optional(),
  requiresFactura: z.boolean().optional(),
  /** false = no aplicarle a este presupuesto el escalafón del cliente. */
  applyTier: z.boolean().default(true),
});

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }
    const role = session.user.role as string;
    if (role !== "ADMIN" && role !== "SUPERADMIN") {
      return NextResponse.json({ error: "Acceso restringido" }, { status: 403 });
    }
    const quotes = await prisma.quote.findMany({
      take: 200,
      include: {
        contact: {
          select: { id: true, firstName: true, lastName: true, company: true, email: true, address: true, city: true, state: true },
        },
        items: {
          include: {
            product: {
              select: { id: true, name: true, category: true, sku: true },
            },
          },
        },
        user: {
          select: { id: true, name: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(quotes);
  } catch (error) {
    log.error({ err: error }, "Error fetching quotes");
    return NextResponse.json(
      { error: "Error fetching quotes" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }
    const role = session.user.role as string;
    if (role !== "ADMIN" && role !== "SUPERADMIN") {
      return NextResponse.json({ error: "Acceso restringido" }, { status: 403 });
    }

    const body = await request.json();
    const parsed = validateBody(createQuoteSchema, body);
    if (!parsed.success) return parsed.response;
    const { contactId, items, validUntil, notes, requiresFactura, applyTier } = parsed.data;

    // Descuentos a mano por ítem + el escalafón del cliente (src/lib/quote-calc.ts).
    const { items: processedItems, subtotal, tagDiscount, discountTagLabel } =
      await calcQuote(contactId, items, applyTier);
    // Igual que las ventas: lista sin IVA y 21% aparte solo con factura. El
    // presupuesto tiene que prometer el mismo numero que despues se cobra.
    const tax = saleTax(subtotal - tagDiscount, requiresFactura);
    const total = round2(subtotal - tagDiscount + tax);
    const exchangeRate = (await getUsdRate())?.venta ?? null;

    const quote = await prisma.quote.create({
      data: {
        contactId,
        userId: session.user.id,
        subtotal,
        discount: tagDiscount,
        tagDiscount,
        discountTagLabel,
        tax,
        total,
        exchangeRate,
        requiresFactura: requiresFactura || false,
        validUntil: validUntil ? new Date(validUntil) : null,
        notes,
        items: {
          create: processedItems,
        },
      },
      include: {
        contact: {
          select: { id: true, firstName: true, lastName: true, company: true, email: true, address: true, city: true, state: true },
        },
        items: {
          include: { product: true },
        },
      },
    });

    const contactName = quote.contact.company || `${quote.contact.firstName} ${quote.contact.lastName}`.trim();
    const operatorName = session.user.name || "Operador";

    await logOperatorAction({
      userId: session.user.id,
      action: "QUOTE_CREATED",
      entityType: "QUOTE",
      entityId: quote.id,
      description: `Creó un presupuesto para "${contactName}" por $${total}`,
      link: "/quotes",
    });

    if (session.user.role === "OPERATOR") {
      await notifyAdmins({
        type: "QUOTE_CREATED",
        title: "Nuevo presupuesto creado",
        message: `<strong>${escapeHtml(operatorName)}</strong> creó un presupuesto para <strong>${escapeHtml(contactName)}</strong> por $${total}.`,
        link: "/quotes",
      });
    }

    return NextResponse.json(quote, { status: 201 });
  } catch (error) {
    log.error({ err: error }, "Error creating quote");
    return NextResponse.json(
      { error: "Error creating quote" },
      { status: 500 }
    );
  }
}
