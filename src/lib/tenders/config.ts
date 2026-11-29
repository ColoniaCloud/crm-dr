import { prisma } from "@/lib/prisma";
import { DEFAULT_JURISDICTIONS, cleanJurisdictions } from "@/lib/tenders/jurisdictions";
import { cleanExtraTerms } from "@/lib/tenders/keywords";
import { firstRunFrom } from "@/lib/tenders/dates";

export const CONFIG_ID = "default";
export const MIN_INTERVAL_DAYS = 1;
export const MAX_INTERVAL_DAYS = 30;
export const DEFAULT_INTERVAL_DAYS = 4;

export type TenderConfig = {
  id: string;
  enabled: boolean;
  intervalDays: number;
  jurisdictions: string[];
  extraTerms: string[];
  notifyByEmail: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  updatedAt: Date;
};

/** La configuración, creándola con los valores por defecto la primera vez. */
export async function getTenderConfig(): Promise<TenderConfig> {
  let row =
    (await prisma.tenderWatchConfig.findUnique({ where: { id: CONFIG_ID } })) ??
    (await prisma.tenderWatchConfig.create({
      data: {
        id: CONFIG_ID,
        intervalDays: DEFAULT_INTERVAL_DAYS,
        jurisdictions: DEFAULT_JURISDICTIONS,
        nextRunAt: firstRunFrom(new Date()),
      },
    }));
  // Activa sin fecha (por ejemplo, la creó una versión anterior): se programa ya,
  // para que la pantalla diga cuándo toca en vez de "sin fecha".
  if (row.enabled && !row.nextRunAt) {
    row = await prisma.tenderWatchConfig.update({ where: { id: CONFIG_ID }, data: { nextRunAt: firstRunFrom(new Date()) } });
  }
  return {
    id: row.id,
    enabled: row.enabled,
    intervalDays: row.intervalDays,
    jurisdictions: cleanJurisdictions(row.jurisdictions),
    extraTerms: cleanExtraTerms(row.extraTerms),
    notifyByEmail: row.notifyByEmail,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    updatedAt: row.updatedAt,
  };
}
