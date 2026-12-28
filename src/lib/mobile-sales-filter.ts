import type { Prisma } from "@prisma/client";
import { contactSearchConditions } from "@/lib/contact-search";

/** «#152» o «152»: el número de venta que muestra la lista del POS. */
const SALE_NUMBER = /^#?(\d{1,9})$/;

function parseInstant(raw: string | null): Date | undefined {
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * El filtro de la lista de ventas del POS (`GET /api/mobile/v1/sales`).
 *
 * - `search`: nombre, empresa o teléfono del cliente, o el número de venta.
 * - `from` (inclusive) y `to` (exclusivo): instantes ISO. Los arma el teléfono a
 *   partir del día elegido, para que el corte caiga en la medianoche de quien
 *   mira la lista y no en la del servidor (UTC). Una fecha inválida se ignora.
 */
export function mobileSalesWhere(params: URLSearchParams): Prisma.SaleWhereInput {
  const and: Prisma.SaleWhereInput[] = [];

  const contactId = params.get("contactId");
  if (contactId) and.push({ contactId });

  const search = params.get("search")?.trim();
  if (search) {
    const byContact: Prisma.SaleWhereInput = { contact: { AND: contactSearchConditions(search) } };
    const number = SALE_NUMBER.exec(search);
    and.push(number ? { OR: [{ number: Number(number[1]) }, byContact] } : byContact);
  }

  const from = parseInstant(params.get("from"));
  const to = parseInstant(params.get("to"));
  if (from || to) and.push({ createdAt: { gte: from, lt: to } });

  return { AND: and };
}
