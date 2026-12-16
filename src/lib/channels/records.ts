import { prisma } from "@/lib/prisma";
import { canSeeCollections } from "@/lib/money-visibility";
import { getSaleBalance } from "@/lib/payments";
import { CLAIM_ISSUE_LABELS } from "@/lib/claim-issues";
import { NOMBRE_TIPO } from "@/lib/contact-types";
import { rolesThatSee, type RecordType } from "@/lib/channels/access";
import { lowestRole, redactContactData } from "@/lib/channels/agent-context";

/**
 * Conversaciones de registro (Fase 3 de CANALES.md): una venta, un contacto o
 * un reclamo de garantía tienen su propia conversación, que se abre desde su
 * ficha. Acá está lo que depende del registro: si existe, cómo se llama, dónde
 * está su ficha y qué le cuenta al agente que mencionan ahí.
 *
 * Nada de esto lleva datos de contacto (decisión 4 de AGENTES.md): ni email, ni
 * teléfono, ni documento, ni dirección. Los nombres sí, como en las
 * herramientas de los agentes.
 */

export interface RecordInfo {
  type: RecordType;
  id: string;
  /** "Venta #123 · Juan Pérez", para la lista de /canales y los avisos. */
  title: string;
  /** La ficha, o null si no tiene (un instalador no tiene ficha propia). */
  href: string | null;
}

/** "Juan Pérez · Taller X". Un nombre sin letras ni números ("— —", como se cargan algunos leads) no va. */
const fullName = (c: { firstName: string; lastName: string; company: string | null }) =>
  [`${c.firstName} ${c.lastName}`.trim(), c.company?.trim()]
    .filter((x, i, all): x is string => Boolean(x && /[\p{L}\p{N}]/u.test(x)) && all.indexOf(x) === i)
    .join(" · ") || "Sin nombre";

/** El registro, si existe y tiene conversación. Los instaladores no: no tienen ficha. */
export async function loadRecord(type: RecordType, id: string): Promise<RecordInfo | null> {
  if (type === "SALE") {
    const s = await prisma.sale.findUnique({
      where: { id },
      select: { number: true, contact: { select: { firstName: true, lastName: true, company: true } } },
    });
    return s ? { type, id, title: `Venta #${s.number} · ${fullName(s.contact)}`, href: `/sales/${id}` } : null;
  }
  if (type === "CONTACT") {
    const c = await prisma.contact.findUnique({
      where: { id },
      select: { type: true, firstName: true, lastName: true, company: true },
    });
    if (!c || c.type === "INSTALLER") return null;
    const href = c.type === "LEAD" ? `/leads/${id}` : c.type === "RESELLER" ? `/revendedores/${id}` : `/clients/${id}`;
    return { type, id, title: `${fullName(c)} (${NOMBRE_TIPO[c.type].toLowerCase()})`, href };
  }
  const claim = await prisma.warrantyClaim.findUnique({
    where: { id },
    select: { installation: { select: { installationCode: true } } },
  });
  return claim ? { type, id, title: `Reclamo ${claim.installation.installationCode}`, href: "/warranty-claims" } : null;
}

/** El rol más bajo de quienes ven el registro: con ese responde un agente mencionado ahí. */
export async function recordAudienceRole(type: string | null): Promise<string> {
  const users = await prisma.user.findMany({
    where: { deletedAt: null, role: { in: rolesThatSee(type) as ("OPERATOR" | "ADMIN" | "SUPERADMIN")[] } },
    select: { role: true },
  });
  return lowestRole(users.map((u) => u.role));
}

