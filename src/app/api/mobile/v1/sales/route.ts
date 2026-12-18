import { NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getRecentRates, getUsdRate } from "@/lib/exchange-rate";
import { chargePriceUsd, round2, usdToArs } from "@/lib/pricing";
import { precioDelCorteArs, precioDelCorteVale } from "@/lib/corte-precio";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
import { requireMobileAuth } from "@/lib/mobile-auth";
import { withMobileCors, mobileCorsPreflight } from "@/lib/mobile-cors";
import { sendNotification, escapeHtml, logOperatorAction, notifyAdmins } from "@/lib/notifications";
import { confirmSale } from "@/lib/sales";
import { avisarFacturaPendiente } from "@/lib/factura-notify";
import { notifyNewPurchase } from "@/lib/client-portal";
import { resolveSaleDiscount } from "@/lib/discount-tags";
import { getOperatorDiscountMaxPct } from "@/lib/discount-settings";
import { validateBody } from "@/lib/api-validation";
import { serializeSaleDetail } from "@/lib/mobile-sale";
import { computeSaleRemaining, sumCreditedReturns } from "@/lib/account-calc";
import { createLogger } from "@/lib/logger";
import { REMITO_SUMMARY_SELECT } from "@/lib/remito-document";

const log = createLogger("api/mobile/v1/sales");

const saleItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  /**
   * La etiqueta de descuento de ESTA línea. El POS la manda solo cuando el
   * vendedor la cambió a mano, y **eso solo lo puede hacer ADMIN/SUPERADMIN**:
   * mandarla como OPERATOR con un valor distinto del pactado corta la venta con
   * un 400 legible. Ver resolveSaleDiscount().
   */
  discountTagId: z.string().nullish(),
  /**
   * Venta por metro (mismos campos que POST /api/sales): `meters` es el largo de
   * cada corte, `sourceRollId` el rollo abierto del que sale, `quantity` la
   * cantidad de cortes y `unitPrice` el precio de UN corte (metros × el precio
   * por metro). Ver src/lib/rollo-cortes.ts.
   */
  meters: z.number().int().positive().max(1000).optional(),
  sourceRollId: z.string().min(1).optional(),
  warrantiesPerCut: z.number().int().min(1).max(50).optional(),
});

const createSaleSchema = z.object({
  contactId: z.string().min(1),
  items: z.array(saleItemSchema).min(1),
  discount: z.number().nonnegative().default(0),
  notes: z.string().optional(),
  requiresFactura: z.boolean().default(false),
  taxId: z.string().optional(), // RUT/CUIT/CUIL, only relevant when requiresFactura is true
});

export function OPTIONS() {
  return mobileCorsPreflight();
}

