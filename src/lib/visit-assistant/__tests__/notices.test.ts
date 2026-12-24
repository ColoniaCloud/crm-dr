import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakePrisma, resetFakePrisma } from "@/lib/whatsapp/__tests__/fake-prisma";

vi.mock("@/lib/prisma", () => ({ prisma: fakePrisma }));
// Sin el candado de la vuelta: que no se repitan los avisos no puede depender solo de él.
vi.mock("@/lib/lock", () => ({ conArriendo: (_name: string, _ttl: number, work: () => Promise<unknown>) => work() }));
vi.mock("@/lib/logger", () => {
  const noop = () => undefined;
  return { createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop }) };
});
const sendTextMessage = vi.fn();
const sendTemplateMessage = vi.fn();
vi.mock("@/lib/whatsapp/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/whatsapp/client")>();
  return {
    ...real,
    sendTextMessage: (...args: unknown[]) => sendTextMessage(...args),
    sendTemplateMessage: (...args: unknown[]) => sendTemplateMessage(...args),
  };
});

import { WhatsAppApiError } from "@/lib/whatsapp/client";
import { validateNewTemplate } from "@/lib/whatsapp/template-rules";
import { runVisitNotices } from "@/lib/visit-assistant/notices";
import { VISIT_TEMPLATES } from "@/lib/visit-assistant/templates";

const ASSISTANT_ID = "300000000000003";
const MANAGER = "5491188880000";
/** Una hora argentina del jueves 24/12/2026. */
const at = (time: string) => new Date(`2026-12-24T${time}:00-03:00`);

const visit = (id: string, time: string, over: Record<string, unknown> = {}) =>
  fakePrisma.visit.create({
    data: {
      id, contactId: `c-${id}`, assignedToId: "u1", scheduledDate: at(time),
      contact: { firstName: "Ana", lastName: id, company: null, address: "Mitre 100", city: "Lanús", state: null, phone: "11 5555-0001", whatsapp: null },
      ...over,
    },
  });
/** El último mensaje del gerente: abre la ventana de 24 h. */
const wrote = (when: Date) =>
  fakePrisma.whatsAppAssistantMessage.create({ data: { wamid: `in.${when.getTime()}`, from: MANAGER, timestamp: when } });

const texts = () => sendTextMessage.mock.calls.map((c) => String(c[1]));
const templates = () => sendTemplateMessage.mock.calls.map((c) => String(c[1]));

let sent = 0;
const ok = async () => ({ messages: [{ id: `wamid.out.${++sent}` }] });

