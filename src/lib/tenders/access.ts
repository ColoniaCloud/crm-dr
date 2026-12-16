import type { AppRole } from "@/lib/api-auth";

/**
 * Quién ve la vigía de licitaciones: solo SUPERADMIN. Está en un solo lugar
 * para que el sidebar, la pantalla y la API no se separen.
 */
export const TENDER_ROLES: AppRole[] = ["SUPERADMIN"];

export function canSeeTenders(role: string | null | undefined): boolean {
  return TENDER_ROLES.includes(role as AppRole);
}
