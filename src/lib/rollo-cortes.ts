import type { Prisma } from "@prisma/client";
import { m2DelProducto } from "@/lib/rollo-m2";
import { newActivationToken } from "@/lib/warranty";

type Tx = Prisma.TransactionClient;

/**
 * Venta por metro (fraccionado), sobre los rollos de garantía.
 *
 * ─── Cómo funciona ─────────────────────────────────────────────────────────
 *
 * 1. **Abrir un rollo.** Un rollo entero en stock pasa a OPEN con los metros
 *    del producto (`lengthM`). Sale del stock de rollos cerrados
 *    (`Product.stock` − 1, con su movimiento): ya no se puede vender entero.
 * 2. **Vender metros.** Cada corte es un `WarrantyRoll` hijo del abierto
 *    (`parentRollId`), con su propio código (`…-R003-F1`), sus m² y su tope de
 *    garantías. Para todo lo demás —panel del cliente, Mi Taller, garantías,
 *    reclamos— un corte es un rollo chico vendido: nada de eso tuvo que cambiar.
 * 3. **Lo que queda** no se guarda: es `lengthM` del abierto menos la suma de
 *    sus cortes. Anular una venta borra sus cortes y los metros vuelven; un
 *    corte devuelto ya entregado queda anulado (VOIDED) y sus metros no vuelven,
 *    porque el pedazo no se puede volver a pegar al rollo.
 * 4. **Cerrar el rollo.** Lo que sobra se da de baja como merma (EXHAUSTED).
 *
 * Solo se fracciona lo que tiene rollos de garantía: el corte ES la garantía.
 */

/** Los metros que le quedan a cada rollo abierto. */
export async function metrosQueQuedan(db: Tx, rollIds: string[]): Promise<Map<string, number>> {
  const resultado = new Map<string, number>();
  if (rollIds.length === 0) return resultado;
  const [rolls, cortados] = await Promise.all([
    db.warrantyRoll.findMany({ where: { id: { in: rollIds } }, select: { id: true, lengthM: true } }),
    db.warrantyRoll.groupBy({
      by: ["parentRollId"],
      where: { parentRollId: { in: rollIds } },
      _sum: { lengthM: true },
    }),
  ]);
  const usado = new Map(cortados.map((c) => [c.parentRollId as string, c._sum.lengthM ?? 0]));
  for (const r of rolls) resultado.set(r.id, Math.max(0, (r.lengthM ?? 0) - (usado.get(r.id) ?? 0)));
  return resultado;
}

type Resultado = { ok: true } | { ok: false; error: string };

/** Abre un rollo entero para venderlo por metro. */
export async function abrirRollo(tx: Tx, rollId: string, productId: string, userId: string): Promise<Resultado> {
  // Candado: dos personas abriendo el mismo rollo a la vez descontarían dos veces.
  await tx.$queryRaw`SELECT id FROM warranty_rolls WHERE id = ${rollId} FOR UPDATE`;
  const roll = await tx.warrantyRoll.findUnique({
    where: { id: rollId },
    select: {
      id: true, fullRollCode: true, status: true, saleItemId: true, parentRollId: true, productId: true,
      product: { select: { name: true, stock: true, length: true, meterPriceUsd: true } },
    },
  });
  if (!roll || roll.productId !== productId) return { ok: false, error: "Rollo no encontrado" };
  if (roll.status !== "IN_STOCK" || roll.saleItemId || roll.parentRollId) {
    return { ok: false, error: "Solo se puede abrir un rollo entero que siga en stock." };
  }
  const largo = Math.floor(Number(roll.product.length ?? 0));
  if (largo < 1) return { ok: false, error: "Al producto le falta el largo del rollo." };
  if (!(Number(roll.product.meterPriceUsd) > 0)) {
    return { ok: false, error: "Cargá el precio por metro del producto antes de abrir un rollo." };
  }
  if (roll.product.stock < 1) {
    return { ok: false, error: "El stock del producto está en cero: corregilo antes de abrir un rollo." };
  }

  await tx.warrantyRoll.update({
    where: { id: roll.id },
    data: { status: "OPEN", lengthM: largo, openedAt: new Date() },
  });
  const stockAfter = roll.product.stock - 1;
  await tx.product.update({ where: { id: productId }, data: { stock: stockAfter } });
  await tx.stockMovement.create({
    data: {
      productId,
      type: "SALIDA",
      quantity: 1,
      stockBefore: roll.product.stock,
      stockAfter,
      referenceId: roll.id,
      referenceType: "ROLL_OPENED",
      reason: `Rollo ${roll.fullRollCode} abierto para vender por metro (${largo} m)`,
      userId,
    },
  });
  return { ok: true };
}

