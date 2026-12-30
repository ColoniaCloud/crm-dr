import { prisma, prismaReal } from "@/lib/prisma";
import { modoActual } from "@/lib/demo-context";
import { createLogger } from "@/lib/logger";
import { getUsdRate } from "@/lib/exchange-rate";
import { round2 } from "@/lib/pricing";

const log = createLogger("lib/usd-price-migration");

/**
 * Pasa a dólares los precios cargados en pesos antes de diciembre 2026. Corre
 * sola la primera vez que se leen productos después del deploy (el deploy del
 * VPS solo hace `db push`, no tiene un paso para scripts) y no vuelve a correr.
 *
 * Lista = pesos ÷ dólar BNA, el precio final con IVA. El precio web viejo no se
 * convierte: la web arranca mostrando el de lista. Los pesos originales no se borran: siguen en
 * `legacyPriceArs` / `legacyWebPriceArs`.
 *
 * Es segura de repetir y de correr dos veces a la vez: cada fila se convierte
 * solo si sigue sin convertir. Sin cotización no hace nada y reintenta después.
 */
// Por base: el portal de demostración tiene la suya (src/lib/prisma.ts).
const done = new Set<string>();
const running = new Map<string, Promise<void>>();

export function listUsdFromLegacyArs(ars: number, rate: number): number {
  return round2(ars / rate);
}

/**
 * La primera versión que salió a producción (2026-12-09) dividía además por
 * 1,21. Devuelve el precio corregido, o null si el que hay no salió de esa
 * cuenta (alguien lo cambió a mano, o ya está bien) y no hay que tocarlo.
 */
export function fixedListUsd(listUsd: number, legacyArs: number, rates: number[]): number | null {
  const rate = rates.find((r) => Math.abs(listUsd - round2(legacyArs / 1.21 / r)) < 0.005);
  return rate ? listUsdFromLegacyArs(legacyArs, rate) : null;
}

const FIX_KEY = "migration.usd-prices-without-vat-discount";

/** Corrige, una sola vez por base, lo que convirtió esa primera versión. */
async function fixFirstConversion(): Promise<void> {
  if (await prisma.setting.findUnique({ where: { key: FIX_KEY } })) return;
  const rates = await prismaReal.usdRate.findMany({ orderBy: { createdAt: "asc" }, select: { sell: true, createdAt: true } });
  const sells = rates.map((r) => Number(r.sell));
  const products = await prisma.product.findMany({
    where: { listPriceUsd: { gt: 0 }, legacyPriceArs: { gt: 0 } },
    select: { id: true, listPriceUsd: true, legacyPriceArs: true },
  });
  // Los packs y descuentos no guardan los pesos originales: los convertidos se
  // reconocen porque existen desde antes de la primera cotización guardada.
  const before = { currency: "USD", createdAt: { lt: rates[0]?.createdAt ?? new Date(0) } };
  await prisma.$transaction(async (tx) => {
    // Primero la marca: si dos corren a la vez, la segunda choca acá y no repite.
    await tx.setting.create({ data: { key: FIX_KEY, value: new Date().toISOString() } });
    for (const p of products) {
      const listPriceUsd = fixedListUsd(Number(p.listPriceUsd), Number(p.legacyPriceArs), sells);
      if (listPriceUsd) await tx.product.updateMany({ where: { id: p.id, listPriceUsd: p.listPriceUsd }, data: { listPriceUsd } });
    }
    for (const t of await tx.priceTier.findMany({ where: before })) {
      await tx.priceTier.update({ where: { id: t.id }, data: { price: round2(Number(t.price) * 1.21) } });
    }
    for (const d of await tx.productDiscount.findMany({ where: { ...before, type: "FIXED" } })) {
      await tx.productDiscount.update({ where: { id: d.id }, data: { value: round2(Number(d.value) * 1.21) } });
    }
  });
}

const WEB_RESET_KEY = "migration.web-price-follows-list";

/**
 * Los precios web a mano se cargaron cuando a la lista se le sumaba el IVA.
 * Una sola vez por base, vuelven todos al de lista (decisión del negocio,
 * 2026-12-11). Los valores que había quedan guardados en la marca.
 */
async function resetManualWebPrices(): Promise<void> {
  if (await prisma.setting.findUnique({ where: { key: WEB_RESET_KEY } })) return;
  await prisma.$transaction(async (tx) => {
    const manual = await tx.product.findMany({
      where: { OR: [{ webPriceAuto: false }, { webPriceUsd: { not: null } }] },
      select: { id: true, sku: true, webPriceAuto: true, webPriceUsd: true },
    });
    // Primero la marca: si dos corren a la vez, la segunda choca acá y no repite.
    await tx.setting.create({
      data: { key: WEB_RESET_KEY, value: JSON.stringify({ at: new Date().toISOString(), before: manual }) },
    });
    await tx.product.updateMany({
      where: { id: { in: manual.map((p) => p.id) } },
      data: { webPriceAuto: true, webPriceUsd: null },
    });
  });
}

const COST_KEY = "migration.usd-costs";

/**
 * Pasa a dólares, una sola vez por base, los costos landed cargados en pesos
 * (30/12/2026). Va con marca y no fila por fila: así, borrar después el costo de
 * un producto no se lo vuelve a poner. Devuelve false si falta la cotización.
 */
async function convertCosts(): Promise<boolean> {
  if (await prisma.setting.findUnique({ where: { key: COST_KEY } })) return true;
  const products = await prisma.product.findMany({
    where: { costUsd: null, legacyCostArs: { gt: 0 } },
    select: { id: true, legacyCostArs: true },
  });
  const rate = products.length > 0 ? (await getUsdRate())?.venta : null;
  if (products.length > 0 && !rate) return false;
  await prisma.$transaction(async (tx) => {
    // Primero la marca: si dos corren a la vez, la segunda choca acá y no repite.
    await tx.setting.create({
      data: { key: COST_KEY, value: JSON.stringify({ at: new Date().toISOString(), rate, products: products.length }) },
    });
    for (const p of products) {
      await tx.product.updateMany({
        where: { id: p.id, costUsd: null },
        data: { costUsd: listUsdFromLegacyArs(Number(p.legacyCostArs), rate!) },
      });
    }
  });
  log.info({ rate, products: products.length }, "Costos pasados a dólares");
  return true;
}

async function convert(): Promise<void> {
  // Antes de convertir: así solo alcanza a lo que convirtió la versión anterior.
  await fixFirstConversion();
  await resetManualWebPrices();
  if (!(await convertCosts())) return;
  const [products, tiers, discounts] = await Promise.all([
    prisma.product.findMany({
      where: { listPriceUsd: null, legacyPriceArs: { gt: 0 }, promoPriceUsd: null, webPriceUsd: null },
      select: { id: true, legacyPriceArs: true },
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
