import type { Prisma } from "@prisma/client";
import { linkRollToSaleItem, releaseRollForSaleItem } from "@/lib/warranty";
import { getSaleBalance, lockSale } from "@/lib/payments";
import { toCents } from "@/lib/account-calc";
import { cortarParaLinea } from "@/lib/rollo-cortes";
import { getReturnedQuantities } from "@/lib/returns";
import { costArs } from "@/lib/pricing";

type Tx = Prisma.TransactionClient;

/**
 * Confirms a PENDING sale: validates stock, decrements it, records SALIDA
 * movements, and assigns warranty rolls (FIFO, or the buyer's own Punto de
 * Reventa stock first — see linkRollToSaleItem). This is now the ONLY place
 * stock actually moves for a sale — creating one (desktop, mobile POS, or
 * converted from a quote) no longer touches stock by itself; it sits as
 * PENDING until this runs.
 *
 * Throws (transaction rolls back, sale stays PENDING) if stock is short for
 * any item — that IS the backorder mechanism: no separate queue, the sale
 * just waits as PENDING until there's enough to confirm it. Also throws if
 * the sale isn't PENDING to begin with (can't re-confirm).
 *
 * **Devuelve los productos que quedaron sin rollo de garantía** aunque
 * deberían haber llevado uno. No falla por eso —la mercadería sale igual y el
 * stock lo permite—, pero quien llama tiene que avisarle al operador: si no, la
 * venta se cierra bien y el Cliente después abre su panel, ve la compra y no ve
 * ningún rollo. Fue exactamente lo que pasó y nadie se enteró hasta que el
 * Cliente preguntó.
 */
export interface ConfirmSaleResult {
  /** Nombres de producto que debían llevar rollo y no consiguieron ninguno. */
  sinRollo: string[];
}

export async function confirmSale(
  tx: Tx,
  saleId: string,
  productIds: string[],
  userId: string,
  reasonSuffix = ""
): Promise<ConfirmSaleResult> {
  const stock = await lockSaleAndProducts(tx, saleId, productIds);
  const sale = await tx.sale.findUnique({
    where: { id: saleId },
    include: { items: true },
  });
  if (!sale) throw new Error("Venta no encontrada");
  if (sale.status !== "PENDING") {
    throw new Error("Solo se puede confirmar una venta pendiente");
  }

  for (const item of sale.items) {
    const product = await tx.product.findUnique({ where: { id: item.productId } });
    // El costo está en dólares y la foto va en pesos, al mismo dólar que la venta.
    const unitCost = costArs(product?.costUsd, sale.exchangeRate);
    // Venta por metro: no mueve el stock de rollos cerrados (eso pasó al abrir
    // el rollo). Se controla y se corta abajo, con los metros que le quedan.
    if (product && item.meters) {
      const largo = Number(product.length ?? 0);
      await tx.saleItemCost.upsert({
        where: { saleItemId: item.id },
        create: { saleItemId: item.id, unitCost: costoDelCorte(unitCost, item.meters, largo) },
        update: { unitCost: costoDelCorte(unitCost, item.meters, largo) },
      });
      continue;
    }
    // El stock sale de la lectura bloqueada, y se va descontando acá: un mismo
    // producto puede venir en dos líneas.
    const stockBefore = stock.get(item.productId);
    if (!product || stockBefore === undefined || stockBefore < item.quantity) {
      throw new Error(`Stock insuficiente para ${product?.name ?? item.productId}`);
    }
    const stockAfter = stockBefore - item.quantity;
    stock.set(item.productId, stockAfter);
    await tx.product.update({ where: { id: item.productId }, data: { stock: stockAfter } });
    // Foto del costo al momento en que sale la mercadería: Product.costUsd es un
    // promedio que se mueve con cada OC recibida, y el balance de Control de
    // gastos necesita el costo de ESTA venta, no el de hoy. Va en su propia
    // tabla (SaleItemCost) para que no salga en los `items: true` de nadie.
    // Upsert: una venta que se anuló y se vuelve a confirmar saca la foto de nuevo.
    await tx.saleItemCost.upsert({
      where: { saleItemId: item.id },
      create: { saleItemId: item.id, unitCost },
      update: { unitCost },
    });
    await tx.stockMovement.create({
      data: {
        productId: item.productId,
        type: "SALIDA",
        quantity: item.quantity,
        stockBefore,
        stockAfter,
        referenceId: sale.id,
        referenceType: "SALE",
        reason: `Venta #${sale.number}${reasonSuffix}`,
        userId,
      },
    });
  }

  const sinRollo: string[] = [];
  for (const item of sale.items) {
    if (item.meters && item.sourceRollId) {
      await cortarParaLinea(tx, {
        id: item.id,
        productId: item.productId,
        quantity: item.quantity,
        meters: item.meters,
        sourceRollId: item.sourceRollId,
        warrantiesPerCut: item.warrantiesPerCut,
      });
      continue;
    }
    const r = await linkRollToSaleItem(
      tx,
      item.id,
      item.productId,
      item.quantity,
      item.productUnitId,
      sale.contactId
    );
    if (!r.assigned && r.reason === "sin-rollos-libres") {
      const producto = await tx.product.findUnique({
        where: { id: item.productId },
        select: { name: true },
      });
      const nombre = producto?.name ?? item.productId;
      sinRollo.push(item.quantity > 1 ? `${nombre} (faltan ${r.faltan} de ${item.quantity})` : nombre);
    }
  }

  await tx.sale.update({ where: { id: saleId }, data: { status: "CONFIRMED" } });
  return { sinRollo };
}

