import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { resolveTierChange } from "@/lib/discount-tier";
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { isAdminRole } from "@/lib/utils";
import { getClientProfile } from "@/lib/client-portal";
import { releaseRollForSaleItem } from "@/lib/warranty";
import { getConsignmentBalance } from "@/lib/credit";
import { WHERE_COMPRADOR } from "@/lib/contact-types";
import { resolveResellerId, RESELLER_SUMMARY_SELECT } from "@/lib/subclients";

// Esta ruta es LA FICHA de un contacto comprador, no "la ficha de un cliente":
// abre igual para CLIENT y para RESELLER, porque /revendedores/[id] reusa esta
// misma pantalla. El que sigue siendo solo CLIENT es el LISTADO (../route.ts):
// si incluyera revendedores, aparecerian duplicados en la seccion Clientes y el
// contador del dashboard dejaria de cuadrar con lo que se ve. Ver
// src/lib/contact-types.ts.
const log = createLogger("api/clients/[id]");

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  try {
    const { id } = await params;

    const [profile, contact, consignmentBalance] = await Promise.all([
      getClientProfile(id),
      prisma.contact.findFirst({
        where: { id, ...WHERE_COMPRADOR },
        include: {
          creditTier: true,
          discountTag: true,
          reseller: { select: RESELLER_SUMMARY_SELECT },
          // Solo un revendedor tiene subclientes; para un cliente esto viene vacío.
          subclients: {
            where: { type: "CLIENT" },
            select: {
              id: true, leadNumber: true, firstName: true, lastName: true, company: true,
              city: true, state: true, phone: true, whatsapp: true, email: true, createdAt: true,
              sales: { where: { status: { not: "CANCELLED" } }, select: { total: true } },
              payments: { where: { sale: { status: { not: "CANCELLED" } } }, select: { amount: true } },
            },
            orderBy: { createdAt: "desc" },
          },
        },
      }),
      getConsignmentBalance(id),
    ]);

    if (!profile || !contact) {
      return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
    }

    // Parse suppliers as JSON array or fallback
    let suppliers: string[] = [];
    if (contact.currentSupplier) {
      try {
        const parsed = JSON.parse(contact.currentSupplier);
        suppliers = Array.isArray(parsed) ? parsed : [contact.currentSupplier];
      } catch {
        suppliers = contact.currentSupplier ? [contact.currentSupplier] : [];
      }
    }

    return NextResponse.json({
      id: contact.id,
      // CLIENT o RESELLER. La ficha del CRM es la misma pantalla para los dos y
      // usa esto para no decirle "Cliente" a un revendedor ni mandarlo de vuelta
      // a la seccion equivocada.
      type: contact.type,
      leadNumber: contact.leadNumber,
      firstName: contact.firstName,
      lastName: contact.lastName,
      name: profile.name,
      company: contact.company,
      sector: contact.sector,
      email: contact.email,
      phone: contact.phone,
      whatsapp: contact.whatsapp,
      address: contact.address,
      city: contact.city,
      state: contact.state,
      cuit: contact.cuit,
      rut: null,
      website: contact.website,
      notes: contact.notes || "",
      suppliers,
      priceRange: contact.currentSupplierPrices || "",
      purchases: profile.purchases,
      payments: profile.payments,
      balance: profile.balance,
      creditTier: contact.creditTier
        ? { id: contact.creditTier.id, code: contact.creditTier.code, name: contact.creditTier.name, limit: contact.creditTier.limit.toString() }
        : null,
      discountTag: contact.discountTag
        ? {
            id: contact.discountTag.id,
            code: contact.discountTag.code,
            name: contact.discountTag.name,
            type: contact.discountTag.type,
            value: contact.discountTag.value.toString(),
            active: contact.discountTag.active,
            level: contact.discountTag.level,
            operatorCanAssign: contact.discountTag.operatorCanAssign,
          }
        : null,
      consignmentBalance,
      reseller: contact.reseller,
      subclients: contact.subclients.map(({ sales, payments, ...sc }) => {
        const purchased = sales.reduce((sum, x) => sum + Number(x.total), 0);
        const paid = payments.reduce((sum, x) => sum + Number(x.amount), 0);
        return { ...sc, purchasesCount: sales.length, balance: purchased - paid };
      }),
    });
  } catch (error) {
    log.error({ err: error }, "Error fetching client");
    return NextResponse.json({ error: "Error al cargar cliente" }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    const { id } = await params;
    const body = await request.json();

    // Full edit mode (PUT-style) when contact fields are present
    const isFullEdit = body.firstName !== undefined || body.lastName !== undefined;

    if (isFullEdit) {
      const data: Record<string, unknown> = {};
      if (body.firstName !== undefined) data.firstName = body.firstName;
      if (body.lastName !== undefined) data.lastName = body.lastName;
      if (body.company !== undefined) data.company = body.company;
      if (body.email !== undefined) data.email = body.email;
      if (body.phone !== undefined) data.phone = body.phone;
      if (body.whatsapp !== undefined) data.whatsapp = body.whatsapp;
      if (body.address !== undefined) data.address = body.address;
      if (body.city !== undefined) data.city = body.city;
      if (body.state !== undefined) data.state = body.state;
      if (body.cuit !== undefined) data.cuit = body.cuit;
      if (body.website !== undefined) data.website = body.website;
      if (body.notes !== undefined) data.notes = body.notes;
      if (body.sector !== undefined) data.sector = body.sector;
      if (body.suppliers !== undefined) data.currentSupplier = JSON.stringify(body.suppliers);
      if (body.priceRange !== undefined) data.currentSupplierPrices = body.priceRange;

      const result = await prisma.contact.updateMany({
        where: { id, ...WHERE_COMPRADOR },
        data,
      });

      if (result.count === 0) {
        return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
      }

      await logOperatorAction({ userId: session.user.id, action: "UPDATE_CLIENT", entityType: "CLIENT", entityId: id, description: `Editó cliente (edición completa)`, link: `/clients/${id}` });
      return NextResponse.json({ ok: true });
    }

    // Legacy partial update (notes, suppliers, priceRange, creditTierId, discountTagId)
    const { notes, suppliers, priceRange, creditTierId, discountTagId } = body;

    const data: Record<string, unknown> = {};
    // Asignar / cambiar / quitar el revendedor de un cliente. Solo un CLIENT
    // puede ser subcliente: un revendedor colgado de otro no tiene sentido hoy.
    if (body.resellerId !== undefined) {
      const reseller = await resolveResellerId(body.resellerId);
      if (!reseller.ok) return NextResponse.json({ error: reseller.error }, { status: 400 });
      if (reseller.value === id) return NextResponse.json({ error: "Un contacto no puede ser su propio revendedor" }, { status: 400 });
      const target = await prisma.contact.findFirst({ where: { id, ...WHERE_COMPRADOR }, select: { type: true } });
      if (target && target.type !== "CLIENT") {
        return NextResponse.json({ error: "Solo un cliente puede asignarse a un revendedor" }, { status: 400 });
      }
      data.resellerId = reseller.value;
    }
    if (notes !== undefined) data.notes = notes;
    if (suppliers !== undefined) data.currentSupplier = JSON.stringify(suppliers);
    if (priceRange !== undefined) data.currentSupplierPrices = priceRange;
    if (creditTierId !== undefined) data.creditTierId = creditTierId || null;
    // El escalafón de descuento. `null` (o "") lo quita: vuelve a precio de lista.
    let tierLog: string | null = null;
    if (discountTagId !== undefined) {
      const tier = await resolveTierChange(id, discountTagId || null, session.user.role);
      if (!tier.ok) return NextResponse.json({ error: tier.error }, { status: tier.status });
      data.discountTagId = discountTagId || null;
      tierLog = tier.log;
    }

    const result = await prisma.contact.updateMany({
      where: { id, ...WHERE_COMPRADOR },
      data,
    });

    if (result.count === 0) {
      return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
    }

    await logOperatorAction({
      userId: session.user.id,
      action: tierLog ? "DISCOUNT_TIER_CHANGED" : "UPDATE_CLIENT",
      entityType: "CLIENT",
      entityId: id,
      description: tierLog ?? `Editó cliente (parcial)`,
      link: `/clients/${id}`,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    log.error({ err: error }, "Error updating client");
    return NextResponse.json({ error: "Error al actualizar cliente" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  if (!isAdminRole(session.user.role)) {
    return NextResponse.json({ error: "Solo administradores pueden eliminar clientes" }, { status: 403 });
  }

  try {
    const existing = await prisma.contact.findFirst({
      where: { id, ...WHERE_COMPRADOR },
      select: { id: true, firstName: true, lastName: true, company: true },
    });

    if (!existing) {
      return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
    }

    const deletedName = existing.company || `${existing.firstName} ${existing.lastName}`.trim();

    // Delete all child records in correct order within a transaction
    await prisma.$transaction(async (tx) => {
      // 1. Payments (FK to sale + contact, no cascade)
      await tx.payment.deleteMany({ where: { contactId: id } });
      // 2. Remitos (FK to sale, no cascade) — get sale IDs first
      const saleIds = (await tx.sale.findMany({ where: { contactId: id }, select: { id: true } })).map((s) => s.id);
      if (saleIds.length > 0) {
        const saleItemIds = (await tx.saleItem.findMany({ where: { saleId: { in: saleIds } }, select: { id: true } })).map((i) => i.id);
        for (const saleItemId of saleItemIds) {
          await releaseRollForSaleItem(tx, saleItemId);
        }
        await tx.remito.deleteMany({ where: { saleId: { in: saleIds } } });
        await tx.saleItem.deleteMany({ where: { saleId: { in: saleIds } } });
      }
      // 3. Sales (FK to contact, no cascade)
      await tx.sale.deleteMany({ where: { contactId: id } });
      // 4. Quote items then quotes (FK to contact, no cascade)
      const quoteIds = (await tx.quote.findMany({ where: { contactId: id }, select: { id: true } })).map((q) => q.id);
      if (quoteIds.length > 0) {
        await tx.quoteItem.deleteMany({ where: { quoteId: { in: quoteIds } } });
      }
      await tx.quote.deleteMany({ where: { contactId: id } });
      // 5. Visits, calls, tags, activities (have cascade but deleteMany skips it)
      await tx.visit.deleteMany({ where: { contactId: id } });
      await tx.call.deleteMany({ where: { contactId: id } });
      await tx.contactTag.deleteMany({ where: { contactId: id } });
      await tx.activityLog.deleteMany({ where: { contactId: id } });
      await tx.leadActivity.deleteMany({ where: { contactId: id } });
      // 6. Finally delete the contact
      await tx.contact.delete({ where: { id } });
    });

    await logOperatorAction({ userId: session.user.id, action: "DELETE_CLIENT", entityType: "CLIENT", entityId: id, description: `Eliminó cliente "${deletedName}"` });
    return NextResponse.json({ ok: true });
  } catch (error) {
    log.error({ err: error }, "Error deleting client");
    return NextResponse.json(
      { error: "Error al eliminar cliente" },
      { status: 500 }
    );
  }
}