beforeEach(async () => {
  resetFakePrisma();
  sendTextMessage.mockReset().mockImplementation(ok);
  sendTemplateMessage.mockReset().mockImplementation(ok);
  vi.stubEnv("ASSISTANT_PHONE_NUMBER_ID", ASSISTANT_ID);
  vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", MANAGER);
  await fakePrisma.user.create({ data: { id: "u1", name: "Carlos Arrúa", email: "carlos@kristallfilm.com" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("la agenda de las 9", () => {
  it("lista las visitas pendientes del día, y solo las del gerente", async () => {
    await wrote(at("08:00"));
    await visit("Uno", "15:30");
    await visit("Dos", "10:00");
    await visit("Hecha", "11:00", { completed: true });
    await visit("DeOtro", "12:00", { assignedToId: "u2" });
    await visit("Mañana", "10:00", { scheduledDate: new Date("2026-12-25T10:00:00-03:00") });
    await runVisitNotices(at("09:00"));
    expect(texts()).toEqual(["Buen día, Carlos. Hoy, jueves 24 de diciembre, tenés 2 visitas:\n\n10:00 Ana Dos, Lanús\n15:30 Ana Uno, Lanús"]);
  });

  it("también avisa cuando no hay ninguna, una sola vez al día", async () => {
    await wrote(at("08:00"));
    await runVisitNotices(at("08:55"));
    expect(texts()).toHaveLength(0);
    await runVisitNotices(at("09:00"));
    await runVisitNotices(at("09:05"));
    expect(texts()).toEqual(["Buen día, Carlos. Hoy, jueves 24 de diciembre, no tenés visitas agendadas."]);
  });

  it("si el servidor vuelve a la tarde, ya no la manda", async () => {
    await runVisitNotices(at("15:00"));
    expect(sendTemplateMessage).not.toHaveBeenCalled();
  });
});

describe("antes y después de cada visita", () => {
  beforeEach(() => wrote(at("14:00")));

  it("avisa media hora antes, una vez, y pregunta una hora después", async () => {
    await visit("Uno", "16:00");
    await runVisitNotices(at("15:25"));
    expect(texts()).toHaveLength(0);
    await runVisitNotices(at("15:30"));
    await runVisitNotices(at("15:35"));
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("A las 16:00 tenés la visita con Ana Uno.\nDirección: Mitre 100, Lanús");
    await runVisitNotices(at("16:55"));
    expect(texts()).toHaveLength(1);
    await runVisitNotices(at("17:00"));
    await runVisitNotices(at("17:05"));
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain("¿Cómo te fue en la visita con Ana Uno del jueves 24 de diciembre a las 16:00?");
  });

  it("si la visita se mueve, avisa para el horario nuevo y no para el viejo", async () => {
    await visit("Uno", "16:00");
    await runVisitNotices(at("15:30"));
    await fakePrisma.visit.update({ where: { id: "Uno" }, data: { scheduledDate: at("18:00") } });
    await runVisitNotices(at("17:00"));
    expect(texts()).toHaveLength(1);
    await runVisitNotices(at("17:30"));
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain("A las 18:00");
  });

  it("si se completó o se borró, no manda nada", async () => {
    await visit("Uno", "16:00", { completed: true });
    await visit("Dos", "16:00");
    await fakePrisma.visit.delete({ where: { id: "Dos" } });
    await runVisitNotices(at("15:30"));
    await runVisitNotices(at("17:00"));
    expect(texts()).toHaveLength(0);
  });

  it("no pregunta por visitas viejas ni por las cargadas después de hechas", async () => {
    await visit("Vieja", "10:00");
    await visit("Anotada", "14:00", { createdAt: at("14:30") });
    await runVisitNotices(at("15:00"));
    expect(texts()).toHaveLength(0);
  });

  it("dos vueltas a la vez mandan un solo aviso", async () => {
    await visit("Uno", "16:00");
    await Promise.all([runVisitNotices(at("15:30")), runVisitNotices(at("15:30"))]);
    expect(texts()).toHaveLength(1);
  });
});

describe("a quién le llegan", () => {
  const OTHER = "59899123456";
  beforeEach(async () => {
    vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", `${MANAGER},${OTHER}:ana@ejemplo.com`);
    await fakePrisma.user.create({ data: { id: "u2", name: "Ana Ruiz", email: "ana@ejemplo.com" } });
    await visit("Uno", "10:00");
    await visit("Dos", "11:00", { assignedToId: "u2" });
  });
  const received = () => sendTemplateMessage.mock.calls.map((c) => [c[0], c[3][0].parameters.at(-1).text]);

  it("sumar a alguien al asistente no lo suscribe a los avisos, aunque sea el último que escribió", async () => {
    await fakePrisma.whatsAppAssistantMessage.create({ data: { wamid: "in.x", from: OTHER, timestamp: new Date("2026-12-20T10:00:00Z") } });
    await runVisitNotices(at("09:00"));
    expect(received()).toEqual([[MANAGER, "10:00 Ana Uno, Lanús"]]);
  });

  it("con ASSISTANT_NOTIFY_TO, a cada uno las suyas", async () => {
    vi.stubEnv("ASSISTANT_NOTIFY_TO", `${MANAGER}, ${OTHER}`);
    await runVisitNotices(at("09:00"));
    await runVisitNotices(at("09:05"));
    expect(received()).toEqual([
      [MANAGER, "10:00 Ana Uno, Lanús"],
      [OTHER, "11:00 Ana Dos, Lanús"],
    ]);
    expect(fakePrisma.whatsAppAssistantNotice.rows.map((r) => r.userId)).toEqual(["u1", "u2"]);
  });
});

describe("ventana de 24 h y errores", () => {
  it("con la ventana cerrada usa la plantilla, con las variables en una línea", async () => {
    await wrote(new Date("2026-12-23T08:00:00-03:00"));
    await visit("Uno", "15:30");
    await visit("Dos", "10:00");
    await runVisitNotices(at("09:00"));
    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(sendTemplateMessage).toHaveBeenCalledWith(
      MANAGER,
      "kristall_visitas_del_dia",
      "es_AR",
      [{ type: "body", parameters: ["Carlos", "jueves 24 de diciembre", "10:00 Ana Dos, Lanús; 15:30 Ana Uno, Lanús"].map((text) => ({ type: "text", text })) }],
      ASSISTANT_ID
    );
  });

  it("si Meta dice que la ventana se cerró, cae a la plantilla", async () => {
    await wrote(at("08:00"));
    sendTextMessage.mockRejectedValueOnce(new WhatsAppApiError("Re-engagement", 400, 131047));
    await runVisitNotices(at("09:00"));
    expect(templates()).toEqual(["kristall_dia_sin_visitas"]);
  });

  it("si Meta la rechaza reintenta, hasta tres veces", async () => {
    sendTemplateMessage.mockRejectedValue(new WhatsAppApiError("Plantilla inexistente", 404, 132001));
    for (const t of ["09:00", "09:05", "09:10", "09:15", "09:20"]) await runVisitNotices(at(t));
    expect(sendTemplateMessage).toHaveBeenCalledTimes(3);
  });

  it("si no se sabe si salió, no lo manda de nuevo", async () => {
    sendTemplateMessage.mockRejectedValueOnce(new WhatsAppApiError("timeout", 0));
    await runVisitNotices(at("09:00"));
    await runVisitNotices(at("09:05"));
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1);
    expect(fakePrisma.whatsAppAssistantNotice.rows[0]).toMatchObject({ status: "UNKNOWN" });
  });

  it("sin configurar no hace nada", async () => {
    vi.stubEnv("ASSISTANT_PHONE_NUMBER_ID", "");
    expect(await runVisitNotices(at("09:00"))).toBeNull();
    expect(sendTemplateMessage).not.toHaveBeenCalled();
  });
});

describe("las plantillas", () => {
  it.each(Object.entries(VISIT_TEMPLATES))("%s cumple las reglas de formato de Meta", (_, template) => {
    expect(validateNewTemplate(template)).toBeNull();
  });
});
