import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakePrisma, resetFakePrisma } from "@/lib/whatsapp/__tests__/fake-prisma";
import type { ReadMessage } from "@/lib/visit-assistant/parse";
import type { WhatsAppInboundMessage } from "@/types/whatsapp";

/**
 * La conversación completa con el asistente del CRM, desde el mensaje hasta la
 * base. Lo único simulado es la IA (qué herramienta elige) y la base.
 */

vi.mock("@/lib/prisma", () => ({ prisma: fakePrisma }));
const logOperatorAction = vi.fn();
vi.mock("@/lib/notifications", () => ({
  logOperatorAction: (...args: unknown[]) => logOperatorAction(...args),
  ensurePaymentAuditTable: async () => undefined,
  notifyAdmins: async () => undefined,
  escapeHtml: (s: string) => s,
}));
const RATE = 1000;
const getUsdRate = vi.fn();
vi.mock("@/lib/exchange-rate", () => ({ getUsdRate: () => getUsdRate(), getRecentRates: async () => [RATE] }));
vi.mock("@/lib/usd-price-migration", () => ({ ensureUsdPrices: async () => undefined }));
vi.mock("@/lib/push", () => ({ createNotifications: async () => undefined }));
vi.mock("@/lib/logger", () => {
  const noop = () => undefined;
  return { createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop }) };
});
const readMessage = vi.fn();
vi.mock("@/lib/visit-assistant/parse", () => ({ readMessage: (...args: unknown[]) => readMessage(...args) }));
const createMessage = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: (...args: unknown[]) => createMessage(...args) };
  },
}));

import { answer, type Reply } from "@/lib/visit-assistant/flow";

