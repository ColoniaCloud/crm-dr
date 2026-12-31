import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { createLogger } from "@/lib/logger";
import { logOperatorAction, ensurePaymentAuditTable, notifyAdmins } from "@/lib/notifications";
import { confirmSale, restoreSaleStock } from "@/lib/sales";
import { getSaleBalance, lockSale } from "@/lib/payments";
import { round2, toCents } from "@/lib/account-calc";
import { avisarFacturaPendiente } from "@/lib/factura-notify";
import { REMITO_SUMMARY_SELECT } from "@/lib/remito-document";
import { linkPublicoDeGarantia } from "@/lib/warranty";

const log = createLogger("api/sales/[id]");

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const { id } = await params;

    const sale = await prisma.sale.findUnique({
      where: { id },
      include: {
        contact: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            company: true,
            email: true,
            phone: true,
            cuit: true,
            type: true,
            // Para el PDF del remito, que se descarga desde la ficha.
            address: true,
            city: true,
            state: true,
          },
        },
        user: {
          select: { id: true, name: true },
        },
        items: {
          include: {
            product: {
              select: { id: true, name: true, category: true, sku: true },
            },
            warrantyRolls: {
              orderBy: { fullRollCode: "asc" },
              select: {
                fullRollCode: true,
                installations: {
                  where: { status: "PENDING" },
                  select: { activationToken: true, status: true },
                },
              },
            },
          },
        },
        payments: {
          orderBy: { paidAt: "desc" },
        },
        returns: { select: { total: true, refund: true } },
        remito: { select: REMITO_SUMMARY_SELECT },
        paymentPlan: {
          include: {
            installments: {
              orderBy: { number: "asc" },
              include: { allocations: { select: { amount: true } } },
            },
          },
        },
      },
    });

    if (!sale) {
      return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
    }

    // El activationToken es la capacidad completa sobre la garantía: no sale
    // crudo. ADMIN+ recibe el link público ya armado (kristallfilm.com; el CRM
    // no tiene página pública de garantía) y un OPERATOR no recibe nada.
    const esAdmin = session.user.role === "ADMIN" || session.user.role === "SUPERADMIN";
    return NextResponse.json({
      ...sale,
      items: sale.items.map((item) => ({
        ...item,
        warrantyRolls: item.warrantyRolls.map((roll) => ({
          fullRollCode: roll.fullRollCode,
          installations: esAdmin
            ? roll.installations.map(({ activationToken, status }) => ({
                status,
                activationUrl: linkPublicoDeGarantia(activationToken),
              }))
            : [],
        })),
      })),
    });
  } catch (error) {
    log.error({ err: error }, "Error fetching sale");
    return NextResponse.json({ error: "Error al obtener venta" }, { status: 500 });
  }
}

