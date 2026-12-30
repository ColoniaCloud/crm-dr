import type { ContactType, Prisma, ProductCategory, WarrantyClaimStatus } from "@prisma/client";
import { round2, toCents } from "@/lib/account";
import { contactSearchConditions } from "@/lib/contact-search";
import { crmUrl } from "@/lib/crm-assistant/format";
import { createTask, isAdminRole, TaskError } from "@/lib/crm-tasks";
import { canSeeFactoryCost } from "@/lib/money-visibility";
import { createLogger } from "@/lib/logger";
import { getUsdRate } from "@/lib/exchange-rate";
import { logOperatorAction } from "@/lib/notifications";
import { getSaleBalance, getSaleBalances, logPaymentCreated, PAYMENT_METHODS, registerPayment } from "@/lib/payments";
import { formatUsd, withPrices } from "@/lib/pricing";
import { prisma } from "@/lib/prisma";
import { calcQuote, type QuoteItemInput } from "@/lib/quote-calc";
import { createQuote } from "@/lib/quotes";
import { ensureUsdPrices } from "@/lib/usd-price-migration";
import type { AssistantUser } from "@/lib/visit-assistant/config";
import {
  contactName,
  contactsById,
  describeContact,
  sameName,
  searchVisitContacts,
  type VisitContact,
} from "@/lib/visit-assistant/contacts";
import { arDate, arTime, longDate, readDateTime } from "@/lib/visit-assistant/time";

const log = createLogger("lib/crm-assistant/changes");

/**
 * Los cambios que el asistente del CRM puede hacer por WhatsApp, en dos pasos:
 *
 * 1. `planChange` busca el registro exacto y arma lo que se le muestra a la
 *    persona. No guarda nada. Si hay más de un registro posible, pregunta: nunca
 *    toma el primero.
 * 2. `applyChange` corre después del botón, con los ids del paso 1 y no con los
 *    nombres, así se guarda lo que se mostró y no otra cosa.
 *
 * El rol se mira en los dos, con las mismas reglas que `assistant-core.ts`.
 */

export type Change =
  | { kind: "contact"; type: ContactType; fields: ContactFields }
  | { kind: "copyLead"; leadId: string }
  | { kind: "convertLead"; leadId: string }
  | { kind: "product"; fields: ProductFields }
  | { kind: "stock"; productId: string; before: number; delta: number; reason: string }
  | { kind: "claim"; claimId: string; before: string; status: WarrantyClaimStatus | null; notes: string | null }
  | { kind: "payment"; saleId: string; contactId: string; amount: number; method: string; reference: string | null; notes: string | null }
  | {
      kind: "quote";
      contactId: string;
      items: QuoteItemInput[];
      /** Lo que se le mostró: si al guardar da otra cosa, no se guarda. */
      total: number;
      exchangeRate: number;
      validUntil: string | null;
      notes: string | null;
      requiresFactura: boolean;
    }
  | { kind: "call"; contactId: string; at: string; notes: string | null }
  | { kind: "task"; title: string; due: string | null; priority: string | null; assigneeId: string | null; contactId: string | null };

type ContactFields = {
  firstName: string;
  lastName: string;
  company: string | null;
  phone: string | null;
  email: string | null;
  whatsapp: string | null;
  sector: string | null;
  installerCountry: string | null;
  installerProvince: string | null;
};

type ProductFields = {
  name: string;
  listPriceUsd: number;
  costUsd: number | null;
  stock: number;
  minStock: number;
  category: ProductCategory;
  subcategory: string | null;
  brand: string | null;
  sku: string | null;
  description: string | null;
};

/** `ask`: falta algo o no se puede; no hay nada para confirmar. */
export type Plan = { change: Change; summary: string } | { ask: string };

type Input = Record<string, unknown>;

/** Algo que se le puede contar tal cual a la persona. No se guardó nada. */
export class ChangeRefused extends Error {}

const ADMIN_ONLY: ReadonlySet<Change["kind"]> = new Set(["product", "stock", "claim", "payment", "quote"]);
const NO_PERMISSION = "Tu usuario del CRM no tiene permiso para eso: lo pueden hacer solo los administradores.";
const MOVED = "Cambió mientras tanto, así que no guardé nada. Pedímelo de nuevo y te lo muestro actualizado.";

const PLANNERS: Record<string, { kind: Change["kind"]; plan: (input: Input, user: AssistantUser, now: Date) => Promise<Plan> }> = {
  create_contact: { kind: "contact", plan: planContact },
  copy_lead_to_installer: { kind: "copyLead", plan: planCopyLead },
  convert_lead_to_client: { kind: "convertLead", plan: planConvertLead },
  create_product: { kind: "product", plan: planProduct },
  update_stock: { kind: "stock", plan: planStock },
  update_warranty_claim: { kind: "claim", plan: planClaim },
  register_payment: { kind: "payment", plan: planPayment },
  create_quote: { kind: "quote", plan: planQuote },
  schedule_call: { kind: "call", plan: planCall },
  create_task: { kind: "task", plan: planTask },
};

