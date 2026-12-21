import type { Prisma } from "@prisma/client";

/**
 * Parámetros de paginación y orden de las listas de contactos (Leads, Clientes,
 * Instaladores), leídos igual en las tres.
 *
 * Un `page` o `limit` que no es un número (`?page=abc`) daba `NaN`, y Prisma
 * respondía 500; ahora vuelve al valor por defecto.
 */

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

const positiveInt = (raw: string | null, fallback: number): number => {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
};

export type PageParams = {
  page: number;
  /** `undefined` con `limit=all`: sin paginar. */
  limit: number | undefined;
  /** Cuántas filas salta la consulta (0 sin paginar). */
  skip: number;
};

export function parsePageParams(searchParams: URLSearchParams): PageParams {
  const page = positiveInt(searchParams.get("page"), 1);
  const limitParam = searchParams.get("limit");
  if (limitParam === "all") return { page, limit: undefined, skip: 0 };
  const limit = Math.min(MAX_LIMIT, positiveInt(limitParam, DEFAULT_LIMIT));
  return { page, limit, skip: (page - 1) * limit };
}

/**
 * Orden por fecha de alta, con el `id` como desempate. Sin él, las fichas que
 * comparten fecha (todas las de una importación) salen en cualquier orden y,
 * al paginar, una fila puede repetirse o faltar entre una página y la siguiente.
 */
export function createdAtOrder(sortDate: string | null): Prisma.ContactOrderByWithRelationInput[] {
  const dir: "asc" | "desc" = sortDate === "asc" ? "asc" : "desc";
  return [{ createdAt: dir }, { id: dir }];
}
