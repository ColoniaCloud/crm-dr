import { prisma } from "@/lib/prisma";
import { modoActual } from "@/lib/demo-context";
import { createLogger } from "@/lib/logger";
import { getUsdRate } from "@/lib/exchange-rate";
import { IVA_RATE, round2 } from "@/lib/pricing";

const log = createLogger("lib/usd-price-migration");

/**
 * Pasa a dólares los precios cargados en pesos antes de diciembre 2026. Corre
 * sola la primera vez que se leen productos después del deploy (el deploy del
 * VPS solo hace `db push`, no tiene un paso para scripts) y no vuelve a correr.
 *
 * Lista = pesos ÷ 1,21 ÷ dólar BNA, porque el precio viejo incluía el IVA. El
 * precio web fijado a mano ya era final: solo se divide por el dólar y queda
 * como precio de venta manual. Los pesos originales no se borran: siguen en
 * `legacyPriceArs` / `legacyWebPriceArs`.
 *
 * Es segura de repetir y de correr dos veces a la vez: cada fila se convierte
 * solo si sigue sin convertir. Sin cotización no hace nada y reintenta después.
 */
// Por base: el portal de demostración tiene la suya (src/lib/prisma.ts).
const done = new Set<string>();
const running = new Map<string, Promise<void>>();

export function listUsdFromLegacyArs(ars: number, rate: number): number {
  return round2(ars / (1 + IVA_RATE) / rate);
}

async function convert(): Promise<void> {
  const [products, tiers, discounts] = await Promise.all([
    prisma.product.findMany({
      where: { listPriceUsd: null, legacyPriceArs: { gt: 0 }, promoPriceUsd: null, webPriceUsd: null },
      select: { id: true, legacyPriceArs: true, legacyWebPriceArs: true },
    }),
    prisma.priceTier.findMany({ where: { currency: null }, select: { id: true, price: true } }),
    prisma.productDiscount.findMany({ where: { currency: null, type: "FIXED" }, select: { id: true, value: true } }),
  ]);
  if (products.length + tiers.length + discounts.length === 0) {
    done.add(modoActual());
    return;
  }
  const rate = (await getUsdRate())?.venta;
  if (!rate) return;

  for (const p of products) {
    await prisma.product.updateMany({
      where: { id: p.id, listPriceUsd: null },
      data: {
        listPriceUsd: listUsdFromLegacyArs(Number(p.legacyPriceArs), rate),
        ...(p.legacyWebPriceArs != null
          ? { webPriceAuto: false, webPriceUsd: round2(Number(p.legacyWebPriceArs) / rate) }
          : {}),
      },
    });
  }
  for (const t of tiers) {
    await prisma.priceTier.updateMany({
      where: { id: t.id, currency: null },
      data: { price: listUsdFromLegacyArs(Number(t.price), rate), currency: "USD" },
    });
  }
  for (const d of discounts) {
    await prisma.productDiscount.updateMany({
      where: { id: d.id, currency: null },
      data: { value: listUsdFromLegacyArs(Number(d.value), rate), currency: "USD" },
    });
  }
  log.info({ rate, products: products.length, tiers: tiers.length, discounts: discounts.length }, "Precios pasados a dólares");
  done.add(modoActual());
}

/** Llamar antes de leer precios de productos. Nunca tira. */
export async function ensureUsdPrices(): Promise<void> {
  const base = modoActual();
  if (done.has(base)) return;
  let job = running.get(base);
  if (!job) {
    job = convert()
      .catch((err) => log.error({ err }, "No se pudieron pasar los precios a dólares"))
      .finally(() => running.delete(base));
    running.set(base, job);
  }
  await job;
}