export async function planChange(tool: string, input: Input, user: AssistantUser, now: Date): Promise<Plan> {
  const planner = Object.hasOwn(PLANNERS, tool) ? PLANNERS[tool] : null;
  if (!planner) return { ask: "Eso por WhatsApp no lo puedo hacer. Hacelo desde el CRM." };
  if (!allowed(planner.kind, user)) return { ask: NO_PERMISSION };
  return planner.plan(input, user, now);
}

/**
 * Guarda el cambio y devuelve qué hizo. Tira `ChangeRefused` si no se puede (y
 * entonces no guardó nada). `requestId` identifica la confirmación: el mismo
 * pago no entra dos veces.
 */
export async function applyChange(change: Change, user: AssistantUser, now: Date, requestId: string): Promise<string> {
  // El rol pudo cambiar entre que se lo mostré y el toque.
  if (!allowed(change.kind, user)) throw new ChangeRefused(NO_PERMISSION);
  switch (change.kind) {
    case "contact":
      return applyContact(change, user);
    case "copyLead":
      return applyCopyLead(change, user);
    case "convertLead":
      return applyConvertLead(change, user);
    case "product":
      return applyProduct(change, user);
    case "stock":
      return applyStock(change, user);
    case "claim":
      return applyClaim(change, user, now);
    case "payment":
      return applyPayment(change, user, requestId);
    case "quote":
      return applyQuote(change, user);
    case "call":
      return applyCall(change, user, now);
    case "task":
      return applyTask(change, user);
  }
}

function allowed(kind: Change["kind"], user: AssistantUser): boolean {
  return !ADMIN_ONLY.has(kind) || isAdminRole(user.role);
}

// ─── Contactos ───────────────────────────────────────────────────────────────

const CONTACT_TYPES: Partial<Record<ContactType, string>> = { LEAD: "lead", CLIENT: "cliente", INSTALLER: "instalador" };

async function planContact(input: Input): Promise<Plan> {
  const type = text(input.contact_type) as ContactType | null;
  const firstName = text(input.firstName);
  const lastName = text(input.lastName);
  if (!type || !CONTACT_TYPES[type]) return { ask: "¿Lo creo como lead, como cliente o como instalador?" };
  if (!firstName || !lastName) return { ask: "Para crear el contacto necesito el nombre y el apellido." };

  const fields: ContactFields = {
    firstName,
    lastName,
    company: text(input.company),
    phone: text(input.phone),
    email: text(input.email),
    whatsapp: text(input.whatsapp),
    sector: text(input.sector),
    installerCountry: text(input.installerCountry),
    installerProvince: text(input.installerProvince),
  };
  return {
    change: { kind: "contact", type, fields },
    summary: summary(`Crear un ${CONTACT_TYPES[type]}`, [
      ["Nombre", `${firstName} ${lastName}`],
      ["Empresa", fields.company],
      ["Teléfono", fields.phone],
      ["WhatsApp", fields.whatsapp],
      ["Mail", fields.email],
      ["Sector", fields.sector?.replace(/_/g, " ")],
      ["País", fields.installerCountry],
      ["Provincia", fields.installerProvince],
    ]),
  };
}

async function applyContact({ type, fields }: Extract<Change, { kind: "contact" }>, user: AssistantUser): Promise<string> {
  const contact = await prisma.contact.create({ data: { type, ...fields, hasLocalStore: false } });
  const name = contactName(contact);
  await audit(user, "CREATE_CONTACT", type, contact.id, `creó el contacto "${name}" como ${CONTACT_TYPES[type]}`);
  return `Listo, creé a ${name} como ${CONTACT_TYPES[type]}.`;
}

async function planCopyLead(input: Input): Promise<Plan> {
  const lead = await pickContact(text(input.lead_search), "LEAD");
  if ("ask" in lead) return lead;
  return {
    change: { kind: "copyLead", leadId: lead.id },
    summary: summary("Copiar un lead como instalador", [["Lead", describeContact(lead)]], "El lead queda como está y se crea una ficha nueva."),
  };
}

async function applyCopyLead({ leadId }: Extract<Change, { kind: "copyLead" }>, user: AssistantUser): Promise<string> {
  const lead = await prisma.contact.findFirst({ where: { id: leadId, type: "LEAD" } });
  if (!lead) throw new ChangeRefused("Ese lead ya no está en el CRM, así que no guardé nada.");
  const { firstName, lastName, company, phone, email, whatsapp } = lead;
  const installer = await prisma.contact.create({
    data: { type: "INSTALLER", firstName, lastName, company, phone, email, whatsapp, hasLocalStore: false },
  });
  const name = contactName(lead);
  await audit(user, "INSTALLER_CREATED", "INSTALLER", installer.id, `copió el lead "${name}" como instalador`, "/installers");
  return `Listo, copié a ${name} como instalador.`;
}

