import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakePrisma, resetFakePrisma } from "@/lib/whatsapp/__tests__/fake-prisma";
import type { WhatsAppInboundMessage } from "@/types/whatsapp";
import type { ReadMessage } from "@/lib/visit-assistant/parse";

vi.mock("@/lib/prisma", () => ({ prisma: fakePrisma }));
vi.mock("@/lib/notifications", () => ({
  logOperatorAction: async () => undefined,
  notifyAdmins: async () => undefined,
  escapeHtml: (s: string) => s,
}));
vi.mock("@/lib/logger", () => {
  const noop = () => undefined;
  return { createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop }) };
});
const readMessage = vi.fn();
vi.mock("@/lib/visit-assistant/parse", () => ({ readMessage: (...args: unknown[]) => readMessage(...args) }));

import { answer, type Reply } from "@/lib/visit-assistant/flow";

const FROM = "5491188880000";
/** Otra persona del equipo, con su propio usuario. Números y correos inventados. */
const OTHER = "59899123456";
/** Jueves 24/12/2026, 10:00 en Argentina. */
const NOW = new Date("2026-12-24T13:00:00Z");

let wamid = 0;
const message = (over: Record<string, unknown>) =>
  ({ id: `wamid.${++wamid}`, from: FROM, timestamp: "1", ...over }) as unknown as WhatsAppInboundMessage;

const read = (over: Partial<ReadMessage>): ReadMessage => ({
  intent: "agendar", isNew: true, client: null, date: null, time: null, notes: null, ...over,
});

async function say(body: string, over: Partial<ReadMessage>, from = FROM): Promise<Reply> {
  readMessage.mockResolvedValueOnce(read(over));
  return (await answer(message({ type: "text", text: { body }, from }), NOW))!;
}

async function tap(reply: Reply, title: string, now = NOW, from = FROM): Promise<Reply> {
  const button = reply.buttons?.find((b) => b.title === title);
  if (!button) throw new Error(`No hay un botón «${title}»: ${reply.buttons?.map((b) => b.title).join(", ")}`);
  const interactive = { type: "button_reply", button_reply: { id: button.id, title } };
  return (await answer(message({ type: "interactive", interactive, from }), now))!;
}

const contact = (id: string, over: Record<string, unknown> = {}) =>
  fakePrisma.contact.create({
    data: {
      id, type: "CLIENT", firstName: "Ezequiel", lastName: "Gómez", company: "Eze Polarizados",
      address: "Mitre 100", city: "Lanús", state: "Buenos Aires", phone: "11 5555-0001", whatsapp: null, ...over,
    },
  });

const notice = (id: string, visitId: string, contactName: string, over: Record<string, unknown> = {}) =>
  fakePrisma.whatsAppAssistantNotice.create({
    data: {
      id, key: `resultado:${id}`, kind: "resultado", userId: "u1", visitId, contactId: "c1", contactName, wamid: `wamid.${id}`,
      status: "SENT", sentAt: new Date("2026-12-24T12:00:00Z"), scheduledFor: new Date("2026-12-24T11:00:00Z"), ...over,
    },
  });

const visits = () => fakePrisma.visit.rows;
const notes = () => fakePrisma.leadActivity.rows.filter((r) => r.type === "NOTE");