/**
 * Bloquea las filas de los productos y devuelve su stock actual.
 *
 * Una por una y ordenadas por id: con un `IN` sobre una tabla chica el motor
 * puede recorrerla entera y bloquear todo el catálogo, y sin un orden común dos
 * ventas con los mismos productos al revés se traban entre sí.
 */
export async function lockProducts(tx: Tx, productIds: string[]): Promise<Map<string, number>> {
  const stock = new Map<string, number>();
  for (const id of [...new Set(productIds)].sort()) {
    const [fila] = await tx.$queryRaw<{ stock: number }[]>`SELECT stock FROM products WHERE id = ${id} FOR UPDATE`;
    if (fila) stock.set(id, Number(fila.stock));
  }
  return stock;
}

/**
 * Lo primero que tiene que hacer una transacción que mueve el stock de una venta
 * existente: bloquear la venta y después sus productos, **antes de cualquier
 * lectura común**. La base usa `innodb_snapshot_isolation`: si se lee primero y
 * otro cambia la fila en el medio, el bloqueo falla con «Record has changed
 * since last read».
 *
 * Por eso `productIds` se lee antes de abrir la transacción: a una venta no se
 * le agregan líneas después de creada. No se buscan acá con un `FOR UPDATE`
 * sobre `sale_items` porque ese bloqueo abarca también el hueco del índice donde
 * se insertan las líneas de las ventas nuevas, y se trabaría con un alta que ya
 * tiene el producto bloqueado.
 */
export async function lockSaleAndProducts(tx: Tx, saleId: string, productIds: string[]): Promise<Map<string, number>> {
  await lockSale(tx, saleId);
  return lockProducts(tx, productIds);
}

/** El costo de un corte: la parte proporcional del costo del rollo. */
function costoDelCorte(cost: unknown, meters: number, largo: number): number | null {
  if (cost == null || !(largo > 0)) return null;
  return Math.round(((Number(cost) * meters) / largo) * 100) / 100;
}

/**
 * Undoes confirmSale's stock/roll effects — used by CANCELLED and DELETE.
 * No-op if the sale never made it past PENDING: nothing was ever
 * decremented, so restoring it anyway would inflate stock that was never
 * actually removed.
 *
 * Blocks (returns ok:false) when the sale has money collected on it (payments
 * minus cash refunds): see the comment inside.
 *
 * If the sale has an ACTIVE PaymentPlan: blocks (returns ok:false) when any
 * cuota already has a payment applied — that money needs to be sorted out
 * by hand first (nota de crédito, devolución), not silently orphaned. If the
 * plan is ACTIVE but nothing was ever paid on it, it gets cancelled along
 * with the sale — there's nothing to reconcile.
 */