async function planConvertLead(input: Input): Promise<Plan> {
  const lead = await pickContact(text(input.lead_search), "LEAD");
  if ("ask" in lead) return lead;
  return {
    change: { kind: "convertLead", leadId: lead.id },
    summary: summary("Pasar un lead a cliente", [["Lead", describeContact(lead)]]),
  };
}

async function applyConvertLead({ leadId }: Extract<Change, { kind: "convertLead" }>, user: AssistantUser): Promise<string> {
  const [lead] = await contactsById([leadId]);
  const { count } = await prisma.contact.updateMany({ where: { id: leadId, type: "LEAD" }, data: { type: "CLIENT" } });
  if (!lead || count !== 1) throw new ChangeRefused("Ese contacto ya no figura como lead, así que no cambié nada.");
  const name = contactName(lead);
  await audit(user, "LEAD_CONVERTED", "CLIENT", leadId, `convirtió el lead "${name}" a cliente`, "/clients");
  return `Listo, ${name} ya es cliente.`;
}

// ─── Productos y stock ───────────────────────────────────────────────────────

const CATEGORIES: Record<ProductCategory, string> = { AUTOMOTIVE: "Automotriz", ARCHITECTURAL: "Arquitectura", PPF: "PPF" };

async function planProduct(input: Input, user: AssistantUser): Promise<Plan> {
  const name = text(input.name);
  const price = Number(input.price);
  const category = (text(input.category)?.toUpperCase() ?? "") as ProductCategory;
  const [stock, minStock] = [Number(input.stock ?? 0), Number(input.minStock ?? 0)];
  const cost = input.cost == null ? null : Number(input.cost);
  if (!name || !(toCents(price) > 0)) return { ask: "Para crear el producto necesito el nombre y el precio de lista en dólares, con IVA incluido." };
  if (!CATEGORIES[category]) return { ask: "¿De qué categoría es el producto: automotriz, arquitectura o PPF?" };
  if (![stock, minStock].every((n) => Number.isInteger(n) && n >= 0)) return { ask: "El stock tiene que ser un número entero, de cero para arriba." };
  if (cost !== null && !canSeeFactoryCost(user.role)) return { ask: "Tu usuario no puede cargar el costo. Pedímelo de nuevo sin ese dato." };
  if (cost !== null && !(cost >= 0)) return { ask: "El costo tiene que ser un número, en dólares." };

  const fields: ProductFields = {
    name,
    listPriceUsd: round2(price),
    costUsd: cost === null ? null : round2(cost),
    stock,
    minStock,
    category,
    subcategory: text(input.subcategory),
    brand: text(input.brand),
    sku: text(input.sku),
    description: text(input.description),
  };
  if (await skuTaken(fields.sku)) return { ask: `Ya hay un producto con el SKU ${fields.sku}.` };
  return {
    change: { kind: "product", fields },
    summary: summary("Crear un producto", [
      ["Nombre", name],
      ["Precio de lista", `${formatUsd(fields.listPriceUsd)}, IVA incluido`],
      ["Costo", fields.costUsd === null ? null : formatUsd(fields.costUsd)],
      ["Stock inicial", String(stock)],
      ["Stock mínimo", String(minStock)],
      ["Categoría", CATEGORIES[category]],
      ["Subcategoría", fields.subcategory],
      ["Marca", fields.brand],
      ["SKU", fields.sku],
      ["Descripción", fields.description],
    ]),
  };
}

async function skuTaken(sku: string | null): Promise<boolean> {
  return Boolean(sku && (await prisma.product.findFirst({ where: { sku }, select: { id: true } })));
}

async function applyProduct({ fields }: Extract<Change, { kind: "product" }>, user: AssistantUser): Promise<string> {
  if (await skuTaken(fields.sku)) throw new ChangeRefused(`Ya hay un producto con el SKU ${fields.sku}, así que no guardé nada.`);
  const product = await prisma.product.create({ data: { ...fields, active: true } });
  await audit(user, "CREATE_PRODUCT", "PRODUCT", product.id, `creó el producto "${product.name}"`, `/products/${product.id}`);
  return `Listo, creé el producto ${product.name}.`;
}

async function planStock(input: Input): Promise<Plan> {
  const delta = Number(input.quantity);
  if (!Number.isInteger(delta) || delta === 0) return { ask: "¿Cuántas unidades sumo o resto? Tiene que ser un número entero." };
  const product = await pickProduct(text(input.product_search));
  if ("ask" in product) return product;

  const after = product.stock + delta;
  if (after < 0) return { ask: `No alcanza el stock: de ${product.name} quedan ${product.stock}.` };
  const reason = text(input.reason) ?? "Ajuste por WhatsApp";
  return {
    change: { kind: "stock", productId: product.id, before: product.stock, delta, reason },
    summary: summary("Ajustar el stock", [
      ["Producto", product.name],
      ["SKU", product.sku],
      ["Ajuste", signed(delta)],
      ["Stock", `${product.stock} → ${after}`],
      ["Motivo", reason],
    ]),
  };
}