// Recent sales, newest first — feeds the "Consultar venta" screen.
export async function GET(request: Request) {
  const gate = await requireMobileAuth(request);
  if (!gate.success) return withMobileCors(gate.response);

  try {
    const { searchParams } = new URL(request.url);
    const contactId = searchParams.get("contactId") || undefined;

    const sales = await prisma.sale.findMany({
      where: contactId ? { contactId } : undefined,
      take: 50,
      // `status` viaja para que la app pueda distinguir una venta anulada de
      // una viva: antes el badge salia solo del saldo y una CANCELLED se
      // mostraba como "Pendiente".

      include: {
        contact: { select: { id: true, firstName: true, lastName: true, company: true } },
        items: { select: { id: true, quantity: true } },
        payments: { select: { amount: true } },
        returns: { select: { total: true, refund: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const formatted = sales.map((sale) => {
      const totalPaid = sale.payments.reduce((sum, p) => sum + Number(p.amount), 0);
      return {
        id: sale.id,
        number: sale.number,
        contactName:
          sale.contact.company || `${sale.contact.firstName} ${sale.contact.lastName}`.trim(),
        total: Number(sale.total),
        totalPaid,
        remaining: computeSaleRemaining({
          total: Number(sale.total),
          paid: totalPaid,
          creditedReturns: sumCreditedReturns(sale.returns),
        }),
        status: sale.status,
        itemsCount: sale.items.length,
        createdAt: sale.createdAt.toISOString(),
      };
    });

    return withMobileCors(NextResponse.json({ sales: formatted }));
  } catch (error) {
    log.error({ err: error }, "Error fetching sales");
    return withMobileCors(NextResponse.json({ error: "Error al buscar ventas" }, { status: 500 }));
  }
}

export async function POST(request: Request) {
  const gate = await requireMobileAuth(request);
  if (!gate.success) return withMobileCors(gate.response);
  const { sub: userId, name: operatorName, role } = gate.user;

  const json = await request.json().catch(() => null);
  const validation = validateBody(createSaleSchema, json);
  if (!validation.success) return withMobileCors(validation.response);
  // `discount` es la concesion cargada a mano en el POS. El descuento pactado
  // del contacto (su etiqueta) lo resuelve el servidor y se suma a este, asi el
  // POS no tiene que reimplementar el calculo ni puede salteárselo.
  const { contactId, items, discount: manualDiscount, notes, requiresFactura, taxId } = validation.data;

  for (const item of items) {
    if (Boolean(item.meters) !== Boolean(item.sourceRollId)) {
      return withMobileCors(
        NextResponse.json(
          { error: "Una línea por metro necesita los metros y el rollo abierto del que se corta." },
          { status: 400 }
        )
      );
    }
  }

  try {
    // El carrito manda el precio que vio el vendedor al armarlo, y hasta ahora
    // se aceptaba tal cual: un precio cacheado (o un 0 mandado a mano) entraba
    // sin chistar. Se contrasta contra el precio real y se corta con un mensaje
    // que nombra el producto, para que el vendedor lo vuelva a agregar en vez
    // de cerrar la venta al precio viejo.
    //
    // El precio real es en dólares, así que se acepta cualquiera de las
    // cotizaciones de las últimas 24 horas: que el dólar se mueva mientras el
    // vendedor arma el carrito no puede tirarle la venta.
    await ensureUsdPrices();
    const rates = await getRecentRates();
    const rate = (await getUsdRate())?.venta ?? null;
    if (rate === null) {
      throw new Error("No hay cotización del dólar para calcular los precios. Probá de nuevo en un minuto.");
    }
    const productIds = [...new Set(items.map((i) => i.productId))];
    const catalogo = await prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, name: true, listPriceUsd: true, promoPriceUsd: true, meterPriceUsd: true },
    });
    const precioReal = new Map(catalogo.map((p) => [p.id, chargePriceUsd(p)]));

    for (const item of items) {
      const esperado = precioReal.get(item.productId);
      if (esperado === undefined) {
        throw new Error("Uno de los productos del carrito ya no existe. Volvé a armarlo.");
      }
      const producto = catalogo.find((p) => p.id === item.productId);
      const nombre = producto?.name ?? "un producto";
      if (item.meters) {
        // Por metro el precio sale del precio por metro, no del de lista; el
        // rollo entero y el corte son precios aparte (la promoción no toca el del metro).
        if (precioDelCorteArs(producto?.meterPriceUsd, item.meters, rate) === null) {
          throw new Error(`"${nombre}" no se vende por metro.`);
        }
        if (!precioDelCorteVale(producto?.meterPriceUsd, item.meters, item.unitPrice, rates)) {
          throw new Error(
            `El precio por metro de "${nombre}" cambió (ahora $${precioDelCorteArs(producto?.meterPriceUsd, item.meters, rate)!.toLocaleString("es-AR")} por ${item.meters} m). Volvé a agregarlo al carrito.`
          );
        }
        continue;
      }
      if (esperado === null) {
        throw new Error(`"${nombre}" no tiene precio cargado en el CRM.`);
      }
      if (!rates.some((r) => usdToArs(esperado, r) === Math.round(item.unitPrice))) {
        throw new Error(
          `El precio de "${nombre}" cambió (ahora $${usdToArs(esperado, rate)!.toLocaleString("es-AR")}). Volvé a agregarlo al carrito.`
        );
      }
    }

    const subtotal = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    // `allowOverride` por rol: esta ruta acepta OPERATOR —es el vendedor en la
    // calle— y cambiar la etiqueta de una linea es regalar margen sin que nadie
    // lo apruebe. El acuerdo pactado del contacto es el piso, y para un OPERATOR
    // no se negocia.
    //
    // Se RECHAZA y no se ignora en silencio: money.ts del POS calcula el total
    // local para cantarselo al taller antes de confirmar, asi que usar otra
    // etiqueta de la que el vendedor vio deja anotado un numero distinto del que
    // canto. Mismo criterio que el chequeo de precios de arriba.
    const resolved = await resolveSaleDiscount(
      contactId,
      items.map((item) => ({
        productId: item.productId,
        total: item.quantity * item.unitPrice,
        unitPrice: item.unitPrice,
        discountTagId: item.discountTagId,
        // Por metro no se aplican escalafones (decisión del 2026-12-11, igual que /api/sales).
        sinEscalafon: Boolean(item.meters),
      })),
      manualDiscount,
      { allowOverride: role === "ADMIN" || role === "SUPERADMIN" }
    );
    if (!resolved.ok) throw new Error(resolved.error);
    // El descuento a mano de un OPERATOR tiene tope: sin él, la escala de
    // descuentos se saltea tipeando el número en el POS.
    if (role === "OPERATOR" && manualDiscount > 0) {
      const maxPct = await getOperatorDiscountMaxPct();
      const tope = round2(((subtotal - resolved.tagDiscount) * maxPct) / 100);
      if (manualDiscount > tope) {
        throw new Error(
          `El descuento a mano no puede pasar del ${maxPct}% ($${tope.toLocaleString("es-AR")} en esta venta). ` +
            "Para un descuento mayor, pedile a un administrador que registre la venta."
        );
      }
    }
    const { discount, tagDiscount, discountTagId, discountTagLabel } = resolved;
    // Misma regla que /api/sales: el precio ya incluye el IVA.
    // money.ts del POS replica esta cuenta para cantarle el total al taller
    // antes de confirmar, asi que los dos lados tienen que decir lo mismo. Lo
    // que pide factura dispara el recordatorio a quien factura, abajo, apenas
    // la venta queda confirmada.
    const total = round2(subtotal - discount);
    const exchangeRate = rate;

    // Productos con garantía que se quedaron sin rollo al confirmar.

    let sinRollo: string[] = [];


    const result = await prisma.$transaction(async (tx) => {
      // Mismo chequeo que POST /api/sales: el rollo del que se corta tiene que
      // ser de ese producto y estar abierto. Los metros que le quedan los
      // controla cortarParaLinea al confirmar, con el rollo bloqueado.
      for (const item of items) {
        if (!item.sourceRollId) continue;
        const rollo = await tx.warrantyRoll.findUnique({
          where: { id: item.sourceRollId },
          select: { productId: true, status: true },
        });
        if (!rollo || rollo.productId !== item.productId || rollo.status !== "OPEN") {
          throw new Error("El rollo elegido para cortar no está abierto o no es de ese producto. Volvé a elegirlo.");
        }
      }

      // If invoicing was requested and a tax id was captured on the spot,
      // keep the contact's record up to date (same free-text `cuit` field
      // the dashboard's sale form reads from/writes to).
      if (requiresFactura && taxId) {
        await tx.contact.update({ where: { id: contactId }, data: { cuit: taxId } });
      }

      const sale = await tx.sale.create({
        data: {
          contactId,
          userId,
          requiresFactura,
          subtotal,
          discount,
          tagDiscount,
          discountTagId,
          discountTagLabel,
          total,
          exchangeRate,
          notes,
          items: {
            // Por indice, no por productId: el carrito puede repetir el mismo
            // producto en dos lineas.
            create: items.map((item, i) => ({
              productId: item.productId,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              total: item.quantity * item.unitPrice,
              meters: item.meters ?? null,
              sourceRollId: item.sourceRollId ?? null,
              warrantiesPerCut: item.meters ? (item.warrantiesPerCut ?? 1) : null,
              discountTagId: resolved.lines[i].discountTagId,
              discountTagLabel: resolved.lines[i].discountTagLabel,
              tagDiscount: resolved.lines[i].tagDiscount,
            })),
          },
        },
        include: { items: true, contact: true },
      });

      await tx.remito.create({ data: { saleId: sale.id } });

      // A point-of-sale transaction is final the moment it's entered — there's
      // no "confirm later" step at a physical register, unlike the desktop
      // CRM's PENDING sales. So this creates AND confirms in the same
      // transaction, which is what actually moves stock and assigns the
      // warranty roll. If stock is short, the whole sale fails to create
      // (same behavior as before this change).
      const conf = await confirmSale(tx, sale.id, userId, " (app móvil)");
      sinRollo = conf.sinRollo;

      if (sale.contact.type === "LEAD") {
        await tx.contact.update({ where: { id: contactId }, data: { type: "CLIENT" } });
      }

      return sale;
    });

    // Mismo aviso que en el CRM de escritorio: la venta se cerró, pero el

    // Cliente no va a ver esos rollos en su panel.

    if (sinRollo.length > 0) {

      await notifyAdmins({

        type: "SALE_WITHOUT_ROLL",

        title: "Una venta quedó sin rollo de garantía",

        message: `Una venta de la app móvil se confirmó sin rollos libres de: ${sinRollo.join(", ")}.`,

        link: `/sales/${result.id}`,

        email: true,

      });

    }


    // La venta del POS nace confirmada, así que el recordatorio de facturación
    // sale acá mismo. Después del commit y sin await que pueda tumbar la
    // respuesta: `avisarFacturaPendiente` se traga lo suyo.
    if (requiresFactura) {
      await avisarFacturaPendiente(result.id);
    }

    const sale = await prisma.sale.findUnique({
      where: { id: result.id },
      include: {
        contact: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            company: true,
            cuit: true,
            type: true,
            email: true,
            phone: true,
            assignedTo: { select: { id: true, name: true, email: true } },
          },
        },
        items: { include: { product: { select: { id: true, name: true, sku: true } } } },
        remito: { select: REMITO_SUMMARY_SELECT },
        payments: true,
        returns: { select: { total: true, refund: true } },
      },
    });

    const contactName =
      sale?.contact.company || `${sale?.contact.firstName} ${sale?.contact.lastName}`.trim() || "";
    const wasConverted = result.contact.type === "LEAD";

    await notifyNewPurchase(result.contactId, result.number, Number(result.total));

    if (sale?.contact.assignedTo) {
      await sendNotification({
        userId: sale.contact.assignedTo.id,
        userEmail: sale.contact.assignedTo.email!,
        userName: sale.contact.assignedTo.name,
        type: "SALE_CREATED",
        title: "Nueva venta registrada",
        message: `Se registró una venta a <strong>${escapeHtml(contactName)}</strong> por $${sale.total}.`,
        link: "/sales",
      });
    }

    await logOperatorAction({
      userId,
      action: "SALE_CREATED",
      entityType: "SALE",
      entityId: result.id,
      description: `Registró una venta a "${contactName}" por $${result.total} (app móvil)`,
      link: "/sales",
    });

    if (wasConverted) {
      await logOperatorAction({
        userId,
        action: "LEAD_CONVERTED",
        entityType: "CLIENT",
        entityId: result.contactId,
        description: `Convirtió "${contactName}" de lead a cliente (app móvil)`,
        link: "/clients",
      });
    }

    if (role === "OPERATOR") {
      await notifyAdmins({
        type: "SALE_CREATED",
        title: "Nueva venta registrada",
        message: `<strong>${escapeHtml(operatorName)}</strong> registró una venta a <strong>${escapeHtml(contactName)}</strong> por $${result.total} desde la app móvil${wasConverted ? " (lead convertido a cliente)" : ""}.`,
        link: "/sales",
      });
    }

    return withMobileCors(NextResponse.json({ sale: serializeSaleDetail(sale!) }, { status: 201 }));
  } catch (error) {
    log.error({ err: error }, "Error creating sale");
    // Los errores de negocio —"Stock insuficiente para X", el precio que
    // cambió— son exactamente lo que el vendedor necesita leer. Los de Prisma
    // no: llevan nombres de tabla y de columna adentro y no le dicen nada.
    const esDePrisma =
      error instanceof Prisma.PrismaClientKnownRequestError ||
      error instanceof Prisma.PrismaClientUnknownRequestError ||
      error instanceof Prisma.PrismaClientValidationError ||
      error instanceof Prisma.PrismaClientInitializationError;
    const message =
      error instanceof Error && !esDePrisma ? error.message : "Error al crear la venta";
    return withMobileCors(NextResponse.json({ error: message }, { status: 400 }));
  }
}