const ars = (n: number) => `$ ${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;
const day = (d: Date) =>
  d.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", year: "numeric" });

const SALE_STATUS: Record<string, string> = {
  PENDING: "pendiente",
  CONFIRMED: "confirmada",
  DELIVERED: "entregada",
  CANCELLED: "anulada",
};
const CLAIM_STATUS: Record<string, string> = {
  OPEN: "abierto",
  IN_REVIEW: "en revisión",
  RESOLVED: "resuelto",
  REJECTED: "rechazado",
};

/**
 * El registro contado para el agente, en texto. Lo que el rol de audiencia no
 * ve no va: el saldo y lo cobrado, solo si ve cobranzas; las ventas de un
 * contacto, solo si ve ventas (ADMIN en adelante).
 */
export async function recordContext(type: RecordType, id: string, audienceRole: string): Promise<string> {
  const lines: string[] = [];
  const seesSales = audienceRole === "ADMIN" || audienceRole === "SUPERADMIN";

  if (type === "SALE") {
    const s = await prisma.sale.findUnique({
      where: { id },
      include: {
        contact: { select: { firstName: true, lastName: true, company: true, type: true } },
        user: { select: { name: true } },
        items: { include: { product: { select: { name: true } } } },
        paymentPlan: { select: { installmentCount: true, frequency: true, status: true } },
        remito: { select: { id: true } },
      },
    });
    if (!s) return "El registro ya no existe.";
    lines.push(
      `Venta #${s.number} del ${day(s.createdAt)}, ${SALE_STATUS[s.status] ?? s.status}. Vendedor: ${s.user.name}.`,
      `Cliente: ${fullName(s.contact)} (${NOMBRE_TIPO[s.contact.type].toLowerCase()}).`,
      "Ítems:",
      ...s.items.map((i) => `- ${i.quantity} × ${i.product.name} a ${ars(Number(i.unitPrice))} = ${ars(Number(i.total))}`),
      `Total: ${ars(Number(s.total))}${Number(s.discount) > 0 ? ` (descuento ${ars(Number(s.discount))})` : ""}.`,
      s.remito ? "Tiene remito." : "Todavía sin remito."
    );
    if (s.paymentPlan) {
      lines.push(`Plan de pagos: ${s.paymentPlan.installmentCount} cuotas (${s.paymentPlan.frequency}), ${s.paymentPlan.status}.`);
    }
    if (canSeeCollections(audienceRole)) {
      const b = await getSaleBalance(id);
      if (b) lines.push(`Cobrado: ${ars(b.netPaid)}. Saldo: ${ars(b.remaining)}.`);
    }
    if (s.notes) lines.push(`Notas de la venta: ${redactContactData(s.notes)}`);
  } else if (type === "CONTACT") {
    const c = await prisma.contact.findUnique({
      where: { id },
      select: {
        type: true, firstName: true, lastName: true, company: true, city: true, state: true,
        notes: true, createdAt: true, source: true,
        assignedTo: { select: { name: true } },
      },
    });
    if (!c) return "El registro ya no existe.";
    lines.push(
      `${NOMBRE_TIPO[c.type]}: ${fullName(c)}. Alta: ${day(c.createdAt)}. Origen: ${c.source}.`,
      `Zona: ${[c.city, c.state].filter(Boolean).join(", ") || "sin cargar"}. Asignado a: ${c.assignedTo?.name ?? "nadie"}.`
    );
    if (c.notes) lines.push(`Notas: ${redactContactData(c.notes)}`);
    if (seesSales) {
      const ventas = await prisma.sale.findMany({
        where: { contactId: id },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { number: true, createdAt: true, status: true, total: true },
      });
      const cuantas = await prisma.sale.count({ where: { contactId: id } });
      lines.push(
        cuantas
          ? `Ventas: ${cuantas}. Últimas: ${ventas.map((v) => `#${v.number} (${day(v.createdAt)}, ${SALE_STATUS[v.status] ?? v.status}, ${ars(Number(v.total))})`).join("; ")}.`
          : "Sin ventas."
      );
    }
  } else {
    const claim = await prisma.warrantyClaim.findUnique({
      where: { id },
      include: {
        assignedTo: { select: { name: true } },
        installation: {
          select: {
            installationCode: true, status: true, installerName: true, assetType: true, areaM2: true, paneCount: true,
            roll: { select: { fullRollCode: true, product: { select: { name: true } } } },
          },
        },
      },
    });
    if (!claim) return "El registro ya no existe.";
    const inst = claim.installation;
    lines.push(
      `Reclamo de garantía sobre ${inst.installationCode} (rollo ${inst.roll.fullRollCode}, ${inst.roll.product.name}).`,
      `Estado: ${CLAIM_STATUS[claim.status] ?? claim.status}. Abierto el ${day(claim.createdAt)} por ${claim.reporterName} (${claim.channel === "PUBLIC_API" ? "desde la web" : "cargado en el CRM"}).`,
      claim.issueType ? `Problema: ${CLAIM_ISSUE_LABELS[claim.issueType]}${claim.affectedPanes ? `, ${claim.affectedPanes} paño(s) afectados` : ""}.` : "",
      `Instalación: ${inst.status}${inst.installerName ? `, instalador ${inst.installerName}` : ""}${inst.areaM2 ? `, ${Number(inst.areaM2)} m²` : ""}.`,
      `Asignado a: ${claim.assignedTo?.name ?? "nadie"}.`,
      `Descripción: ${redactContactData(claim.description)}`,
      claim.resolutionNotes ? `Resolución: ${redactContactData(claim.resolutionNotes)}` : ""
    );
  }
  return lines.filter(Boolean).join("\n");
}
