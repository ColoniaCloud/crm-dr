import { prisma } from "@/lib/prisma";

/**
 * Hasta qué porcentaje puede descontar a mano un OPERATOR desde el POS, sobre lo
 * que queda después del escalafón. Se cambia en Configuración (SUPERADMIN).
 */
const KEY = "operator_manual_discount_max_pct";
export const OPERATOR_DISCOUNT_DEFAULT_PCT = 5;

export async function getOperatorDiscountMaxPct(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const n = row ? Number(row.value) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : OPERATOR_DISCOUNT_DEFAULT_PCT;
}

export async function setOperatorDiscountMaxPct(pct: number): Promise<void> {
  const value = String(pct);
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
}
