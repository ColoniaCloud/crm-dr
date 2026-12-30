import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUsdRate } from "@/lib/exchange-rate";
import { round2 } from "@/lib/pricing";
import { auth } from "@/lib/auth";
import { escapeHtml } from "@/lib/notifications";
import { resolveSaleDiscount } from "@/lib/discount-tags";
import { createSaleTx, afterSaleCreated, CreditoRechazado, StockInsuficiente } from "@/lib/sale-create";
import { z } from "zod";
import { validateBody } from "@/lib/api-validation";
import { createLogger } from "@/lib/logger";
import { REMITO_SUMMARY_SELECT } from "@/lib/remito-document";
const log = createLogger("api/sales");

const saleItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  productUnitId: z.string().optional(),
  /**
   * La etiqueta de descuento de ESTA línea, cuando quien vende la cambió a mano.
   *
   * Omitirla es lo normal: entonces manda el acuerdo pactado del contacto. `null`
   * explícito es distinto de omitirla — es "Sin descuento" pisando una etiqueta
   * que sí correspondía. Las dos cosas las distingue `resolveSaleDiscount`.
   */
  discountTagId: z.string().nullish(),
  /**
   * Venta por metro: metros de cada corte (enteros), el rollo abierto del que
   * salen y cuántas garantías lleva cada corte. `quantity` es la cantidad de
   * cortes y `unitPrice` el precio de uno. Ver src/lib/rollo-cortes.ts.
   */
  meters: z.number().int().positive().max(1000).optional(),
  sourceRollId: z.string().optional(),
  warrantiesPerCut: z.number().int().min(1).max(50).optional(),
});

const createSaleSchema = z.object({
  contactId: z.string().min(1),
  items: z.array(saleItemSchema).min(1),
  type: z.enum(["REGULAR", "CONSIGNMENT"]).default("REGULAR"),
  discount: z.number().nonnegative().default(0),
  notes: z.string().optional(),
  requiresFactura: z.boolean().default(false),
  /**
   * Qué hacer con la venta además de crearla, todo en la misma transacción:
   * - `save`: queda PENDING, no mueve stock (la venta sin stock, o la que se
   *   confirma después). Es el default para que quien no lo mande —conversión
   *   de presupuestos, scripts— siga igual que antes.
   * - `confirm`: la confirma (descuenta stock, asigna rollos).
   * - `deliver`: la confirma y la marca entregada. El remito queda SIN firmar:
   *   firmar es un paso aparte, con su propia ruta.
   *
   * Va en el mismo request y no como un PUT después a propósito: si el segundo
   * paso fallaba (falta de stock) quedaba creada una venta PENDING que el
   * operador no pidió.
   */
  action: z.enum(["save", "confirm", "deliver"]).default("save"),
});

