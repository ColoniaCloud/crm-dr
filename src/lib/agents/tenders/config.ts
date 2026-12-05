import { z } from "zod";

/**
 * Configuración propia de Tomás (el agente de licitaciones). La de la vigía en
 * sí (provincias, cada cuántos días, pausa) vive en `TenderWatchConfig` y se
 * cambia desde /licitaciones o con una tarjeta de Tomás.
 */

export const tenderScoutConfigSchema = z.object({
  /** En su ronda avisa de las abiertas que cierran dentro de estos días. */
  closingSoonDays: z.number().int().min(1).max(30),
  /** Incluir las que la IA marcó como "puede incluir láminas", no solo las seguras. */
  includeMaybe: z.boolean(),
});

export type TenderScoutConfig = z.infer<typeof tenderScoutConfigSchema>;

export function defaultTenderScoutConfig(): TenderScoutConfig {
  return { closingSoonDays: 7, includeMaybe: true };
}

export function readTenderScoutConfig(raw: unknown): TenderScoutConfig {
  const parsed = tenderScoutConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const base = defaultTenderScoutConfig();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  return {
    closingSoonDays: tenderScoutConfigSchema.shape.closingSoonDays.safeParse(r.closingSoonDays).success ? (r.closingSoonDays as number) : base.closingSoonDays,
    includeMaybe: typeof r.includeMaybe === "boolean" ? r.includeMaybe : base.includeMaybe,
  };
}