async function applyStock(change: Extract<Change, { kind: "stock" }>, user: AssistantUser): Promise<string> {
  const { productId, before, delta, reason } = change;
  const after = before + delta;
  const product = await prisma.$transaction(async (tx) => {
    // Solo si el stock sigue siendo el que se mostró: otra venta pudo moverlo.
    const { count } = await tx.product.updateMany({ where: { id: productId, active: true, stock: before }, data: { stock: after } });
    if (count !== 1) throw new ChangeRefused(`El stock ${lower(MOVED)}`);
    await tx.stockMovement.create({
      data: {
        productId,
        type: delta > 0 ? "ENTRADA" : "SALIDA",
        quantity: Math.abs(delta),
        stockBefore: before,
        stockAfter: after,
        reason,
        userId: user.id,
      },
    });
    return tx.product.findUniqueOrThrow({ where: { id: productId }, select: { name: true } });
  });
  await audit(user, "UPDATE_STOCK", "PRODUCT", productId, `ajustó el stock de "${product.name}": ${signed(delta)} → ${after}`, `/products/${productId}`);
  return `Listo, ${product.name} quedó en ${after} unidades.`;
}

const PRODUCT_FIELDS = { id: true, name: true, sku: true, stock: true, listPriceUsd: true, promoPriceUsd: true } as const;
type FoundProduct = Prisma.ProductGetPayload<{ select: typeof PRODUCT_FIELDS }>;

async function pickProduct(query: string | null): Promise<FoundProduct | { ask: string }> {
  if (!query) return { ask: "¿De qué producto? Pasame el nombre o el SKU." };
  const found: FoundProduct[] = await prisma.product.findMany({
    where: {
      active: true,
      AND: words(query).map((word) => ({ OR: [{ name: { contains: word } }, { sku: { contains: word } }] })),
    },
    select: PRODUCT_FIELDS,
    orderBy: { name: "asc" },
    take: SEARCH_LIMIT,
  });
  const exact = found.filter((p) => same(p.sku, query) || same(p.name, query));
  const options = exact.length ? exact : found;
  if (options.length === 1) return options[0];
  if (options.length === 0) return { ask: `No encontré ningún producto activo con «${query}».` };
  return {
    ask: several("productos", query, options.map((p) => [p.name, p.sku ? `SKU ${p.sku}` : "sin SKU", `stock ${p.stock}`].join(" · ")), "el SKU o el nombre completo"),
  };
}

// ─── Garantías ───────────────────────────────────────────────────────────────

const CLAIM_STATUS: Record<WarrantyClaimStatus, string> = {
  OPEN: "Abierto",
  IN_REVIEW: "En revisión",
  RESOLVED: "Resuelto",
  REJECTED: "Rechazado",
};
const isClosed = (status: WarrantyClaimStatus | null) => status === "RESOLVED" || status === "REJECTED";

async function planClaim(input: Input): Promise<Plan> {
  const query = text(input.claim_search);
  const status = text(input.status) as WarrantyClaimStatus | null;
  const notes = text(input.resolution_notes);
  if (!query) return { ask: "¿De qué reclamo? Pasame el código de instalación o el nombre de quien reclamó." };
  if (status && !CLAIM_STATUS[status]) return { ask: "¿A qué estado lo paso: abierto, en revisión, resuelto o rechazado?" };
  if (!status && !notes) return { ask: "¿Qué cambio en el reclamo: el estado o la nota de resolución?" };

  const found = await prisma.warrantyClaim.findMany({
    where: { OR: [{ installation: { installationCode: { contains: query } } }, { reporterName: { contains: query } }] },
    select: {
      id: true, status: true, reporterName: true, resolutionNotes: true, createdAt: true, updatedAt: true,
      installation: { select: { installationCode: true } },
    },
    orderBy: { createdAt: "desc" },
    take: SEARCH_LIMIT,
  });
  const exact = found.filter((c) => same(c.installation.installationCode, query));
  const matching = exact.length ? exact : found;
  // Con varios del mismo cliente, se habla del que sigue abierto.
  const open = matching.filter((c) => !isClosed(c.status));
  const options = open.length === 1 ? open : matching;
  if (options.length === 0) return { ask: `No encontré ningún reclamo con «${query}».` };
  if (options.length > 1) {
    const lines = options.map((c) => [c.installation.installationCode, c.reporterName, CLAIM_STATUS[c.status], longDate(c.createdAt)].join(" · "));
    return { ask: several("reclamos", query, lines, "el código de instalación. Si se repite, hacelo desde el CRM") };
  }

  const [claim] = options;
  return {
    change: { kind: "claim", claimId: claim.id, before: claim.updatedAt.toISOString(), status, notes },
    summary: summary(
      "Actualizar un reclamo de garantía",
      [
        ["Reclamo", `${claim.installation.installationCode} · ${claim.reporterName}`],
        ["Estado", status ? `${CLAIM_STATUS[claim.status]} → ${CLAIM_STATUS[status]}` : null],
        ["Nota", notes],
        ["Reemplaza la nota", notes ? claim.resolutionNotes : null],
      ],
      status && status !== claim.status ? "Desde acá no se le avisa al cliente." : ""
    ),
  };
}

