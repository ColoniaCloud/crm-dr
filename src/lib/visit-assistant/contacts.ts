import type { ContactType, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { contactSearchConditions } from "@/lib/contact-search";
import { findContactsByPhone } from "@/lib/whatsapp/contact-link";
import { peerKey } from "@/lib/whatsapp/peer";

/** Buscar en el CRM a quién se visita, y cómo mostrarlo en un mensaje. */

const SELECT = {
  id: true,
  leadNumber: true,
  type: true,
  firstName: true,
  lastName: true,
  company: true,
  address: true,
  city: true,
  state: true,
  phone: true,
  whatsapp: true,
} satisfies Prisma.ContactSelect;

export type VisitContact = Prisma.ContactGetPayload<{ select: typeof SELECT }>;

/** Con más coincidencias que esto no se ofrecen botones: se pide un dato más. */
export const MAX_OPTIONS = 3;
/** Alcanza para saber que son demasiadas y para encontrar un nombre idéntico entre ellas. */
const SEARCH_LIMIT = 25;
const MIN_PHONE_DIGITS = 8;

export async function searchVisitContacts(query: string, type?: ContactType): Promise<VisitContact[]> {
  const digits = query.replace(/\D/g, "");
  if (digits.length >= MIN_PHONE_DIGITS && !/[a-z]/i.test(query)) {
    const byPhone = await contactsById(await findContactsByPhone(peerKey(digits)));
    return type ? byPhone.filter((c) => c.type === type) : byPhone;
  }

  const conditions = contactSearchConditions(query);
  if (!conditions.length) return [];
  const found = await prisma.contact.findMany({
    where: { AND: conditions, ...(type ? { type } : {}) },
    select: SELECT,
    orderBy: { updatedAt: "desc" },
    take: SEARCH_LIMIT,
  });
  if (found.length <= MAX_OPTIONS) return found;

  // Muchas coincidencias, pero quizá alguna se llama exactamente así.
  const exact = sameName(found, query);
  return exact.length ? exact : found;
}

/** Los que se llaman exactamente así, por empresa o por nombre y apellido. */
export function sameName(contacts: VisitContact[], query: string): VisitContact[] {
  const wanted = plain(query);
  return contacts.filter((c) => plain(c.company) === wanted || plain(fullName(c)) === wanted);
}

/** Las fichas de esos ids, en ese orden; las que ya no existen se saltean. */
export async function contactsById(ids: string[]): Promise<VisitContact[]> {
  if (!ids.length) return [];
  const rows = await prisma.contact.findMany({ where: { id: { in: ids } }, select: SELECT });
  return ids.flatMap((id) => rows.find((r) => r.id === id) ?? []);
}

export function contactName(c: { firstName: string; lastName: string; company: string | null }): string {
  return c.company?.trim() || fullName(c);
}

export function contactAddress(c: Pick<VisitContact, "address" | "city" | "state">): string {
  return [c.address, c.city, c.state].map((v) => v?.trim()).filter(Boolean).join(", ");
}

const TYPE_LABEL: Record<ContactType, string> = {
  LEAD: "lead",
  CLIENT: "cliente",
  INSTALLER: "instalador",
  RESELLER: "revendedor",
};

/** Una línea que alcanza para distinguir a dos que se llaman parecido. */
export function describeContact(c: VisitContact): string {
  const person = c.company?.trim() ? fullName(c) : "";
  const phone = (c.whatsapp || c.phone || "").replace(/\D/g, "");
  return [
    contactName(c) + (person ? ` (${person})` : ""),
    TYPE_LABEL[c.type],
    [c.city, c.state].map((v) => v?.trim()).filter(Boolean).join(", "),
    phone ? `tel. terminado en ${phone.slice(-4)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function fullName(c: { firstName: string; lastName: string }): string {
  return `${c.firstName} ${c.lastName}`.trim();
}

function plain(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
