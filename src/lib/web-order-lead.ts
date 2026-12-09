import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { escapeHtml, notifyAdmins } from "@/lib/notifications";
import { findContactsByPhone } from "@/lib/whatsapp/contact-link";
import { peerKey } from "@/lib/whatsapp/peer";

const log = createLogger("lib/web-order-lead");

/**
 * Pedidos que llegan desde el carrito de kristallfilm.com.
 *
 * El visitante deja nombre, email, WhatsApp y dirección, y esto lo convierte en
 * un lead del CRM con la etiqueta `kristall_web` y el detalle del pedido en las
 * notas. Si esa persona ya existe (mismo email o mismo WhatsApp) **no se crea un
 * duplicado**: se reutiliza su ficha, se le agrega la etiqueta y se anota el
 * pedido — un cliente actual que arma un carrito no debe volverse un lead más.
 */

export const TAG_WEB = { name: "kristall_web", color: "#ef4444" };
/** Segunda etiqueta, solo si pidió que lo llame un operador por precios de distribuidor. */
export const TAG_WEB_DISTRIBUIDOR = { name: "kristall_web_distribuidor", color: "#f59e0b" };

/**
 * Desde cuántos rollos kristall-web ofrece la casilla de "quiero que me llame un
 * operador". Es la misma regla que `UMBRAL_DISTRIBUIDOR_ROLLOS` en
 * kristall-web/lib/whatsapp.ts: el pedido de más de 10 rollos. Se vuelve a
 * comprobar acá porque el navegador no es de fiar: sin esto, cualquiera podría
 * mandar la casilla marcada con un solo rollo.
 */
export const UMBRAL_DISTRIBUIDOR_ROLLOS = 10;

export type WebOrderItem = { nombre: string; codigo: string; quantity: number };

export type WebOrderInput = {
  name: string;
  email: string;
  whatsapp: string;
  address: string;
  items: WebOrderItem[];
  wantsDistributorCall: boolean;
};

export function totalRollos(items: Pick<WebOrderItem, "quantity">[]): number {
  return items.reduce((acc, i) => acc + i.quantity, 0);
}

/** Nombre completo → primer nombre y el resto (el CRM guarda los dos por separado). */
export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}

/** El bloque que se agrega a las notas del contacto. */
export function buildOrderNote(input: WebOrderInput, wantsCall: boolean, now: Date = new Date()): string {
  const fecha = now.toISOString().slice(0, 16).replace("T", " ");
  const total = totalRollos(input.items);
  const lineas = input.items.map(
    (i) => `• ${i.nombre} (${i.codigo}) × ${i.quantity} ${i.quantity === 1 ? "rollo" : "rollos"}`
  );
  return [
    `[Pedido desde kristallfilm.com — ${fecha} UTC]`,
    ...lineas,
    `Total: ${total} ${total === 1 ? "rollo" : "rollos"}`,
    `Dirección: ${input.address}`,
    ...(wantsCall ? ["Pidió que lo llame un operador: puede calificar para precios de distribuidor."] : []),
  ].join("\n");
}

async function findExisting(email: string, whatsapp: string): Promise<{ id: string } | null> {
  const byEmail = await prisma.contact.findFirst({ where: { email }, select: { id: true } });
  if (byEmail) return byEmail;

  const key = peerKey(whatsapp);
  if (key.length < 8) return null;
  const ids = await findContactsByPhone(key);
  // Si el número está en dos fichas no se adivina cuál es: se crea una nueva
  // antes que anotarle el pedido a la persona equivocada.
  return ids.length === 1 ? { id: ids[0] } : null;
}

export async function registrarPedidoWeb(input: WebOrderInput): Promise<{ contactId: string; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  const wantsCall = input.wantsDistributorCall && totalRollos(input.items) > UMBRAL_DISTRIBUIDOR_ROLLOS;
  const nota = buildOrderNote(input, wantsCall);

  const tags = [TAG_WEB, ...(wantsCall ? [TAG_WEB_DISTRIBUIDOR] : [])];
  const tagRows = await Promise.all(
    tags.map((t) => prisma.tag.upsert({ where: { name: t.name }, update: {}, create: t }))
  );

  const existing = await findExisting(email, input.whatsapp);
  let contactId: string;
  let created: boolean;
  let type: string;

  if (existing) {
    const current = await prisma.contact.findUniqueOrThrow({
      where: { id: existing.id },
      select: { notes: true, email: true, whatsapp: true, address: true, type: true },
    });
    await prisma.$transaction([
      prisma.contact.update({
        where: { id: existing.id },
        data: {
          notes: current.notes ? `${current.notes}\n\n${nota}` : nota,
          // Solo se completan los datos que faltaban: lo cargado por el equipo no se pisa.
          ...(current.email ? {} : { email }),
          ...(current.whatsapp ? {} : { whatsapp: input.whatsapp }),
          ...(current.address ? {} : { address: input.address }),
        },
      }),
      prisma.contactTag.createMany({
        data: tagRows.map((t) => ({ contactId: existing.id, tagId: t.id })),
        skipDuplicates: true,
      }),
    ]);
    contactId = existing.id;
    created = false;
    type = current.type;
  } else {
    const { firstName, lastName } = splitName(input.name);
    const contact = await prisma.contact.create({
      data: {
        type: "LEAD",
        firstName,
        lastName,
        email,
        phone: input.whatsapp,
        whatsapp: input.whatsapp,
        address: input.address,
        notes: nota,
        tags: { create: tagRows.map((t) => ({ tagId: t.id })) },
      },
      select: { id: true },
    });
    contactId = contact.id;
    created = true;
    type = "LEAD";
  }

  log.info({ contactId, created, wantsCall }, "Pedido web registrado");

  // La campanita no se espera ni puede romper el pedido: la ficha ya está guardada.
  void notifyAdmins({
    type: "WEB_ORDER",
    title: created ? "Nuevo pedido desde la web" : "Pedido desde la web de un contacto existente",
    message: `<strong>${escapeHtml(input.name)}</strong> pidió ${totalRollos(input.items)} rollos desde kristallfilm.com${
      wantsCall ? " y quiere que lo llame un operador (puede calificar para precios de distribuidor)" : ""
    }.`,
    link: type === "LEAD" ? `/leads/${contactId}` : `/clients/${contactId}`,
  }).catch((err) => log.error({ err }, "No se pudo avisar del pedido web"));

  return { contactId, created };
}