async function applyClaim(change: Extract<Change, { kind: "claim" }>, user: AssistantUser, now: Date): Promise<string> {
  const { claimId, before, status, notes } = change;
  const { count } = await prisma.warrantyClaim.updateMany({
    where: { id: claimId, updatedAt: new Date(before) },
    data: {
      ...(status ? { status } : {}),
      ...(notes ? { resolutionNotes: notes } : {}),
      ...(isClosed(status) ? { resolvedAt: now } : {}),
    },
  });
  if (count !== 1) throw new ChangeRefused(`El reclamo ${lower(MOVED)}`);
  const claim = await prisma.warrantyClaim.findUnique({
    where: { id: claimId },
    select: { installation: { select: { installationCode: true } } },
  });
  const code = claim?.installation.installationCode ?? "";
  await audit(user, "UPDATE_WARRANTY_CLAIM", "WARRANTY_CLAIM", claimId, `actualizó el reclamo "${code}"${status ? ` → ${status}` : ""}`, "/warranty-claims");
  return `Listo, actualicé el reclamo ${code}${status ? `: ${CLAIM_STATUS[status].toLowerCase()}` : ""}.`;
}

// ─── Pagos ───────────────────────────────────────────────────────────────────

const METHODS: Record<string, string> = {
  CASH: "Efectivo",
  TRANSFER: "Transferencia",
  CHECK: "Cheque",
  CARD: "Tarjeta",
  OTHER: "Otro",
};

async function planPayment(input: Input): Promise<Plan> {
  const amount = round2(Number(input.amount));
  const method = text(input.method) ?? "";
  if (!(toCents(amount) > 0)) return { ask: "¿De cuánto es el pago, en pesos?" };
  if (!(PAYMENT_METHODS as readonly string[]).includes(method)) {
    return { ask: "¿Cómo pagó: efectivo, transferencia, cheque, tarjeta u otro?" };
  }
  const sale = await pickSale(text(input.sale_search));
  if ("ask" in sale) return sale;

  // El mismo tope que pone `registerPayment`, para no ofrecer un botón que va a fallar.
  if (toCents(sale.remaining) <= 0) return { ask: `La venta #${sale.number} de ${sale.client} ya está saldada.` };
  if (toCents(amount) > toCents(sale.remaining)) {
    return { ask: `El saldo de la venta #${sale.number} de ${sale.client} es ${pesos(sale.remaining)}: no se puede cobrar de más.` };
  }
  const [reference, notes] = [text(input.reference), text(input.notes)];
  return {
    change: { kind: "payment", saleId: sale.id, contactId: sale.contactId, amount, method, reference, notes },
    summary: summary("Registrar un pago", [
      ["Venta", `#${sale.number} · ${sale.client}`],
      ["Monto", `${pesos(amount)} en pesos`],
      ["Método", METHODS[method]],
      ["Referencia", reference],
      ["Notas", notes],
      ["Saldo de la venta", `${pesos(sale.remaining)} → ${pesos(round2(sale.remaining - amount))}`],
    ]),
  };
}

async function applyPayment(change: Extract<Change, { kind: "payment" }>, user: AssistantUser, requestId: string): Promise<string> {
  const { saleId, contactId, amount, method, reference, notes } = change;
  const result = await registerPayment({
    saleId, amount, method, reference, notes, expectedContactId: contactId, clientRequestId: requestId,
  });
  if (!result.ok) throw new ChangeRefused(`No registré el pago. ${result.error}`);

  const [sale, balance] = await Promise.all([
    prisma.sale.findUnique({
      where: { id: saleId },
      select: { number: true, contact: { select: { firstName: true, lastName: true, company: true } } },
    }),
    getSaleBalance(saleId),
  ]);
  const client = sale ? contactName(sale.contact) : "";
  const description = `Por WhatsApp, registró un pago de ${pesos(amount)} de "${client}" (venta #${sale?.number})`;
  // El pago ya está: que falle el historial no puede hacerle creer que no.
  await logPaymentCreated({ saleId, paymentId: result.paymentId, userId: user.id, amount, method, description }).catch((err) =>
    log.error({ err, paymentId: result.paymentId }, "No se pudo anotar el pago en el historial de la venta")
  );
  await logOperatorAction({
    userId: user.id, action: "CREATE_PAYMENT", entityType: "PAYMENT", entityId: result.paymentId, description, link: `/sales/${saleId}`,
  });
  return `Listo, registré ${pesos(amount)} en la venta #${sale?.number} de ${client}. Saldo: ${pesos(balance?.remaining ?? 0)}.`;
}