/** Números, nombres y correos inventados. */
const ADMIN = "5491188880000";
const OPERATOR = "59899123456";
/** Viernes 25/12/2026, 10:00 en Argentina. */
const NOW = new Date("2026-12-25T13:00:00Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let wamid = 0;
const message = (over: Record<string, unknown>) =>
  ({ id: `wamid.${++wamid}`, from: ADMIN, timestamp: "1", ...over }) as unknown as WhatsAppInboundMessage;

type Tool = [name: string, input: Record<string, unknown>];

/** La IA contesta usando estas herramientas. */
const aiUses = (...tools: Tool[]) =>
  createMessage.mockResolvedValueOnce({
    stop_reason: "tool_use",
    content: tools.map(([name, input], i) => ({ type: "tool_use", id: `t${i}`, name, input: { message: "¡Listo, guardado!", ...input } })),
  });

const read = (over: Partial<ReadMessage> = {}): ReadMessage => ({
  intent: "otro", isNew: true, client: null, date: null, time: null, notes: null, ...over,
});

async function write(body: string, from = ADMIN, now = NOW, over: Partial<ReadMessage> = {}): Promise<Reply> {
  readMessage.mockResolvedValueOnce(read(over));
  return (await answer(message({ type: "text", text: { body }, from }), now))!;
}

/** Escribe algo y la IA elige esa herramienta. */
async function ask(tool: string, input: Record<string, unknown>, from = ADMIN): Promise<Reply> {
  aiUses([tool, input]);
  return write("...", from);
}

async function tap(reply: Reply, title: string, from = ADMIN, now = NOW): Promise<Reply> {
  const button = reply.buttons?.find((b) => b.title === title);
  if (!button) throw new Error(`No hay un botón «${title}»: ${reply.text}`);
  const interactive = { type: "button_reply", button_reply: { id: button.id, title } };
  return (await answer(message({ type: "interactive", interactive, from }), now))!;
}

const YES = "Sí, guardar";
const EZE = { id: "c1", leadNumber: 12, type: "CLIENT", firstName: "Ezequiel", lastName: "Gómez", company: "Eze Polarizados", city: "Lanús", state: null, phone: "11 5555-0001", whatsapp: null, email: null };

const contact = (over: Record<string, unknown> = {}) => fakePrisma.contact.create({ data: { ...EZE, ...over } });
const sale = (number: number, total: number, over: Record<string, unknown> = {}) =>
  fakePrisma.sale.create({ data: { id: `s${number}`, number, total, contactId: "c1", contact: EZE, ...over } });
const product = (id: string, name: string, sku: string, stock: number, over: Record<string, unknown> = {}) =>
  fakePrisma.product.create({ data: { id, name, sku, stock, listPriceUsd: 100, promoPriceUsd: null, ...over } });

const payments = () => fakePrisma.payment.rows;
/** Todo lo que un cambio podría escribir. */
const written = () =>
  [payments(), fakePrisma.stockMovement.rows, fakePrisma.call.rows, fakePrisma.crmTask.rows, fakePrisma.visit.rows].flat();

const PAYMENT = { sale_search: "Eze", amount: 50000, method: "TRANSFER" };

beforeEach(async () => {
  resetFakePrisma();
  readMessage.mockReset();
  createMessage.mockReset();
  logOperatorAction.mockClear();
  getUsdRate.mockReset();
  getUsdRate.mockResolvedValue({ venta: RATE });
  vi.stubEnv("ANTHROPIC_API_KEY", "clave-de-prueba");
  vi.stubEnv("NEXTAUTH_URL", "https://crm.ejemplo.com");
  vi.stubEnv("ASSISTANT_PHONE_NUMBER_ID", "300000000000003");
  vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", `${ADMIN}:beto@ejemplo.com,${OPERATOR}:ana@ejemplo.com`);
  await fakePrisma.user.create({ data: { id: "u1", name: "Beto Paz", email: "beto@ejemplo.com", role: "ADMIN" } });
  await fakePrisma.user.create({ data: { id: "u2", name: "Ana Ruiz", email: "ana@ejemplo.com", role: "OPERATOR" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("consultar", () => {
  it("contesta con texto de WhatsApp, sin botones", async () => {
    await sale(12, 80000, { payments: [{ amount: 30000 }] });
    const reply = await ask("list_pending_balances", { message: "Estos son los **saldos**:" });
    expect(reply.buttons).toBeUndefined();
    expect(reply.text).toContain("Estos son los *saldos*:");
    expect(reply.text).toContain("• *#12* · Empresa / Cliente: Eze Polarizados · Saldo pendiente: $50.000,00");
  });

  it("cada uno ve lo que su rol le permite", async () => {
    await sale(12, 80000, { payments: [] });
    const reply = await ask("list_pending_balances", { message: "" }, OPERATOR);
    expect(reply.text).toContain("Solo ADMIN/SUPERADMIN");
    expect(reply.text).not.toContain("80.000");
  });

  it("una sección del CRM va como enlace", async () => {
    expect((await ask("navigate_section", { path: "/sales", message: "Acá están las ventas." })).text).toBe(
      "Acá están las ventas.\n\nhttps://crm.ejemplo.com/sales"
    );
  });

  it("se acuerda de lo último que hablaron, por separado con cada uno", async () => {
    await ask("answer_only", { message: "Tenés 3 llamadas." });
    aiUses(["answer_only", { message: "Mañana, 2." }]);
    await write("¿y mañana?");
    const sent = createMessage.mock.calls[1][0].messages.map((m: { content: string }) => m.content);
    expect(sent).toEqual(["...", "Tenés 3 llamadas.", "¿y mañana?"]);

    await ask("answer_only", { message: "Hola" }, OPERATOR);
    expect(createMessage.mock.calls[2][0].messages).toHaveLength(1);
  });

  it("no ofrece lo que necesita un archivo", async () => {
    await ask("answer_only", { message: "Hola" });
    const names = createMessage.mock.calls[0][0].tools.map((t: { name: string }) => t.name);
    expect(names).toContain("register_payment");
    expect(names).not.toContain("import_contacts_csv");
    expect(names).not.toContain("export_activity_csv");
  });
});

describe("nada se guarda sin el botón", () => {
  beforeEach(async () => {
    await contact();
    await contact({ id: "l1", leadNumber: 7, type: "LEAD", firstName: "Lara", lastName: "Sosa", company: null, phone: null });
    await product("p1", "Klass 20", "KL-20", 10);
    await sale(12, 80000);
    await fakePrisma.warrantyClaim.create({ data: { id: "r1", reporterName: "Rita", installation: { installationCode: "INST-1" } } });
  });

  const cases: Tool[] = [
    ["create_contact", { contact_type: "LEAD", firstName: "Juan", lastName: "Pérez" }],
    ["copy_lead_to_installer", { lead_search: "Lara" }],
    ["convert_lead_to_client", { lead_search: "Lara" }],
    ["create_product", { name: "Klass 5", price: 100, category: "AUTOMOTIVE" }],
    ["update_stock", { product_search: "Klass", quantity: -2 }],
    ["update_warranty_claim", { claim_search: "INST-1", status: "RESOLVED" }],
    ["register_payment", PAYMENT],
    ["create_quote", { contact_search: "Eze", items: [{ product_search: "Klass", quantity: 2 }] }],
    ["schedule_call", { contact_search: "Eze", scheduled_date: "2026-12-28T10:00:00" }],
    ["create_task", { title: "Mandar el catálogo" }],
  ];

  it.each(cases)("%s: lo muestra, no lo hace, y con el Sí lo hace una vez", async (tool, input) => {
    const tables = () => JSON.stringify(Object.entries(fakePrisma).filter(([name]) => !name.startsWith("whatsAppAssistant")));
    const before = tables();
    const confirm = await ask(tool, input);
    expect(confirm.buttons?.map((b) => b.title)).toEqual([YES, "No guardar"]);
    // El "¡Listo, guardado!" que escribió la IA no se muestra.
    expect(confirm.text).not.toContain("guardado");
    expect(tables()).toBe(before);
    expect(logOperatorAction).not.toHaveBeenCalled();

    expect((await tap(confirm, YES)).text).toMatch(/^Listo/);
    const after = tables();
    expect(after).not.toBe(before);
    expect(logOperatorAction).toHaveBeenCalledTimes(1);
    expect(logOperatorAction.mock.calls[0][0]).toMatchObject({ userId: "u1" });

    expect((await tap(confirm, YES)).text).toContain("ya no está activo");
    expect(tables()).toBe(after);
  });

  it("una herramienta que no está en ninguna lista tampoco se ejecuta", async () => {
    const reply = await ask("borrar_todo", {});
    expect(reply.buttons).toBeUndefined();
    expect(reply.text).toContain("Hacelo desde el CRM");
  });

  it("dos toques a la vez guardan un solo pago", async () => {
    const confirm = await ask("register_payment", PAYMENT);
    const replies = await Promise.all([tap(confirm, YES), tap(confirm, YES)]);
    expect(payments()).toHaveLength(1);
    expect(replies.filter((r) => r.text.startsWith("Listo"))).toHaveLength(1);
  });

  it("el botón de otra persona no hace nada, y el del dueño sigue sirviendo", async () => {
    const confirm = await ask("register_payment", PAYMENT);
    expect((await tap(confirm, YES, OPERATOR)).text).toContain("ya no está activo");
    expect(payments()).toHaveLength(0);
    await tap(confirm, YES);
    expect(payments()).toHaveLength(1);
  });

  it("un pedido nuevo deja sin efecto el botón anterior", async () => {
    const old = await ask("register_payment", PAYMENT);
    const current = await ask("register_payment", { ...PAYMENT, amount: 60000 });
    expect((await tap(old, YES)).text).toContain("ya no está activo");
    await tap(current, YES);
    expect(payments()).toHaveLength(1);
    expect(Number(payments()[0].amount)).toBe(60000);
  });

  it("vence en una hora", async () => {
    const confirm = await ask("register_payment", PAYMENT);
    expect((await tap(confirm, YES, ADMIN, later(61))).text).toContain("ya no está activo");
    expect(payments()).toHaveLength(0);
  });

  it("«No guardar», y también escribir que no, lo descartan", async () => {
    const first = await ask("register_payment", PAYMENT);
    expect((await tap(first, "No guardar")).text).toBe("Listo, no guardo nada.");
    const second = await ask("register_payment", PAYMENT);
    expect((await write("no, dejalo", ADMIN, NOW, { intent: "cancelar" })).text).toBe("Listo, no guardo nada.");
    await tap(first, YES);
    await tap(second, YES);
    expect(payments()).toHaveLength(0);
  });

  it("un «sí» escrito no guarda: vuelve a mostrar los botones, sin consultar a la IA", async () => {
    const confirm = await ask("register_payment", PAYMENT);
    readMessage.mockClear();
    const again = (await answer(message({ type: "text", text: { body: "Sí" } }), NOW))!;
    expect(payments()).toHaveLength(0);
    expect(again.buttons).toEqual(confirm.buttons);
    expect(readMessage).not.toHaveBeenCalled();
    await tap(again, YES);
    expect(payments()).toHaveLength(1);
  });

  it("si le sacaron el rol antes del toque, no guarda", async () => {
    const confirm = await ask("register_payment", PAYMENT);
    await fakePrisma.user.update({ where: { id: "u1" }, data: { role: "OPERATOR" } });
    expect((await tap(confirm, YES)).text).toContain("no tiene permiso");
    expect(payments()).toHaveLength(0);
  });

  it("si el número pasó a otro usuario, el botón no vale", async () => {
    const confirm = await ask("create_task", { title: "Llamar" });
    vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", `${ADMIN}:ana@ejemplo.com`);
    expect((await tap(confirm, YES)).text).toContain("ya no está activo");
    expect(written()).toHaveLength(0);
  });

  it("un operador no puede ni pedir lo que es de administradores", async () => {
    for (const [tool, input] of cases.filter(([t]) => /product|stock|warranty|payment|quote/.test(t))) {
      const reply = await ask(tool, input, OPERATOR);
      expect(reply.buttons).toBeUndefined();
      expect(reply.text).toContain("no tiene permiso");
    }
  });

  it("si pide dos cosas, propone la primera y lo aclara", async () => {
    aiUses(["register_payment", PAYMENT], ["update_stock", { product_search: "Klass", quantity: -2 }]);
    const confirm = await write("...");
    expect(confirm.text).toContain("Registrar un pago");
    expect(confirm.text).toContain("Vamos de a un cambio");
    await tap(confirm, YES);
    expect(payments()).toHaveLength(1);
    expect(fakePrisma.stockMovement.rows).toHaveLength(0);
  });

  it("si no entra entero en un mensaje con botones, no lo ofrece recortado", async () => {
    const reply = await ask("create_task", { title: "x".repeat(1200) });
    expect(reply.buttons).toBeUndefined();
    expect(reply.text).toContain("demasiado largo");
  });

  it("si falla al guardar no dice ni que sí ni que no", async () => {
    const confirm = await ask("create_task", { title: "Llamar" });
    const create = vi.spyOn(fakePrisma.crmTask, "create").mockRejectedValueOnce(new Error("base caída"));
    expect((await tap(confirm, YES)).text).toContain("no sé si quedó");
    create.mockRestore();
  });
});

describe("se confirma el registro exacto", () => {
  it("el pago muestra venta, monto con centavos y saldo", async () => {
    await sale(12, 80000);
    const { text } = await ask("register_payment", { ...PAYMENT, amount: 50000.5 });
    expect(text).toContain("Venta: #12 · Eze Polarizados");
    expect(text).toContain("Monto: $50.000,5 en pesos");
    expect(text).toContain("Saldo de la venta: $80.000 → $29.999,5");
  });

  it("con dos ventas con saldo pregunta cuál; las saldadas y anuladas no cuentan", async () => {
    await sale(12, 80000);
    await sale(13, 20000);
    await sale(14, 5000);
    await fakePrisma.payment.create({ data: { saleId: "s14", amount: 5000 } });
    await sale(15, 9000, { status: "CANCELLED" });
    const reply = await ask("register_payment", { ...PAYMENT, amount: 1000 });
    expect(reply.buttons).toBeUndefined();
    expect(reply.text).toContain("#12");
    expect(reply.text).toContain("#13");
    expect(reply.text).not.toContain("#14");
    expect(reply.text).not.toContain("#15");
    expect((await ask("register_payment", { ...PAYMENT, sale_search: "venta #13", amount: 1000 })).text).toContain("#13 · Eze");
  });

  it("no cobra de más, ni sobre una venta anulada o saldada", async () => {
    await sale(12, 80000);
    await sale(15, 9000, { status: "CANCELLED" });
    expect((await ask("register_payment", { ...PAYMENT, amount: 90000 })).text).toContain("no se puede cobrar de más");
    expect((await ask("register_payment", { ...PAYMENT, sale_search: "15" })).text).toContain("está anulada");
    // Y si entra otro pago entre que se lo mostré y el toque, lo frena el registro.
    const confirm = await ask("register_payment", PAYMENT);
    await fakePrisma.payment.create({ data: { saleId: "s12", amount: 80000 } });
    expect((await tap(confirm, YES)).text).toContain("ya está saldada");
    expect(payments()).toHaveLength(1);
  });

  it("con dos productos parecidos pregunta; con el nombre o el SKU exacto, no", async () => {
    await product("p1", "Klass 20", "KL-20", 10);
    await product("p2", "Klass 20 Plus", "KL-20P", 4);
    expect((await ask("update_stock", { product_search: "Klass", quantity: 1 })).text).toContain("SKU KL-20P");
    const confirm = await ask("update_stock", { product_search: "klass 20", quantity: 5 });
    expect(confirm.text).toContain("Stock: 10 → 15");
    await tap(confirm, YES);
    expect(fakePrisma.product.rows.map((p) => p.stock)).toEqual([15, 4]);
    expect(fakePrisma.stockMovement.rows[0]).toMatchObject({ productId: "p1", type: "ENTRADA", quantity: 5, stockBefore: 10, stockAfter: 15, userId: "u1" });
  });

  it("si el stock se movió antes del toque, no lo pisa", async () => {
    await product("p1", "Klass 20", "KL-20", 10);
    const confirm = await ask("update_stock", { product_search: "Klass", quantity: 5 });
    await fakePrisma.product.update({ where: { id: "p1" }, data: { stock: 3 } });
    expect((await tap(confirm, YES)).text).toContain("no guardé nada");
    expect(fakePrisma.product.rows[0].stock).toBe(3);
    expect(fakePrisma.stockMovement.rows).toHaveLength(0);
  });

  it("no deja el stock en negativo", async () => {
    await product("p1", "Klass 20", "KL-20", 1);
    expect((await ask("update_stock", { product_search: "Klass", quantity: -5 })).text).toContain("No alcanza el stock");
  });

  it("con dos contactos iguales los distingue por su código", async () => {
    await contact();
    await contact({ id: "c2", leadNumber: 40 });
    const { text, buttons } = await ask("schedule_call", { contact_search: "Eze Polarizados", scheduled_date: "2026-12-28T10:00:00" });
    expect(buttons).toBeUndefined();
    expect(text).toContain("C-0012");
    expect(text).toContain("C-0040");
    expect((await ask("schedule_call", { contact_search: "C-0040", scheduled_date: "2026-12-28T10:00:00" })).buttons).toHaveLength(2);
  });

  it("la hora sin zona es la argentina", async () => {
    await contact();
    const confirm = await ask("schedule_call", { contact_search: "Eze", scheduled_date: "2026-12-28T10:00:00" });
    expect(confirm.text).toContain("lunes 28 de diciembre de 2026 a las 10:00");
    await tap(confirm, YES);
    expect(fakePrisma.call.rows[0]).toMatchObject({ contactId: "c1", assignedToId: "u1", scheduledAt: new Date("2026-12-28T13:00:00Z") });
  });

  it("un reclamo que alguien tocó mientras tanto no se pisa", async () => {
    await fakePrisma.warrantyClaim.create({ data: { id: "r1", reporterName: "Rita", installation: { installationCode: "INST-1" } } });
    const confirm = await ask("update_warranty_claim", { claim_search: "Rita", status: "REJECTED" });
    expect(confirm.text).toContain("Estado: Abierto → Rechazado");
    expect(confirm.text).toContain("no se le avisa al cliente");
    await fakePrisma.warrantyClaim.update({ where: { id: "r1" }, data: { status: "RESOLVED", updatedAt: new Date(1) } });
    expect((await tap(confirm, YES)).text).toContain("no guardé nada");
    expect(fakePrisma.warrantyClaim.rows[0]).toMatchObject({ status: "RESOLVED" });
  });

  it("solo un administrador le pone una tarea a otra persona", async () => {
    expect((await ask("create_task", { title: "Llamar", assignee_search: "Beto" }, OPERATOR)).text).toContain("Solo los administradores");
    const confirm = await ask("create_task", { title: "Llamar", assignee_search: "Ana", due_date: "2026-12-28" });
    expect(confirm.text).toContain("Asignada a: Ana Ruiz (le llega un aviso)");
    expect(confirm.text).toContain("Para: lunes 28 de diciembre de 2026");
    await tap(confirm, YES);
    expect(fakePrisma.crmTask.rows[0]).toMatchObject({ userId: "u2", assignedById: "u1", dueDate: new Date("2026-12-28T03:00:00Z") });
  });
});

describe("presupuestos", () => {
  const PLATA = { id: "t1", code: "PLATA", name: "Plata", type: "PERCENTAGE", value: 10, level: 1, active: true };
  const quotes = () => fakePrisma.quote.rows;
  const ofEze = (...items: Record<string, unknown>[]) => ({ contact_search: "Eze", items });

  beforeEach(async () => {
    await contact();
    await product("p1", "Klass 20", "KL-20", 10);
    await product("p2", "Keram 5", "KE-5", 1, { listPriceUsd: 200, promoPriceUsd: 150 });
  });

  it("pone el precio en pesos, el promocional y el total, y guarda eso mismo", async () => {
    const confirm = await ask("create_quote", {
      ...ofEze({ product_search: "klass", quantity: 3 }, { product_search: "KE-5", quantity: 2 }),
      valid_until: "2027-01-15", notes: "Entrega en Lanús",
    });
    expect(confirm.text).toContain("Para: Eze Polarizados (Ezequiel Gómez)");
    expect(confirm.text).toContain("• 3 × Klass 20: $100.000 c/u = $300.000");
    expect(confirm.text).toContain("• 2 × Keram 5: $150.000 c/u = $300.000");
    expect(confirm.text).toContain("Total: $600.000, IVA incluido");
    expect(confirm.text).toContain("Dólar: $1.000");
    expect(confirm.text).toContain("Vale hasta: viernes 15 de enero de 2027");
    expect(confirm.text).toContain("no alcanza el stock: Keram 5 (quedan 1)");
    expect(quotes()).toHaveLength(0);

    const done = await tap(confirm, YES);
    expect(done.text).toContain("presupuesto #101 para Eze Polarizados por $600.000");
    expect(done.text).toContain(`https://crm.ejemplo.com/quotes/${quotes()[0].id}`);
    expect(quotes()[0]).toMatchObject({
      contactId: "c1", userId: "u1", status: "DRAFT", total: 600000, exchangeRate: RATE, requiresFactura: false, notes: "Entrega en Lanús",
    });
    expect((quotes()[0].items as { create: unknown[] }).create).toHaveLength(2);
  });

  it("aplica el escalafón del cliente y el descuento que se pidió", async () => {
    await fakePrisma.contact.update({ where: { id: "c1" }, data: { discountTag: PLATA } });
    const confirm = await ask("create_quote", ofEze({ product_search: "Klass", quantity: 2, discount_percent: 50 }));
    // 200.000 − 50% = 100.000, y de eso el 10% del escalafón.
    expect(confirm.text).toContain("$100.000 c/u − 50% = $100.000");
    expect(confirm.text).toContain("Descuento: $10.000 · Escalafón Plata (10%)");
    expect(confirm.text).toContain("Total: $90.000");
    await tap(confirm, YES);
    expect(quotes()[0]).toMatchObject({ subtotal: 100000, tagDiscount: 10000, total: 90000 });
  });

  it("pregunta junto todo lo que no está claro", async () => {
    await product("p3", "Klass 35", "KL-35", 4);
    const { text, buttons } = await ask("create_quote", {
      contact_search: "Pepe", items: [{ product_search: "Klass", quantity: 1 }, { product_search: "Zafiro", quantity: 1 }],
    });
    expect(buttons).toBeUndefined();
    expect(text).toContain("No encontré ningún contacto con «Pepe»");
    expect(text).toContain("SKU KL-35");
    expect(text).toContain("No encontré ningún producto activo con «Zafiro»");
  });

  it("sin precio, sin dólar o con una cantidad rara no lo ofrece", async () => {
    await product("p4", "Nuevo", "NU-1", 5, { listPriceUsd: null });
    expect((await ask("create_quote", ofEze({ product_search: "Nuevo", quantity: 1 }))).text).toContain("no tiene precio cargado");
    expect((await ask("create_quote", ofEze({ product_search: "Klass", quantity: 1.5 }))).text).toContain("número entero");
    expect((await ask("create_quote", ofEze())).text).toContain("¿Qué productos lleva");
    getUsdRate.mockResolvedValue(null);
    expect((await ask("create_quote", ofEze({ product_search: "Klass", quantity: 1 }))).text).toContain("cotización del dólar");
  });

  it("guarda los precios que se confirmaron, aunque se mueva el dólar", async () => {
    const confirm = await ask("create_quote", ofEze({ product_search: "Klass", quantity: 1 }));
    getUsdRate.mockResolvedValue({ venta: 2000 });
    await tap(confirm, YES);
    expect(quotes()[0]).toMatchObject({ total: 100000, exchangeRate: RATE });
  });

  it("si cambió el descuento del cliente o el producto ya no está, no guarda", async () => {
    const first = await ask("create_quote", ofEze({ product_search: "Klass", quantity: 1 }));
    await fakePrisma.contact.update({ where: { id: "c1" }, data: { discountTag: PLATA } });
    expect((await tap(first, YES)).text).toContain("no guardé nada");
    const second = await ask("create_quote", ofEze({ product_search: "Klass", quantity: 1 }));
    await fakePrisma.product.update({ where: { id: "p1" }, data: { active: false } });
    expect((await tap(second, YES)).text).toContain("ya no está activo");
    expect(quotes()).toHaveLength(0);
  });
});

describe("varios pasos en un mensaje", () => {
  it("consulta, usa lo que volvió y recién ahí contesta", async () => {
    await contact();
    await sale(12, 80000, { payments: [] });
    aiUses(["search_contacts", { contact_type: "ALL", search: "Eze", seguir: true }]);
    aiUses(["list_pending_balances", { seguir: true }]);
    aiUses(["answer_only", { message: "Eze debe $80.000 y está en Lanús." }]);
    const reply = await write("¿cuánto me debe Eze y dónde está?");
    expect(reply.text).toBe("Eze debe $80.000 y está en Lanús.");

    expect(createMessage).toHaveBeenCalledTimes(3);
    const sent = createMessage.mock.calls[2][0].messages;
    expect(sent).toHaveLength(5);
    expect(sent[1]).toMatchObject({ role: "assistant", content: [{ type: "tool_use", name: "search_contacts" }] });
    expect(sent[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t0" });
    expect(sent[2].content[0].content).toContain("Eze Polarizados");
    expect(sent[4].content[0].content).toContain("$80.000");
  });

  it("puede terminar en un cambio, que igual espera el botón", async () => {
    await contact();
    await sale(12, 80000, { payments: [] });
    aiUses(["search_sales", { search: "Eze", seguir: true }]);
    aiUses(["register_payment", { ...PAYMENT, sale_search: "12" }]);
    const confirm = await write("...");
    expect(payments()).toHaveLength(0);
    await tap(confirm, YES);
    expect(payments()).toHaveLength(1);
  });

  it("si usa dos herramientas a la vez, cada una tiene su resultado", async () => {
    aiUses(["search_contacts", { contact_type: "ALL", search: "x", seguir: true }], ["search_quotes", { seguir: true }]);
    aiUses(["answer_only", { message: "Nada." }]);
    await write("...");
    const results = createMessage.mock.calls[1][0].messages[2].content;
    expect(results.map((r: { tool_use_id: string }) => r.tool_use_id)).toEqual(["t0", "t1"]);
    expect(results[1].content).toContain("No se ejecutó");
  });

  it("no da vueltas sin fin: a los cuatro pasos muestra lo último", async () => {
    await contact();
    for (let i = 0; i < 6; i++) aiUses(["search_contacts", { contact_type: "ALL", search: "Eze", message: "Esto encontré:", seguir: true }]);
    expect((await write("...")).text).toContain("Eze Polarizados");
    expect(createMessage).toHaveBeenCalledTimes(5);
  });
});

describe("junto con las visitas", () => {
  it("una visita que la primera lectura no vio va por el camino de siempre", async () => {
    await contact();
    const confirm = await ask("schedule_visit", { contact_search: "Eze", scheduled_date: "2026-12-31T10:00:00" });
    expect(confirm.buttons?.map((b) => b.title)).toEqual(["Sí, agendar", "Cambiar", "Cancelar"]);
    expect(fakePrisma.visit.rows).toHaveLength(0);
    await tap(confirm, "Sí, agendar");
    expect(fakePrisma.visit.rows[0]).toMatchObject({ contactId: "c1", assignedToId: "u1", scheduledDate: new Date("2026-12-31T13:00:00Z") });
  });

  it("preguntar otra cosa no pierde la visita a medio agendar", async () => {
    await contact();
    const visit = { intent: "agendar", client: "Eze", date: "2026-12-31" } as const;
    expect((await write("...", ADMIN, NOW, visit)).text).toContain("¿A qué hora");
    await ask("answer_only", { message: "Quedan 10." });
    const confirm = await write("a las 10", ADMIN, NOW, { intent: "agendar", isNew: false, time: "10:00" });
    expect(confirm.text).toContain("Eze Polarizados");
    expect(confirm.buttons?.[0].title).toBe("Sí, agendar");
  });

  it("agendar una visita no pasa por el asistente del CRM", async () => {
    await contact();
    await write("...", ADMIN, NOW, { intent: "agendar", client: "Eze", date: "2026-12-31", time: "10:00" });
    expect(createMessage).not.toHaveBeenCalled();
  });
});

describe("apagado con ASSISTANT_CRM=off", () => {
  it("quedan solo las visitas, y un botón de antes no guarda", async () => {
    await sale(12, 80000);
    const confirm = await ask("register_payment", PAYMENT);
    createMessage.mockClear();
    vi.stubEnv("ASSISTANT_CRM", "off");
    expect((await write("¿cuánto me debe Eze?")).text).toMatch(/^Puedo agendarte visitas/);
    expect((await tap(confirm, YES)).text).toMatch(/^Puedo agendarte visitas/);
    expect(createMessage).not.toHaveBeenCalled();
    expect(payments()).toHaveLength(0);
  });
});
