import type { Prisma } from "@prisma/client";
import { confirmSale, lockProducts } from "@/lib/sales";
import { checkCreditTx, lockContact, type CreditCheckResult } from "@/lib/credit";
import { sendNotification, escapeHtml, logOperatorAction, notifyAdmins } from "@/lib/notifications";
import { notifyNewPurchase } from "@/lib/client-portal";
import { avisarFacturaPendiente } from "@/lib/factura-notify";

type Tx = Prisma.TransactionClient;

/**
 * El alta de una venta, compartida por las tres puertas: el CRM
 * (/api/sales), el POS (/api/mobile/v1/sales) y la conversión de un presupuesto
 * (/api/quotes/[id]).
 *
 * Recibe los montos **ya calculados**: acá no se consultan precios ni se
 * calculan descuentos, que cambian según la puerta.
 */

/** confirmSale no pudo descontar: la venta no se crea, y la pantalla ofrece guardarla pendiente. */
export class StockInsuficiente extends Error {}

/** La consignación no entra en el crédito del cliente. La venta no se crea. */
export class CreditoRechazado extends Error {
  constructor(readonly credito: CreditCheckResult) {
    super(credito.error);
  }
}

export interface NuevaVenta {
  /** Las columnas de la venta, tal como las arma cada puerta. */
  datos: Prisma.SaleUncheckedCreateInput;
  items: Prisma.SaleItemUncheckedCreateWithoutSaleInput[];
  /** `save` la deja pendiente; `confirm` descuenta stock; `deliver` además la entrega. */
  action: "save" | "confirm" | "deliver";
  /** Se agrega al motivo del movimiento de stock. */
  sufijoMovimiento?: string;
  /** Cada puerta le habla distinto a quien vende cuando el rollo ya no está abierto. */
  mensajeRolloCerrado?: string;
  /** Monto a controlar contra el escalafón de crédito. Sin él no se controla. */
  credito?: number;
  /** RUT/CUIT tomado en el momento, para dejarlo en la ficha del cliente. */
  cuit?: string;
}

export async function createSaleTx(tx: Tx, venta: NuevaVenta) {
  const { datos, items, action } = venta;
  const productIds = items.map((i) => i.productId);

  // Los bloqueos van antes que todo: insertar la venta y sus líneas ya toma un
  // bloqueo compartido sobre el cliente y los productos, y dos altas que
  // después quisieran el exclusivo se trabarían entre sí. Además, con
  // `innodb_snapshot_isolation` no se puede leer antes de bloquear. También en
  // `save`: un lead se actualiza, y el orden tiene que ser el mismo para todos.
  await lockContact(tx, datos.contactId);
  await lockProducts(tx, productIds);

  if (venta.credito !== undefined) {
    const credito = await checkCreditTx(tx, datos.contactId, venta.credito);
    if (!credito.ok) throw new CreditoRechazado(credito);
  }

  // Validate any traced units (rollos) being sold: must exist, belong to
  // the right product, and not already be tied to another sale.
  for (const item of items) {
    if (!item.productUnitId) continue;
    const unit = await tx.productUnit.findUnique({
      where: { id: item.productUnitId },
      select: { productId: true, saleItem: { select: { id: true } } },
    });
    if (!unit || unit.productId !== item.productId) {
      throw new Error("La unidad seleccionada no corresponde a ese producto");
    }
    if (unit.saleItem) {
      throw new Error("Esa unidad ya está vendida en otra venta");
    }
  }
  // El rollo del que se corta tiene que ser de ese producto y estar abierto. Los
  // metros que le quedan los controla cortarParaLinea al confirmar, con el rollo
  // bloqueado.
  for (const item of items) {
    if (!item.sourceRollId) continue;
    const rollo = await tx.warrantyRoll.findUnique({
      where: { id: item.sourceRollId },
      select: { productId: true, status: true },
    });
    if (!rollo || rollo.productId !== item.productId || rollo.status !== "OPEN") {
      throw new Error(venta.mensajeRolloCerrado ?? "El rollo elegido para cortar no está abierto o no es de ese producto");
    }
  }

  if (venta.cuit) {
    await tx.contact.update({ where: { id: datos.contactId }, data: { cuit: venta.cuit } });
  }

  const { contact, ...sale } = await tx.sale.create({
    data: { ...datos, items: { create: items } },
    include: { items: true, contact: true },
  });

  // Auto-create remito
  await tx.remito.create({ data: { saleId: sale.id } });

  // Stock only moves and warranty rolls only get assigned when the sale is
  // CONFIRMED (confirmSale() in src/lib/sales.ts). With `save` it stays
  // PENDING and reserves nothing; with `confirm`/`deliver` it's confirmed
  // here, and if stock is short the whole transaction rolls back — the
  // sale isn't created at all.
  let sinRollo: string[] = [];
  if (action !== "save") {
    try {
      ({ sinRollo } = await confirmSale(tx, sale.id, productIds, datos.userId, venta.sufijoMovimiento));
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.startsWith("Stock insuficiente")) throw new StockInsuficiente(message);
      throw err;
    }
    if (action === "deliver") {
      await tx.sale.update({ where: { id: sale.id }, data: { status: "DELIVERED" } });
    }
  }

  // Auto-convert lead to client
  if (contact.type === "LEAD") {
    await tx.contact.update({ where: { id: datos.contactId }, data: { type: "CLIENT" } });
  }

  /** `contactType` es el que tenía antes de la venta. */
  return { sale, contactType: contact.type, sinRollo };
}