type FoundSale = { id: string; number: number; contactId: string; client: string; remaining: number };

/** Por número, esa venta. Por cliente, la única que tenga saldo: con más de una, pregunta. */
async function pickSale(query: string | null): Promise<FoundSale | { ask: string }> {
  if (!query) return { ask: "¿De qué venta es el pago? Pasame el número o el cliente." };
  const number = /^(?:venta\s*)?(?:n[°ºo.]*\s*)?#?\s*(\d{1,9})$/i.exec(query)?.[1];
  const sales = await prisma.sale.findMany({
    where: number
      ? { number: Number(number) }
      : { status: { not: "CANCELLED" }, contact: { AND: contactSearchConditions(query) } },
    select: {
      id: true, number: true, status: true, contactId: true, total: true,
      contact: { select: { firstName: true, lastName: true, company: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  if (sales.length === 0) return { ask: number ? `No encontré la venta #${number}.` : `No encontré ventas de «${query}».` };
  if (number && sales[0].status === "CANCELLED") return { ask: `La venta #${number} está anulada: no se le pueden registrar pagos.` };

  const balances = await getSaleBalances(sales.map((s) => s.id));
  const found = sales.map((s) => ({
    id: s.id,
    number: s.number,
    contactId: s.contactId,
    client: contactName(s.contact),
    remaining: balances.get(s.id)?.remaining ?? 0,
  }));
  if (number) return found[0];
  const owed = found.filter((s) => toCents(s.remaining) > 0);
  if (owed.length === 1) return owed[0];
  if (owed.length === 0) return { ask: `No encontré ventas con saldo de «${query}».` };
  return { ask: several("ventas con saldo", query, owed.map((s) => `#${s.number} · ${s.client} · debe ${pesos(s.remaining)}`), "el número de venta") };
}

// ─── Presupuestos ────────────────────────────────────────────────────────────

async function planQuote(input: Input, _user: AssistantUser, now: Date): Promise<Plan> {
  const asked = Array.isArray(input.items) ? (input.items as Input[]) : [];
  if (asked.length === 0) return { ask: "¿Qué productos lleva el presupuesto, y cuántos de cada uno?" };
  const until = readDateTime(input.valid_until);
  if (text(input.valid_until) && !until) return { ask: "No entendí hasta qué día vale. ¿Me decís la fecha?" };
  if (until && arDate(until.at) < arDate(now)) return { ask: `El ${longDate(until.at, true)} ya pasó. ¿Hasta qué día vale el presupuesto?` };

  await ensureUsdPrices();
  const rate = (await getUsdRate())?.venta;
  if (!rate) return { ask: "No pude leer la cotización del dólar, así que no puedo poner los precios. Probá de nuevo en un rato." };

  // Lo que falte aclarar se pregunta todo junto, no de a un producto.
  const doubts: string[] = [];
  const contact = await pickContact(text(input.contact_search));
  if ("ask" in contact) doubts.push(contact.ask);
  const lines: { product: FoundProduct; item: QuoteItemInput }[] = [];
  for (const line of asked) {
    const found = await quoteLine(line, rate);
    if ("ask" in found) doubts.push(found.ask);
    else lines.push(found);
  }
  if ("ask" in contact || doubts.length) return { ask: doubts.join("\n\n") };

  const items = lines.map((l) => l.item);
  const { items: priced, subtotal, tagDiscount, discountTagLabel } = await calcQuote(contact.id, items, true);
  const total = round2(subtotal - tagDiscount);
  const notes = text(input.notes);
  const requiresFactura = input.with_invoice === true;
  const detail = lines.map(({ product, item }, i) => {
    const off = item.discount ? ` − ${item.discount}%` : "";
    return `• ${item.quantity} × ${product.name}: ${pesos(item.unitPrice)} c/u${off} = ${pesos(round2(priced[i].total))}`;
  });
  const short = lines.filter(({ product, item }) => item.quantity > product.stock).map(({ product }) => `${product.name} (quedan ${product.stock})`);

  return {
    change: {
      kind: "quote", contactId: contact.id, items, total, exchangeRate: rate, validUntil: until?.at.toISOString() ?? null, notes, requiresFactura,
    },
    summary: [
      summary("Crear un presupuesto", [["Para", describeContact(contact)]]),
      detail.join("\n"),
      summary(`Total: ${pesos(total)}, IVA incluido`, [
        ["Descuento", tagDiscount > 0 ? `${pesos(tagDiscount)} · ${discountTagLabel}` : null],
        ["Dólar", pesos(rate)],
        ["Vale hasta", until ? longDate(until.at, true) : null],
        ["Factura", requiresFactura ? "sí" : null],
        ["Nota", notes],
        ["Ojo, no alcanza el stock", short.join(", ")],
      ]),
    ].join("\n\n"),
  };
}

async function quoteLine(line: Input, rate: number): Promise<{ product: FoundProduct; item: QuoteItemInput } | { ask: string }> {
  const product = await pickProduct(text(line.product_search));
  if ("ask" in product) return product;
  const quantity = Number(line.quantity);
  if (!Number.isInteger(quantity) || quantity <= 0) return { ask: `¿Cuántas unidades de ${product.name}? Tiene que ser un número entero.` };
  const discount = line.discount_percent == null ? 0 : Number(line.discount_percent);
  if (!(discount >= 0 && discount <= 100)) return { ask: `¿Qué porcentaje de descuento lleva ${product.name}?` };
  const { price } = withPrices(product, rate);
  if (price === null) return { ask: `${product.name} no tiene precio cargado. Cargáselo en el CRM y pedímelo de nuevo.` };
  return { product, item: { productId: product.id, quantity, unitPrice: price, ...(discount ? { discount, discountType: "PERCENT" } : {}) } };
}

async function applyQuote(change: Extract<Change, { kind: "quote" }>, user: AssistantUser): Promise<string> {
  const { contactId, items, total, exchangeRate, validUntil, notes, requiresFactura } = change;
  const [contact] = await contactsById([contactId]);
  if (!contact) throw new ChangeRefused("Esa ficha ya no está en el CRM, así que no guardé el presupuesto.");
  const products = await prisma.product.count({ where: { id: { in: items.map((i) => i.productId) }, active: true } });
  if (products !== new Set(items.map((i) => i.productId)).size) {
    throw new ChangeRefused("Uno de los productos ya no está activo, así que no guardé el presupuesto.");
  }
  // El escalafón del cliente pudo cambiar: se guarda el total que se confirmó, o nada.
  const now = await calcQuote(contactId, items, true);
  if (toCents(round2(now.subtotal - now.tagDiscount)) !== toCents(total)) throw new ChangeRefused(`El descuento del cliente ${lower(MOVED)}`);

  const quote = await createQuote({
    contactId, userId: user.id, items, applyTier: true, exchangeRate, requiresFactura, validUntil: validUntil ? new Date(validUntil) : null, notes,
  });
  const name = contactName(contact);
  await audit(user, "QUOTE_CREATED", "QUOTE", quote.id, `creó el presupuesto #${quote.number} para "${name}" por ${pesos(total)}`, `/quotes/${quote.id}`);
  return `Listo, creé el presupuesto #${quote.number} para ${name} por ${pesos(total)}. Quedó en borrador: desde acá lo ves y lo enviás.\n${crmUrl(`/quotes/${quote.id}`)}`;
}

// ─── Agenda ──────────────────────────────────────────────────────────────────

async function planCall(input: Input, _user: AssistantUser, now: Date): Promise<Plan> {
  const contact = await pickContact(text(input.contact_search));
  if ("ask" in contact) return contact;
  const when = readDateTime(input.scheduled_date);
  if (!when?.hasTime) return { ask: `¿Qué día y a qué hora es la llamada con ${contactName(contact)}?` };
  if (when.at <= now) return { ask: `El ${dateTime(when.at)} ya pasó. ¿Qué día y a qué hora es la llamada?` };
  const notes = text(input.notes);
  return {
    change: { kind: "call", contactId: contact.id, at: when.at.toISOString(), notes },
    summary: summary("Agendar una llamada", [["Contacto", describeContact(contact)], ["Cuándo", dateTime(when.at)], ["Nota", notes]]),
  };
}

async function applyCall(change: Extract<Change, { kind: "call" }>, user: AssistantUser, now: Date): Promise<string> {
  const at = new Date(change.at);
  const [contact] = await contactsById([change.contactId]);
  if (!contact) throw new ChangeRefused("Esa ficha ya no está en el CRM, así que no agendé la llamada.");
  if (at <= now) throw new ChangeRefused("Ese horario ya pasó, así que no agendé la llamada.");
  const call = await prisma.call.create({
    data: { contactId: contact.id, assignedToId: user.id, createdById: user.id, scheduledAt: at, notes: change.notes },
  });
  const name = contactName(contact);
  await audit(user, "CREATE_CALL", "CALL", call.id, `agendó una llamada a "${name}"`, "/calendar/calls");
  return `Listo, agendé la llamada con ${name} para el ${dateTime(at)}.`;
}

const PRIORITIES: Record<string, string> = { LOW: "Baja", MEDIUM: "Media", HIGH: "Alta" };

async function planTask(input: Input, user: AssistantUser): Promise<Plan> {
  const title = text(input.title);
  if (!title) return { ask: "¿Qué tarea anoto?" };
  const due = readDateTime(input.due_date);
  if (text(input.due_date) && !due) return { ask: "No entendí la fecha de la tarea. ¿Para qué día es?" };

  const contactQuery = text(input.contact_search);
  const contact = contactQuery ? await pickContact(contactQuery) : null;
  if (contact && "ask" in contact) return contact;

  const assigneeQuery = text(input.assignee_search);
  const assignee = assigneeQuery ? await pickTeammate(assigneeQuery, user) : null;
  if (assignee && "ask" in assignee) return assignee;
  const other = assignee && assignee.id !== user.id ? assignee : null;

  const priority = PRIORITIES[text(input.priority) ?? ""] ? text(input.priority) : null;
  return {
    change: {
      kind: "task", title, due: due?.at.toISOString() ?? null, priority, assigneeId: other?.id ?? null, contactId: contact?.id ?? null,
    },
    summary: summary("Crear una tarea", [
      ["Tarea", title],
      ["Para", due ? (due.hasTime ? dateTime(due.at) : longDate(due.at, true)) : "sin fecha"],
      ["Prioridad", priority ? PRIORITIES[priority] : null],
      ["Contacto", contact ? describeContact(contact) : null],
      ["Asignada a", other ? `${other.name} (le llega un aviso)` : "vos"],
    ]),
  };
}

async function applyTask(change: Extract<Change, { kind: "task" }>, user: AssistantUser): Promise<string> {
  const { title, due, priority, assigneeId, contactId } = change;
  try {
    const task = await createTask({
      actor: { userId: user.id, role: user.role, name: user.name },
      title,
      dueDate: due ? new Date(due) : null,
      priority,
      assigneeId,
      contactId,
      via: "assistant",
    });
    return `Listo, creé la tarea «${task.title}»${assigneeId && task.userName ? ` para ${task.userName}` : ""}.`;
  } catch (err) {
    if (err instanceof TaskError) throw new ChangeRefused(`No creé la tarea. ${err.message}.`);
    throw err;
  }
}

async function pickTeammate(query: string, user: AssistantUser): Promise<{ id: string; name: string } | { ask: string }> {
  if (!isAdminRole(user.role)) return { ask: "Solo los administradores pueden asignarle tareas a otra persona. Si querés, la anoto para vos." };
  const found = await prisma.user.findMany({
    where: { deletedAt: null, OR: [{ name: { contains: query } }, { email: { contains: query } }] },
    select: { id: true, name: true },
    take: SEARCH_LIMIT,
  });
  const exact = found.filter((u) => same(u.name, query));
  const options = exact.length ? exact : found;
  if (options.length === 1) return options[0];
  if (options.length === 0) return { ask: `No encontré a nadie del equipo con «${query}».` };
  return { ask: several("personas del equipo", query, options.map((u) => u.name), "el nombre completo") };
}

// ─── Comunes ─────────────────────────────────────────────────────────────────

/** Alcanza para encontrar un nombre idéntico entre muchos parecidos. */
const SEARCH_LIMIT = 25;
const MAX_LISTED = 6;

async function pickContact(query: string | null, type?: ContactType): Promise<VisitContact | { ask: string }> {
  if (!query) return { ask: "¿Con qué contacto? Pasame el nombre, la empresa o el teléfono." };
  const found = await searchVisitContacts(query, type);
  const exact = sameName(found, query);
  const options = exact.length ? exact : found;
  if (options.length === 1) return options[0];
  if (options.length === 0) return { ask: `No encontré ningún ${type === "LEAD" ? "lead" : "contacto"} con «${query}».` };
  const code = (c: VisitContact) => `${c.type === "LEAD" ? "L" : "C"}-${String(c.leadNumber).padStart(4, "0")}`;
  return { ask: several("contactos", query, options.map((c) => `${code(c)} · ${describeContact(c)}`), "el código, el teléfono o el nombre completo") };
}

function several(what: string, query: string, lines: string[], hint: string): string {
  const hidden = lines.length - MAX_LISTED;
  return [
    `Hay varios resultados (${what}) para «${query}»:`,
    ...lines.slice(0, MAX_LISTED).map((line) => `• ${line}`),
    ...(hidden > 0 ? [`…y ${hidden} más.`] : []),
    `\nDecime cuál, con ${hint}.`,
  ].join("\n");
}

/** Lo que se va a guardar, un dato por línea y sin recortar nada. */
function summary(title: string, fields: [string, string | null | undefined][], note = ""): string {
  const lines = fields.flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));
  return [`*${title}*`, ...lines, ...(note ? [note] : [])].join("\n");
}

function audit(user: AssistantUser, action: string, entityType: string, entityId: string, what: string, link?: string): Promise<void> {
  return logOperatorAction({ userId: user.id, action, entityType, entityId, description: `Por WhatsApp, ${what}`, link });
}

function text(value: unknown): string | null {
  return (typeof value === "string" || typeof value === "number" ? String(value) : "").trim() || null;
}

/** Con centavos si los hay: `formatArs` redondea, y acá se confirma un importe exacto. */
const pesos = (n: number) => `$${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;
const words = (query: string) => query.split(/\s+/).filter(Boolean);
const same = (a: string | null, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();
const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;
const lower = (sentence: string) => sentence.charAt(0).toLowerCase() + sentence.slice(1);
const dateTime = (at: Date) => `${longDate(at, true)} a las ${arTime(at)}`;