/** Cierra un rollo abierto: lo que le queda se da de baja como merma. */
export async function cerrarRollo(tx: Tx, rollId: string, productId: string): Promise<Resultado & { merma?: number }> {
  await tx.$queryRaw`SELECT id FROM warranty_rolls WHERE id = ${rollId} FOR UPDATE`;
  const roll = await tx.warrantyRoll.findUnique({ where: { id: rollId }, select: { status: true, productId: true } });
  if (!roll || roll.productId !== productId) return { ok: false, error: "Rollo no encontrado" };
  if (roll.status !== "OPEN") return { ok: false, error: "Ese rollo no está abierto." };
  const pendientes = await tx.saleItem.count({ where: { sourceRollId: rollId, sale: { status: "PENDING" } } });
  if (pendientes > 0) {
    return { ok: false, error: "Hay ventas pendientes que cortan de este rollo: confirmalas o cambialas primero." };
  }
  const merma = (await metrosQueQuedan(tx, [rollId])).get(rollId) ?? 0;
  await tx.warrantyRoll.update({ where: { id: rollId }, data: { status: "EXHAUSTED" } });
  return { ok: true, merma };
}

/** Lo que necesita `cortarParaLinea` de una línea de venta. */
export interface LineaPorMetro {
  id: string;
  productId: string;
  quantity: number;
  meters: number;
  sourceRollId: string;
  warrantiesPerCut: number | null;
}

/**
 * Corta `quantity` cortes de `meters` metros del rollo abierto y se los asigna a
 * la línea, cada uno con su primera garantía pendiente.
 *
 * Tira un error que empieza con «Stock insuficiente» si el rollo no está
 * abierto o no le alcanzan los metros: así confirmSale lo trata igual que la
 * falta de stock (la venta no se confirma y se puede guardar pendiente).
 */
export async function cortarParaLinea(tx: Tx, linea: LineaPorMetro): Promise<string[]> {
  await tx.$queryRaw`SELECT id FROM warranty_rolls WHERE id = ${linea.sourceRollId} FOR UPDATE`;
  const madre = await tx.warrantyRoll.findUnique({
    where: { id: linea.sourceRollId },
    select: {
      id: true, lotId: true, productId: true, fullRollCode: true, status: true, currentLocationId: true,
      product: { select: { width: true } },
    },
  });
  if (!madre || madre.productId !== linea.productId) {
    throw new Error("Stock insuficiente: el rollo elegido para cortar no corresponde a ese producto.");
  }
  if (madre.status !== "OPEN") {
    throw new Error(`Stock insuficiente: el rollo ${madre.fullRollCode} ya no está abierto para cortar.`);
  }
  const pedidos = linea.meters * linea.quantity;
  const quedan = (await metrosQueQuedan(tx, [madre.id])).get(madre.id) ?? 0;
  if (pedidos > quedan) {
    throw new Error(`Stock insuficiente: al rollo ${madre.fullRollCode} le quedan ${quedan} m y se piden ${pedidos} m.`);
  }

  // Los números de corte siguen desde el más alto que existió: un corte borrado
  // (venta anulada) no deja que otro reuse su código.
  const existentes = await tx.warrantyRoll.findMany({
    where: { fullRollCode: { startsWith: `${madre.fullRollCode}-F` } },
    select: { fullRollCode: true },
  });
  let numero = existentes.reduce((max, r) => {
    const n = Number(r.fullRollCode.slice(madre.fullRollCode.length + 2));
    return Number.isInteger(n) && n > max ? n : max;
  }, 0);

  const codigos: string[] = [];
  for (let i = 0; i < linea.quantity; i++) {
    numero += 1;
    const fullRollCode = `${madre.fullRollCode}-F${numero}`;
    await tx.warrantyRoll.create({
      data: {
        lotId: madre.lotId,
        productId: madre.productId,
        parentRollId: madre.id,
        saleItemId: linea.id,
        fullRollCode,
        status: "SOLD",
        currentLocationId: madre.currentLocationId,
        lengthM: linea.meters,
        totalM2: m2DelProducto(madre.product.width, linea.meters),
        maxInstallations: linea.warrantiesPerCut ?? 1,
        installations: {
          create: {
            installationNumber: 1,
            installationCode: `${fullRollCode}-I1`,
            activationToken: newActivationToken(),
            status: "PENDING",
          },
        },
      },
    });
    codigos.push(fullRollCode);
  }
  return codigos;
}

/** «Kore 15 · 3 m», o el nombre solo si la línea no es por metro. */
export function nombreConMetros(nombre: string, meters: number | null | undefined): string {
  return meters ? `${nombre} · ${meters} m` : nombre;
}
