import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/api-auth";

// Órdenes de compra: solo SUPERADMIN. Todo el módulo son costos de fábrica
// (FOB, gastos de importación, costo landed) y ADMIN no los ve — ver
// src/lib/money-visibility.ts.
import { createLogger } from "@/lib/logger";
import { logOperatorAction } from "@/lib/notifications";
import { ensureWarrantyRolls } from "@/lib/warranty";
import { createProductUnits } from "@/lib/product-units";
import { getUsdRate } from "@/lib/exchange-rate";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
import { positive, round2 } from "@/lib/pricing";
const log = createLogger("api/purchase-orders/[id]/receive");

// POST /api/purchase-orders/[id]/receive
// Marks order as RECEIVED, updates product stock and cost, creates stock movements
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireRole(["SUPERADMIN"]);
  if (!gate.success) return gate.response;
  const { session } = gate;

  try {
    const { id } = await params;
    // El promedio de abajo parte del costo en dólares: que ya esté convertido.
    await ensureUsdPrices();

    const order = await prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        items: { include: { product: true } },
        importCosts: true,
      },
    });

    if (!order) {
      return NextResponse.json({ error: "Orden no encontrada" }, { status: 404 });
    }
    if (order.status === "RECEIVED") {
      return NextResponse.json({ error: "Esta orden ya fue recibida" }, { status: 400 });
    }

    // El costo del producto va en dólares y los gastos de importación están en
    // pesos: sin tipo de cambio en la orden se usa el dólar BNA de hoy.
    const exchangeRate = positive(order.exchangeRate) ?? (await getUsdRate())?.venta;
    if (!exchangeRate) {
      return NextResponse.json({ error: "Cargá el tipo de cambio de la orden antes de recibirla" }, { status: 400 });
    }

    // Calculate total import costs and distribute pro-rata by FOB value
    const totalImportCostsARS = order.importCosts.reduce(
      (sum, c) => sum + Number(c.amountARS),
      0
    );
    const totalFOB = order.items.reduce(
      (sum, item) => sum + Number(item.costFOB) * item.quantity,
      0
    );

    await prisma.$transaction(async (tx) => {
      // Update order status
      await tx.purchaseOrder.update({
        where: { id },
        data: { status: "RECEIVED", receivedDate: new Date(), exchangeRate },
      });

      for (const item of order.items) {
        const stockBefore = item.product.stock;
        const stockAfter = stockBefore + item.quantity;

        // Calculate landed cost per unit (FOB + pro-rata import costs)
        const itemFOBTotal = Number(item.costFOB) * item.quantity;
        const proRataFactor = totalFOB > 0 ? itemFOBTotal / totalFOB : 0;
        const importCostShare = totalImportCostsARS * proRataFactor;
        // El FOB está en la moneda de la orden: una en pesos no se multiplica.
        const fobARS = Number(item.costFOB) * (order.currency === "ARS" ? 1 : exchangeRate);
        const costLandedPerUnit = fobARS + importCostShare / item.quantity;
        const landedUsd = costLandedPerUnit / exchangeRate;

        // Update purchase order item with landed cost
        await tx.purchaseOrderItem.update({
          where: { id: item.id },
          data: { costLanded: costLandedPerUnit },
        });

        // Weighted-average cost: blend what's already in stock with what's
        // arriving now, instead of letting the newest purchase silently
        // overwrite Product.costUsd. If there's no prior stock (or no cost was
        // ever recorded), the new landed cost stands on its own — nothing to
        // average against yet.
        const previousCost = positive(item.product.costUsd);
        const newAverageCost =
          stockBefore > 0 && previousCost !== null
            ? (stockBefore * previousCost + item.quantity * landedUsd) / stockAfter
            : landedUsd;

        // Update product stock and cost
        await tx.product.update({
          where: { id: item.productId },
          data: {
            stock: stockAfter,
            costUsd: round2(newAverageCost),
          },
        });

        // Create stock movement
        await tx.stockMovement.create({
          data: {
            productId: item.productId,
            type: "ENTRADA",
            quantity: item.quantity,
            stockBefore,
            stockAfter,
            referenceId: id,
            referenceType: "PURCHASE_ORDER",
            reason: `Recepción OC #${order.number}`,
            userId: session.user.id,
          },
        });
      }
    });

    // Generate trazability codes for the received units, and link them to
    // warranty rolls for products that have a WarrantyConfig
    await prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        const units = await createProductUnits(tx, item.productId, item.quantity);
        await ensureWarrantyRolls(tx, item.productId, item.quantity, {
          type: "PURCHASE_ORDER",
          referenceId: id,
          unitIds: units.map((u) => u.id),
        });
      }
    });

    const updated = await prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        supplier: true,
        items: { include: { product: true } },
        importCosts: true,
      },
    });

    await logOperatorAction({ userId: session.user.id, action: "RECEIVE_PURCHASE_ORDER", entityType: "PURCHASE_ORDER", entityId: id, description: `Recibió OC #${order.number} (${order.items.length} productos)`, link: `/purchase-orders/${id}` });
    return NextResponse.json(updated);
  } catch (error) {
    log.error({ err: error }, "Error receiving purchase order");
    return NextResponse.json({ error: "Error al recibir la orden" }, { status: 500 });
  }
}