// Same-tier gate as creating/deleting a sale (OPERATOR can't do either).
// DELIVERED and CANCELLED are terminal — nothing transitions out of them
// through this endpoint (CANCELLED sales aren't un-cancelled; a mistaken
// DELIVERED would need a SUPERADMIN to sort out, same as any other data fix).
const VALID_TRANSITIONS: Record<string, string[]> = {
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["DELIVERED", "CANCELLED"],
  DELIVERED: [],
  CANCELLED: [],
};

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  if (session.user.role !== "ADMIN" && session.user.role !== "SUPERADMIN") {
    return NextResponse.json({ error: "Acceso restringido" }, { status: 403 });
  }

  const { id } = await params;

  try {
    const existing = await prisma.sale.findUnique({
      where: { id },
      include: {
        contact: { select: { firstName: true, lastName: true, company: true } },
        items: { select: { productId: true } },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
    }
    // Los productos se necesitan antes de abrir la transacción, para bloquearlos.
    const productIds = existing.items.map((i) => i.productId);

    const body = await request.json();
    const { status, ...rest } = body as { status?: string; [key: string]: unknown };

    const cName =
      existing.contact.company ||
      `${existing.contact.firstName} ${existing.contact.lastName}`.trim();

    // Productos con garantía que se quedaron sin rollo al confirmar.
    let sinRollo: string[] = [];
    // Si esta llamada es la que confirmó la venta. No alcanza con mirar
    // `status`: un PUT que manda CONFIRMED sobre una venta ya confirmada no
    // entra a la transacción, y avisaría de nuevo por una venta ya avisada.
    let reciénConfirmada = false;

    if (status && status !== existing.status) {
      const allowed = VALID_TRANSITIONS[existing.status] ?? [];
      if (!allowed.includes(status)) {
        return NextResponse.json(
          { error: `No se puede pasar una venta de ${existing.status} a ${status}` },
          { status: 400 }
        );
      }

      await prisma.$transaction(async (tx) => {
        if (status === "CONFIRMED") {
          const r = await confirmSale(tx, id, productIds, session.user.id);
          sinRollo = r.sinRollo;
          reciénConfirmada = true;
        } else if (status === "CANCELLED") {
          const restored = await restoreSaleStock(tx, id, { status: existing.status, productIds }, session.user.id, `Venta #${existing.number} cancelada`);
          if (!restored.ok) throw new Error(restored.error);
          await tx.sale.update({ where: { id }, data: { status: "CANCELLED", ...rest } });
        } else {
          // DELIVERED: no stock/warranty side effects, already handled at CONFIRMED.
          await tx.sale.update({ where: { id }, data: { status: status as Prisma.SaleUpdateInput["status"], ...rest } });
        }
      });
    } else if (Object.keys(rest).length > 0) {
      await prisma.sale.update({ where: { id }, data: rest });
    }

    // El recordatorio de facturación va acá, después del commit y solo al
    // pasar a CONFIRMED: una venta PENDING todavía puede no existir nunca, y
    // avisar de esas llena la bandeja de quien factura con ventas que se
    // cancelan. No tira: se traga su propio error (factura-notify.ts).
    if (reciénConfirmada && existing.requiresFactura) {
      await avisarFacturaPendiente(id);
    }

    const updated = await prisma.sale.findUnique({ where: { id } });

    // Si algún producto con garantía se quedó sin rollo, avisarlo. La venta se
    // confirmó igual —la mercadería sale y el stock lo permitía—, pero sin este
    // aviso el operador se entera cuando el Cliente le pregunta por qué no ve
    // su rollo en el panel.
    if (sinRollo.length > 0) {
      await notifyAdmins({
        type: "SALE_WITHOUT_ROLL",
        title: "Una venta quedó sin rollo de garantía",
        message:
          `La venta #${existing.number} de "${cName}" se confirmó, pero no había rollos libres de: ` +
          `${sinRollo.join(", ")}. El Cliente no va a ver esos rollos en su panel. ` +
          `Revisá que el stock de garantías esté cargado.`,
        link: `/sales/${id}`,
        email: true,
      });
    }

    await logOperatorAction({
      userId: session.user.id,
      action: "UPDATE_SALE",
      entityType: "SALE",
      entityId: id,
      description: `Actualizó venta #${existing.number} de "${cName}"${status ? ` → ${status}` : ""}`,
      link: `/sales/${id}`,
    });

    return NextResponse.json(
      sinRollo.length > 0 ? { ...updated, sinRollo } : updated
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error al actualizar venta";
    log.error({ err: error }, "Error updating sale");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  if (session.user.role !== "SUPERADMIN") {
    return NextResponse.json({ error: "Solo SUPERADMIN puede editar el total de una venta" }, { status: 403 });
  }

  const { id } = await params;

  try {
    const existing = await prisma.sale.findUnique({
      where: { id },
      include: { contact: { select: { firstName: true, lastName: true, company: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
    }

    const body = await request.json();
    const { total, subtotal, discount, tax, reason } = body as {
      total: number;
      subtotal?: number;
      discount?: number;
      tax?: number;
      reason?: string;
    };

    if (typeof total !== "number" || total < 0) {
      return NextResponse.json({ error: "El total debe ser un número positivo" }, { status: 400 });
    }

    const oldValues = {
      total: Number(existing.total),
      subtotal: Number(existing.subtotal),
      discount: Number(existing.discount),
      tax: Number(existing.tax),
    };
    const newValues = {
      total,
      subtotal: subtotal ?? oldValues.subtotal,
      discount: discount ?? oldValues.discount,
      tax: tax ?? oldValues.tax,
    };

    // Con la venta bloqueada, para que un cobro simultáneo no pase su tope
    // contra el total viejo mientras acá se baja.
    const result = await prisma.$transaction(async (tx) => {
      await lockSale(tx, id);

      if (toCents(total) !== toCents(oldValues.total)) {
        // Bajar el total por debajo de lo cobrado dejaba la venta con saldo
        // negativo sin que nadie lo decidiera como saldo a favor.
        const balance = await getSaleBalance(id, tx);
        const comprometido = balance ? balance.paid + balance.creditedReturns : 0;
        if (toCents(total) < toCents(comprometido)) {
          return {
            ok: false as const,
            error: `El total no puede quedar por debajo de lo ya cobrado o acreditado ($${round2(comprometido).toLocaleString("es-AR")}).`,
          };
        }

        // Las cuotas suman el total viejo y no se recalculan solas: el plan
        // seguiría pidiendo la plata de antes.
        const plan = await tx.paymentPlan.findUnique({ where: { saleId: id }, select: { status: true } });
        if (plan?.status === "ACTIVE") {
          return {
            ok: false as const,
            error: "Esta venta tiene un plan de cuotas activo. Cancelá el plan, editá el total y volvé a crearlo.",
          };
        }
      }

      const sale = await tx.sale.update({
        where: { id },
        data: {
          total: new Prisma.Decimal(total),
          ...(subtotal !== undefined && { subtotal: new Prisma.Decimal(subtotal) }),
          ...(discount !== undefined && { discount: new Prisma.Decimal(discount) }),
          ...(tax !== undefined && { tax: new Prisma.Decimal(tax) }),
        },
      });
      return { ok: true as const, sale };
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 409 });
    }
    const updated = result.sale;

    const contactName =
      existing.contact.company ||
      `${existing.contact.firstName} ${existing.contact.lastName}`.trim();
    const auditDesc = `Editó total de venta #${existing.number} de "${contactName}": $${oldValues.total} → $${total}${reason ? ` (Motivo: ${reason})` : ""}`;

    await ensurePaymentAuditTable();
    const auditId = crypto.randomUUID();
    await prisma.$executeRaw`
      INSERT INTO payment_audit_logs (id, saleId, paymentId, userId, action, oldValues, newValues, description, createdAt)
      VALUES (
        ${auditId},
        ${id},
        NULL,
        ${session.user.id},
        'EDITED',
        ${JSON.stringify({ ...oldValues, reason: null })},
        ${JSON.stringify({ ...newValues, reason: reason ?? null })},
        ${auditDesc},
        NOW(3)
      )
    `;

    await logOperatorAction({
      userId: session.user.id,
      action: "EDIT_SALE_TOTAL",
      entityType: "SALE",
      entityId: id,
      description: auditDesc,
      link: `/sales/${id}`,
    });

    return NextResponse.json(updated);
  } catch (error) {
    log.error({ err: error }, "Error updating sale total");
    return NextResponse.json({ error: "Error al actualizar el total de la venta" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    if (session.user.role !== "SUPERADMIN") {
      return NextResponse.json({ error: "Solo SUPERADMIN puede eliminar ventas" }, { status: 403 });
    }

    const { id } = await params;

    const sale = await prisma.sale.findUnique({
      where: { id },
      include: {
        contact: { select: { firstName: true, lastName: true, company: true } },
        items: { select: { productId: true } },
        returns: { select: { number: true }, orderBy: { number: "asc" } },
      },
    });

    if (!sale) {
      return NextResponse.json({ error: "Venta no encontrada" }, { status: 404 });
    }

    // Las devoluciones ya movieron stock y cuenta corriente: borrar la venta las
    // dejaría sin respaldo. La base también lo frena, pero con un error técnico.
    if (sale.returns.length > 0) {
      const lista = sale.returns.map((r) => `#${r.number}`).join(", ");
      return NextResponse.json(
        {
          error: `La venta #${sale.number} no se puede eliminar porque tiene devoluciones cargadas (${lista}). Tiene que quedar en el historial.`,
        },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      // No-op if the sale was still PENDING (nothing was ever decremented);
      // restores stock + releases the warranty roll if it had been CONFIRMED
      // or DELIVERED — same logic CANCELLED uses via PUT. Also blocks (and
      // rolls back the whole delete) if the sale has money collected: before,
      // this line deleted the payments and, by cascade, their audit history.
      const vista = { status: sale.status, productIds: sale.items.map((i) => i.productId) };
      const restored = await restoreSaleStock(tx, id, vista, session.user.id, `Venta #${sale.number} eliminada`);
      if (!restored.ok) throw new Error(restored.error);
      // Lo que queda son pagos netos en cero (cobrados y devueltos en
      // efectivo): sin esto el FK de payments frena el borrado.
      await tx.payment.deleteMany({ where: { saleId: id } });
      await tx.remito.deleteMany({ where: { saleId: id } });
      await tx.saleItem.deleteMany({ where: { saleId: id } });
      await tx.sale.delete({ where: { id } });
    });

    const cName = sale.contact.company || `${sale.contact.firstName} ${sale.contact.lastName}`.trim();
    await logOperatorAction({ userId: session.user.id, action: "DELETE_SALE", entityType: "SALE", entityId: id, description: `Eliminó venta de "${cName}"` });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error al eliminar venta";
    log.error({ err: error }, "Error deleting sale");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
