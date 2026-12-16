import { prisma } from "@/lib/prisma";
import { getUsdRate } from "@/lib/exchange-rate";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
import { buildPriceList, type PriceList, type PriceListCurrency } from "@/lib/price-list";

/** La lista de precios con lo que hay hoy en la base. */
export async function loadPriceList(currency: PriceListCurrency): Promise<PriceList> {
  await ensureUsdPrices();
  const [products, rate] = await Promise.all([
    prisma.product.findMany({
      where: { active: true, webPublished: true },
      select: {
        name: true, category: true, brand: true, sku: true, webLine: true,
        active: true, webPublished: true, width: true, length: true,
        technology: true, subcategory: true,
        vlt: true, uvr: true, ir: true, thicknessValue: true, thicknessUnit: true, warrantyYears: true,
        listPriceUsd: true, promoPriceUsd: true, meterPriceUsd: true,
        webPriceUsd: true, webPriceAuto: true,
      },
    }),
    currency === "ARS" ? getUsdRate() : null,
  ]);
  return buildPriceList(products, currency, rate);
}

export function parseCurrency(value: string | null): PriceListCurrency {
  return value?.toUpperCase() === "ARS" ? "ARS" : "USD";
}