export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }
    const role = session.user.role as string;
    if (role !== "ADMIN" && role !== "SUPERADMIN") {
      return NextResponse.json({ error: "Acceso restringido" }, { status: 403 });
    }
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search");

    const where: Record<string, unknown> = {};

    if (search) {
      where.contact = {
        OR: [
          { firstName: { contains: search } },
          { lastName: { contains: search } },
          { company: { contains: search } },
        ],
      };
    }

    const sales = await prisma.sale.findMany({
      where,
      take: 200,
      include: {
        contact: {
          select: { id: true, firstName: true, lastName: true, company: true },
        },
        user: {
          select: { id: true, name: true },
        },
        items: {
          include: {
            product: {
              select: { id: true, name: true, category: true, sku: true },
            },
          },
        },
        payments: true,
        remito: { select: REMITO_SUMMARY_SELECT },
      },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(sales);
  } catch (error) {
    log.error({ err: error }, "Error fetching sales");
    return NextResponse.json(
      { error: "Error fetching sales" },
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
    const parsed = validateBody(createSaleSchema, body);
    if (!parsed.success) return parsed.response;
    // `discount` del body es la concesion que cargo a mano quien vende. El
    // descuento de la etiqueta del contacto lo calcula el servidor mas abajo y
    // se suma a este — ver src/lib/discount-tags.ts.
    const { contactId, type, discount: manualDiscount, notes, requiresFactura, action } = parsed.data;

    // A specific traced roll (productUnitId) is always exactly 1 unit —
    // ignore whatever quantity the client sent for those items.
    const items = parsed.data.items.map((item) =>
      item.productUnitId ? { ...item, quantity: 1 } : item
    );
    for (const item of items) {
      if (Boolean(item.meters) !== Boolean(item.sourceRollId) || (item.meters && item.productUnitId)) {
        return NextResponse.json(
          { error: "Una línea por metro necesita los metros y el rollo abierto del que se corta." },
          { status: 400 }
        );
      }
    }

    const subtotal = items.reduce(
      (sum: number, item: { quantity: number; unitPrice: number }) =>
        sum + item.quantity * item.unitPrice,
      0
    );
    // Read-only, antes de abrir la transaccion (igual que el gate de credito).
    //
    // `allowOverride: true` sin chequear el rol porque esta ruta ya es ADMIN+
    // (arriba): nadie por debajo de ADMIN llega a este formulario. La que sí
    // tiene que chequearlo es /api/mobile/v1/sales, que acepta OPERATOR.
    const resolved = await resolveSaleDiscount(
      contactId,
      items.map((item) => ({
        productId: item.productId,
        total: item.quantity * item.unitPrice,
        unitPrice: item.unitPrice,
        discountTagId: item.discountTagId,
        sinEscalafon: Boolean(item.meters),
      })),
      manualDiscount,
      { allowOverride: true }
    );
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: 400 });
    }
    const { discount, tagDiscount, discountTagId, discountTagLabel } = resolved;
    // El precio de lista ya incluye el IVA: el total es el mismo con o sin
    // factura. `requiresFactura` solo dispara el recordatorio a quien factura
    // (src/lib/factura-notify.ts) al confirmarse la venta.
    const total = round2(subtotal - discount);
    // La venta queda en pesos; la cotización se guarda para poder explicarla.
    const exchangeRate = (await getUsdRate())?.venta ?? null;

    const { sale: result, contactType, sinRollo } = await prisma.$transaction((tx) =>
      createSaleTx(tx, {
        datos: {
          contactId,
          userId: session.user.id,
          type,
          requiresFactura,
          subtotal,
          discount,
          tagDiscount,
          discountTagId,
          discountTagLabel,
          total,
          exchangeRate,
          notes,
        },
        // `resolved.lines` viene en el mismo orden que `items` — por indice y
        // no por productId, porque una venta puede repetir el mismo producto
        // en dos lineas (dos rollos trazados del mismo SKU, por ejemplo).
        items: items.map((item, i) => ({
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          total: item.quantity * item.unitPrice,
          productUnitId: item.productUnitId ?? null,
          meters: item.meters ?? null,
          sourceRollId: item.sourceRollId ?? null,
          warrantiesPerCut: item.meters ? (item.warrantiesPerCut ?? 1) : null,
          discountTagId: resolved.lines[i].discountTagId,
          discountTagLabel: resolved.lines[i].discountTagLabel,
          tagDiscount: resolved.lines[i].tagDiscount,
        })),
        action,
        credito: type === "CONSIGNMENT" ? total : undefined,
      })
    );

    const sale = await prisma.sale.findUnique({
      where: { id: result.id },
      include: {
        contact: { include: { assignedTo: { select: { id: true, name: true, email: true } } } },
        user: { select: { id: true, name: true } },
        items: {
          include: {
            product: true,
            warrantyRolls: { include: { installations: true } },
          },
        },
        remito: { select: REMITO_SUMMARY_SELECT },
        payments: true,
      },
    });

    const contactName = sale?.contact.company || `${sale?.contact.firstName} ${sale?.contact.lastName}`.trim() || "";
    const operatorName = session.user.name || "Operador";
    const wasConverted = contactType === "LEAD";

    await afterSaleCreated({
      sale: result,
      userId: session.user.id,
      role: session.user.role as string,
      contactName,
      assignedTo: sale?.contact.assignedTo,
      facturar: action !== "save" && requiresFactura,
      convertido: wasConverted,
      sinRollo,
      textos: {
        sinRollo:
          `La venta #${result.number} de "${contactName}" se confirmó, pero no había rollos libres de: ` +
          `${sinRollo.join(", ")}. El Cliente no va a ver esos rollos en su panel. ` +
          `Revisá que el stock de garantías esté cargado.`,
        registro:
          `Registró una venta a "${contactName}" por $${result.total}` +
          (action === "deliver" ? " (confirmada y entregada)" : action === "confirm" ? " (confirmada)" : "") +
          (resolved.overridden ? " — con el escalafón de descuento cambiado a mano" : ""),
        link: `/sales/${result.id}`,
        sufijoConversion: "",
        operador: `<strong>${escapeHtml(operatorName)}</strong> registró una venta a <strong>${escapeHtml(contactName)}</strong> por $${result.total}${wasConverted ? " (lead convertido a cliente)" : ""}.`,
      },
    });

    return NextResponse.json(sinRollo.length > 0 ? { ...sale, sinRollo } : sale, { status: 201 });
  } catch (error) {
    if (error instanceof CreditoRechazado) {
      const { error: motivo, code, balance, limit } = error.credito;
      return NextResponse.json({ error: motivo, code, balance, limit }, { status: 400 });
    }
    if (error instanceof StockInsuficiente) {
      return NextResponse.json({ error: error.message, code: "INSUFFICIENT_STOCK" }, { status: 409 });
    }
    log.error({ err: error }, "Error creating sale");
    return NextResponse.json(
      { error: "Error creating sale" },
      { status: 500 }
    );
  }
}