beforeEach(async () => {
  resetFakePrisma();
  readMessage.mockReset();
  // Acá se prueban solo las visitas; el asistente del CRM tiene sus pruebas en `crm-assistant`.
  vi.stubEnv("ASSISTANT_CRM", "off");
  vi.stubEnv("ASSISTANT_PHONE_NUMBER_ID", "300000000000003");
  vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", `${FROM}, +598 99 123 456 : Ana@ejemplo.com`);
  await fakePrisma.user.create({ data: { id: "u1", name: "Carlos Arrúa", email: "carlos@kristallfilm.com" } });
  await fakePrisma.user.create({ data: { id: "u2", name: "Ana Ruiz", email: "ana@ejemplo.com" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("cada número con su usuario", () => {
  it("la visita queda a nombre de quien la pide", async () => {
    await contact("c1");
    const confirm = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" }, OTHER);
    await tap(confirm, "Sí, agendar", NOW, OTHER);
    expect(visits()).toHaveLength(1);
    expect(visits()[0]).toMatchObject({ assignedToId: "u2", createdById: "u2" });
  });

  it("no se cruzan los pedidos a medio hacer", async () => {
    await contact("c1");
    const confirm = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    expect((await tap(confirm, "Sí, agendar", NOW, OTHER)).text).toContain("ya no está activo");
    expect(visits()).toHaveLength(0);
    await tap(confirm, "Sí, agendar");
    expect(visits()[0]).toMatchObject({ assignedToId: "u1" });
  });

  it("lo que cuenta uno no queda en la visita de otro, ni citando ni tocando su botón", async () => {
    await contact("c1");
    await fakePrisma.visit.create({ data: { id: "v1", contactId: "c1", assignedToId: "u1", scheduledDate: NOW } });
    await notice("n1", "v1", "Eze Polarizados");
    expect((await say("me fue bien", { intent: "resultado" }, OTHER)).text).toContain("No tengo ninguna visita");
    readMessage.mockResolvedValueOnce(read({ intent: "otro" }));
    await answer(message({ type: "text", text: { body: "bien" }, context: { id: "wamid.n1" }, from: OTHER }), NOW);
    await tap({ text: "", buttons: [{ id: "visita:completar:n1", title: "x" }] }, "x", NOW, OTHER);
    expect(notes()).toHaveLength(0);
    expect(visits()[0]).toMatchObject({ completed: false });
  });

  it("si su usuario no existe lo dice, y no agenda a nombre del de siempre", async () => {
    await contact("c1");
    await fakePrisma.user.delete({ where: { id: "u2" } });
    const reply = await answer(message({ type: "text", text: { body: "hola" }, from: OTHER }), NOW);
    expect(reply!.text).toContain("falta configurar");
    expect(readMessage).not.toHaveBeenCalled();
  });
});

describe("agendar", () => {
  it("el ejemplo de Manuel: pregunta la hora, confirma el contacto y recién ahí agenda", async () => {
    await contact("c1");
    const hour = await say("agendar visita el jueves que viene con Eze Polarizados", { client: "Eze Polarizados", date: "2026-12-31" });
    expect(hour.text).toBe("¿A qué hora, el jueves 31 de diciembre de 2026?");

    const confirm = await say("a las 10", { isNew: false, time: "10:00" });
    expect(confirm.text).toContain("Eze Polarizados (Ezequiel Gómez)");
    expect(confirm.text).toContain("jueves 31 de diciembre de 2026, 10:00");
    expect(visits()).toHaveLength(0);

    const done = await tap(confirm, "Sí, agendar");
    expect(done.text).toContain("Listo, agendé la visita con Eze Polarizados");
    expect(visits()).toHaveLength(1);
    expect(visits()[0]).toMatchObject({ contactId: "c1", assignedToId: "u1", createdById: "u1", completed: false });
    expect(visits()[0].scheduledDate).toEqual(new Date("2026-12-31T13:00:00Z"));
    expect(fakePrisma.leadActivity.rows[0]).toMatchObject({ contactId: "c1", type: "VISIT" });
  });

  it("entre dos contactos pregunta con botones y agenda con el que toca", async () => {
    await contact("c1");
    await contact("c2", { firstName: "Ezequias", lastName: "Paz", city: "Quilmes" });
    const choose = await say("...", { client: "Eze Polarizados", date: "2026-12-31", time: "10:00" });
    expect(choose.buttons).toHaveLength(3);
    expect(choose.buttons!.every((b) => b.title.length <= 20)).toBe(true);
    expect(new Set(choose.buttons!.map((b) => b.title)).size).toBe(3);
    await tap(choose, choose.buttons![1].title);
    expect(visits()).toHaveLength(1);
    expect(visits()[0]).toMatchObject({ contactId: "c2" });
  });

  it("con tres contactos ofrece los tres; con más, pide un dato", async () => {
    for (const id of ["c1", "c2", "c3"]) await contact(id);
    const three = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    expect(three.buttons).toHaveLength(3);
    expect(three.text).toContain("Si no es ninguno");
    await contact("c4");
    const many = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    expect(many.buttons).toBeUndefined();
    expect(many.text).toContain("Hay varios contactos");
  });

  it("sin coincidencias lo dice y no crea nada", async () => {
    const none = await say("...", { client: "Pepe", date: "2026-12-31", time: "10:00" });
    expect(none.text).toContain("No encontré a «Pepe»");
    expect(visits()).toHaveLength(0);
    expect(fakePrisma.contact.rows).toHaveLength(0);
    // Y conserva el día y la hora para cuando mande el nombre bien.
    await contact("c1");
    const next = await say("Eze", { isNew: false, client: "Eze" });
    expect(next.text).toContain("jueves 31 de diciembre de 2026, 10:00");
  });

  it("dos toques en el mismo botón agendan una sola visita", async () => {
    await contact("c1");
    const confirm = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    const replies = await Promise.all([tap(confirm, "Sí, agendar"), tap(confirm, "Sí, agendar")]);
    expect(visits()).toHaveLength(1);
    expect(replies.filter((r) => r.text.startsWith("Listo"))).toHaveLength(1);
  });

  it("un botón de un pedido anterior no agenda", async () => {
    await contact("c1");
    const old = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    await say("...", { client: "Eze", date: "2027-01-05", time: "11:00" });
    expect((await tap(old, "Sí, agendar")).text).toContain("ya no está activo");
    expect(visits()).toHaveLength(0);
  });

  it("cambiar conserva lo que no se cambió; cancelar no agenda", async () => {
    await contact("c1");
    const confirm = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    expect((await tap(confirm, "Cambiar")).text).toContain("Decime qué cambio");
    const again = await say("a las 12", { isNew: false, time: "12:00" });
    expect(again.text).toContain("jueves 31 de diciembre de 2026, 12:00");
    expect((await tap(again, "Cancelar")).text).toBe("Listo, no agendo nada.");
    expect(visits()).toHaveLength(0);
  });

  it("no agenda en el pasado, tampoco si el botón se toca tarde", async () => {
    await contact("c1");
    expect((await say("...", { client: "Eze", date: "2026-12-24", time: "09:00" })).text).toContain("ya pasó");
    const confirm = await say("...", { client: "Eze", date: "2026-12-24", time: "11:00" });
    const late = await tap(confirm, "Sí, agendar", new Date("2026-12-24T14:30:00Z"));
    expect(late.text).toContain("ya pasó");
    expect(visits()).toHaveLength(0);
  });

  it("avisa si ya hay otra visita cerca", async () => {
    await contact("c1");
    await fakePrisma.visit.create({
      data: {
        contactId: "c9", assignedToId: "u1", scheduledDate: new Date("2026-12-31T13:30:00Z"),
        contact: { firstName: "Ana", lastName: "Ruiz", company: null },
      },
    });
    const confirm = await say("...", { client: "Eze", date: "2026-12-31", time: "10:00" });
    expect(confirm.text).toContain("ya tenés una visita con Ana Ruiz a las 10:30");
  });

  it("un contacto compartido se busca por teléfono", async () => {
    await contact("c1");
    const card = { name: { formatted_name: "Otro nombre" }, phones: [{ wa_id: "5491155550001" }] };
    const reply = await answer(message({ type: "contacts", contacts: [card] }), NOW);
    expect(reply!.text).toBe("¿Qué día es la visita?");
  });
});

describe("cómo te fue", () => {
  const past = (id: string) =>
    fakePrisma.visit.create({ data: { id, contactId: "c1", assignedToId: "u1", scheduledDate: new Date("2026-12-24T11:00:00Z") } });

  it("con una sola visita guarda la nota en la ficha y ofrece completarla", async () => {
    await contact("c1");
    await past("v1");
    await notice("n1", "v1", "Eze Polarizados");
    const saved = await say("Bien, quiere 20 m2", { intent: "resultado" });
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ contactId: "c1", userId: "u1", description: "Bien, quiere 20 m2", title: "Resultado de la visita del 24/12/2026 08:00" });
    expect(visits()[0]).toMatchObject({ result: "Bien, quiere 20 m2", completed: false });

    await tap(saved, "Sí, completada");
    expect(visits()[0]).toMatchObject({ completed: true });
    // Ya contestada: un mensaje suelto no se le suma.
    expect((await say("otra cosa", { intent: "resultado" })).text).toContain("No tengo ninguna visita");
  });

  it("con varias pregunta de cuál es, y guarda en la que toca", async () => {
    await contact("c1");
    await contact("c2", { company: "Vidriería Sur" });
    await past("v1");
    await fakePrisma.visit.create({ data: { id: "v2", contactId: "c2", assignedToId: "u1", scheduledDate: NOW } });
    await notice("n1", "v1", "Eze Polarizados");
    await notice("n2", "v2", "Vidriería Sur", { contactId: "c2", sentAt: new Date("2026-12-24T12:30:00Z") });
    const which = await say("no estaba", { intent: "resultado" });
    expect(notes()).toHaveLength(0);
    await tap(which, "1. Vidriería Sur");
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ contactId: "c2", description: "no estaba" });
  });

  it("si cita la pregunta va a esa visita, sin pasar por la IA", async () => {
    await contact("c1");
    await contact("c2");
    await past("v1");
    await notice("n1", "v1", "Eze Polarizados");
    await notice("n2", "v2", "Vidriería Sur", { contactId: "c2" });
    await answer(message({ type: "text", text: { body: "todo ok" }, context: { id: "wamid.n1" } }), NOW);
    expect(readMessage).not.toHaveBeenCalled();
    expect(notes()[0]).toMatchObject({ contactId: "c1", description: "todo ok" });
  });

  it("si la visita se borró, la nota igual queda en la ficha", async () => {
    await contact("c1");
    await notice("n1", "v-borrada", "Eze Polarizados");
    const saved = await say("Bien", { intent: "resultado" });
    expect(notes()).toHaveLength(1);
    expect(saved.buttons).toBeUndefined();
  });
});

describe("lo demás", () => {
  it("una reacción no se contesta y un audio explica qué lee", async () => {
    expect(await answer(message({ type: "reaction", reaction: { message_id: "x", emoji: "👍" } }), NOW)).toBeNull();
    expect((await answer(message({ type: "audio", audio: { id: "1" } }), NOW))!.text).toContain("solo leo texto");
  });

  it("sin el usuario en el CRM lo dice en vez de agendar a nombre de otro", async () => {
    fakePrisma.user.reset();
    expect((await answer(message({ type: "text", text: { body: "hola" } }), NOW))!.text).toContain("falta configurar");
  });
});