export async function restoreSaleStock(
  tx: Tx,
  saleId: string,
  vista: { status: string; productIds: string[] },
  userId: string,
  reason: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const stock = await lockSaleAndProducts(tx, saleId, vista.productIds);
  const sale = await tx.sale.findUnique({
    where: { id: saleId },
    include: { items: true },
  });
  if (!sale) return { ok: true };
  // Dos anulaciones a la vez: la segunda espera el bloqueo y encuentra la venta
  // ya anulada. Sin este control devolvería el stock dos veces.
  if (sale.status !== vista.status) {
    return { ok: false, error: "La venta cambió mientras se procesaba. Volvé a intentarlo." };
  }

  // Con plata cobrada no se anula ni se borra. La cuenta corriente ignora los
  // pagos de una venta anulada, así que la plata desaparecía: el cliente pagó,
  // y su extracto no mostraba ni deuda, ni saldo a favor, ni devolución. Y
  // borrar la venta borraba los pagos sin dejar rastro. Primero hay que
  // resolver esa plata a mano: devolverla (una devolución en efectivo) o, si el
  // pago fue un error de carga, eliminarlo.
  const balance = await getSaleBalance(saleId, tx);
  if (balance && toCents(balance.netPaid) > 0) {
    return {
      ok: false,
      error: `Esta venta tiene $${balance.netPaid.toLocaleString("es-AR")} cobrados. Antes de anularla o eliminarla, devolvé esa plata (devolución en efectivo) o eliminá los pagos si fueron un error de carga.`,
    };
  }

  const plan = await tx.paymentPlan.findUnique({
    where: { saleId },
    include: { installments: { include: { allocations: true } } },
  });
  if (plan?.status === "ACTIVE") {
    const hasPayments = plan.installments.some((i) => i.allocations.length > 0);
    if (hasPayments) {
      return {
        ok: false,
        error: "Esta venta tiene un plan de cuotas con pagos ya aplicados — cancelá o resolvé el plan antes de cancelar la venta",
      };
    }
    await tx.paymentPlan.update({ where: { id: plan.id }, data: { status: "CANCELLED" } });
  }

  // PENDING nunca descontó stock, y CANCELLED ya lo devolvió al anularse: eliminar
  // después una venta anulada lo sumaba por segunda vez.
  if (sale.status === "PENDING" || sale.status === "CANCELLED") return { ok: true };

  // Lo que el cliente ya devolvió volvió al stock con su devolución: acá vuelve
  // solo el resto. Se lee con la venta ya bloqueada, así que una devolución
  // simultánea o ya está contada o encuentra la venta anulada.
  const devueltas = await getReturnedQuantities(tx, saleId);

  for (const item of sale.items) {
    const cantidad = item.quantity - (devueltas.get(item.id) ?? 0);
    if (cantidad <= 0) continue;
    const product = await tx.product.findUnique({ where: { id: item.productId } });
    // Por metro: los cortes se borran abajo y los metros vuelven al rollo abierto.
    const stockBefore = stock.get(item.productId);
    if (!product || stockBefore === undefined || item.meters) continue;
    const stockAfter = stockBefore + cantidad;
    stock.set(item.productId, stockAfter);
    await tx.product.update({ where: { id: item.productId }, data: { stock: stockAfter } });
    await tx.stockMovement.create({
      data: {
        productId: item.productId,
        type: "DEVOLUCION",
        quantity: cantidad,
        stockBefore,
        stockAfter,
        referenceId: saleId,
        referenceType: "SALE",
        reason,
        userId,
      },
    });
  }

  for (const item of sale.items) {
    await releaseRollForSaleItem(tx, item.id);
  }

  // La cuenta corriente deja de contar una venta anulada, pero la nota de crédito
  // de sus devoluciones seguía restando: el cliente quedaba con saldo a favor por
  // una deuda que ya no existe. Se compensa con otro movimiento, sin borrar nada.
  // Las devoluciones en efectivo no hacen falta: su nota de crédito ya se
  // compensa con el REFUND que se cargó junto con ella.
  const acreditadas = await tx.saleReturn.findMany({
    where: { saleId, refund: "CREDIT_NOTE" },
    select: { number: true, total: true, currency: true },
    orderBy: { number: "asc" },
  });
  for (const d of acreditadas) {
    await tx.accountAdjustment.create({
      data: {
        contactId: sale.contactId,
        type: "DEBIT_NOTE",
        amount: d.total,
        currency: d.currency,
        description: `Se anula la nota de crédito de la devolución #${d.number}: la venta #${sale.number} se anuló`,
        createdById: userId,
      },
    });
  }

  return { ok: true };
}