export interface VentaCreada {
  sale: { id: string; number: number; contactId: string; total: Prisma.Decimal };
  userId: string;
  role: string;
  contactName: string;
  assignedTo?: { id: string; name: string; email: string } | null;
  /** La venta quedó confirmada y pide factura. */
  facturar: boolean;
  convertido: boolean;
  sinRollo: string[];
  /** El CRM y el POS dicen cosas distintas: las escribe cada ruta. */
  textos: {
    sinRollo: string;
    registro: string;
    link: string;
    sufijoConversion: string;
    operador: string;
  };
}

/** Avisos y registro de actividad de una venta nueva. Se llama **después del commit**. */
export async function afterSaleCreated(v: VentaCreada): Promise<void> {
  const { sale, userId, contactName, assignedTo, textos } = v;

  // Lo mismo que hace la confirmación desde la ficha (sales/[id]/route.ts):
  // el aviso a quien factura y el de venta sin rollo.
  if (v.facturar) {
    await avisarFacturaPendiente(sale.id);
  }
  if (v.sinRollo.length > 0) {
    await notifyAdmins({
      type: "SALE_WITHOUT_ROLL",
      title: "Una venta quedó sin rollo de garantía",
      message: textos.sinRollo,
      link: `/sales/${sale.id}`,
      email: true,
    });
  }

  // Portal notification for the client (no-op for LEAD contacts, but the
  // conversion already ran inside the sale's transaction, so this still fires
  // correctly on a lead's first purchase).
  await notifyNewPurchase(sale.contactId, sale.number, Number(sale.total));

  // Notify the contact's assigned user about the sale
  if (assignedTo) {
    await sendNotification({
      userId: assignedTo.id,
      userEmail: assignedTo.email,
      userName: assignedTo.name,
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
    entityId: sale.id,
    description: textos.registro,
    link: textos.link,
  });

  if (v.convertido) {
    await logOperatorAction({
      userId,
      action: "LEAD_CONVERTED",
      entityType: "CLIENT",
      entityId: sale.contactId,
      description: `Convirtió "${contactName}" de lead a cliente${textos.sufijoConversion}`,
      link: "/clients",
    });
  }

  if (v.role === "OPERATOR") {
    await notifyAdmins({
      type: "SALE_CREATED",
      title: "Nueva venta registrada",
      message: textos.operador,
      link: "/sales",
    });
  }
}
