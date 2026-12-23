import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WhatsAppWebhookPayload } from "@/types/whatsapp";
import { fakePrisma, resetFakePrisma } from "./fake-prisma";
import { WABA_ID } from "./payloads";

vi.mock("@/lib/prisma", () => ({ prisma: fakePrisma }));
vi.mock("@/lib/notifications", () => ({ notifyAdmins: async () => undefined, escapeHtml: (s: string) => s }));
vi.mock("@/lib/logger", () => {
  const noop = () => undefined;
  return { createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop }) };
});

const sendTextMessage = vi.fn();
vi.mock("@/lib/whatsapp/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/whatsapp/client")>();
  return { ...real, sendTextMessage: (...args: unknown[]) => sendTextMessage(...args) };
});

import { ASSISTANT_ACK_TEXT, isAssistantPeer } from "@/lib/whatsapp/assistant";
import { processWhatsAppWebhook } from "@/lib/whatsapp/webhook-processor";

// Números e ids inventados.
const ASSISTANT_ID = "300000000000003"; // el número del asistente (WPP Nati)
const OTHER_LINE_ID = "100000000000001"; // otra línea (WPP Carlos)
const ASSISTANT_DISPLAY = "5491177770000";
const MANAGER_FROM = "5491188880000"; // como llega en messages[].from
const MANAGER_RECIPIENT = "541188880000"; // como llega en statuses[].recipient_id
const CUSTOMER_FROM = "5491166660000";

const wrap = (value: unknown): WhatsAppWebhookPayload => ({
  object: "whatsapp_business_account",
  entry: [{ id: WABA_ID, changes: [{ field: "messages", value }] }],
});

const inbound = (o: { to?: string; from?: string; wamid?: string } = {}) =>
  wrap({
    messaging_product: "whatsapp",
    metadata: { display_phone_number: ASSISTANT_DISPLAY, phone_number_id: o.to ?? ASSISTANT_ID },
    contacts: [{ wa_id: o.from ?? MANAGER_FROM, profile: { name: "Alguien" } }],
    messages: [
      {
        id: o.wamid ?? "wamid.MGR_1",
        from: o.from ?? MANAGER_FROM,
        timestamp: "1766500000",
        type: "text",
        text: { body: "Visita con Juan el jueves a las 10" },
      },
    ],
  });

const statusOfReply = (recipient = MANAGER_RECIPIENT) =>
  wrap({
    messaging_product: "whatsapp",
    metadata: { display_phone_number: ASSISTANT_DISPLAY, phone_number_id: ASSISTANT_ID },
    statuses: [{ id: "wamid.REPLY_1", status: "delivered", timestamp: "1766500005", recipient_id: recipient }],
  });

const assistantRows = () => fakePrisma.whatsAppAssistantMessage.rows;
const inboxRows = () => fakePrisma.whatsAppCloudMessage.rows;

beforeEach(() => {
  resetFakePrisma();
  sendTextMessage.mockReset();
  sendTextMessage.mockResolvedValue({ messaging_product: "whatsapp", contacts: [], messages: [{ id: "wamid.REPLY_1" }] });
  vi.stubEnv("ASSISTANT_PHONE_NUMBER_ID", ASSISTANT_ID);
  vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", MANAGER_FROM);
});

afterEach(() => vi.unstubAllEnvs());

describe("quién le habla al asistente", () => {
  it("el gerente al número del asistente → asistente", async () => {
    await processWhatsAppWebhook(inbound());

    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(sendTextMessage).toHaveBeenCalledWith(MANAGER_FROM, ASSISTANT_ACK_TEXT, ASSISTANT_ID);
    expect(assistantRows()).toHaveLength(1);
    expect(assistantRows()[0]).toMatchObject({
      wamid: "wamid.MGR_1",
      from: MANAGER_FROM,
      phoneNumberId: ASSISTANT_ID,
      replyWamid: "wamid.REPLY_1",
    });
    // No es un cliente: ni conversación, ni perfil, ni ficha.
    expect(inboxRows()).toHaveLength(0);
    expect(fakePrisma.whatsAppCloudContact.rows).toHaveLength(0);
    expect(fakePrisma.contact.rows).toHaveLength(0);
  });

  it("un cliente al número del asistente → camino de siempre", async () => {
    await processWhatsAppWebhook(inbound({ from: CUSTOMER_FROM, wamid: "wamid.CUST_1" }));

    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(assistantRows()).toHaveLength(0);
    expect(inboxRows()).toHaveLength(1);
    expect(inboxRows()[0]).toMatchObject({ wamid: "wamid.CUST_1", direction: "inbound", from: CUSTOMER_FROM });
  });

  it("el gerente a otra línea → camino de siempre", async () => {
    await processWhatsAppWebhook(inbound({ to: OTHER_LINE_ID, wamid: "wamid.MGR_OTHER" }));

    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(assistantRows()).toHaveLength(0);
    expect(inboxRows()).toHaveLength(1);
    expect(inboxRows()[0]).toMatchObject({ wamid: "wamid.MGR_OTHER", phoneNumberId: OTHER_LINE_ID });
  });

  it("sin configurar, el asistente está apagado y todo sigue igual", async () => {
    vi.stubEnv("ASSISTANT_PHONE_NUMBER_ID", "");
    await processWhatsAppWebhook(inbound());

    expect(sendTextMessage).not.toHaveBeenCalled();
    expect(assistantRows()).toHaveLength(0);
    expect(inboxRows()).toHaveLength(1);
  });
});

describe("reintentos de Meta", () => {
  it("el mismo wamid repetido se ignora: una fila y un solo Recibido", async () => {
    await processWhatsAppWebhook(inbound());
    await processWhatsAppWebhook(inbound());
    await Promise.all([processWhatsAppWebhook(inbound()), processWhatsAppWebhook(inbound())]);

    expect(assistantRows()).toHaveLength(1);
    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(inboxRows()).toHaveLength(0);
  });

  it("si la respuesta falla queda anotado y un reintento no vuelve a responder", async () => {
    sendTextMessage.mockRejectedValueOnce(new Error("Meta caída"));
    await processWhatsAppWebhook(inbound());
    await processWhatsAppWebhook(inbound());

    expect(sendTextMessage).toHaveBeenCalledTimes(1);
    expect(assistantRows()[0]).toMatchObject({ replyWamid: null });
    expect(String(assistantRows()[0].replyError)).toContain("Meta caída");
  });
});

describe("lo que el asistente le contesta", () => {
  it("los estados de la respuesta al gerente no dejan una fila en la bandeja", async () => {
    await processWhatsAppWebhook(statusOfReply());
    expect(inboxRows()).toHaveLength(0);
  });

  it("los estados de un mensaje a un cliente siguen guardándose", async () => {
    await processWhatsAppWebhook(statusOfReply("541166660000"));
    expect(inboxRows()).toHaveLength(1);
  });
});

describe("isAssistantPeer", () => {
  it("acepta el móvil argentino con y sin el 9, y la lista separada por comas", () => {
    vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", " +54 9 11 8888-0000 , 59899123456");
    expect(isAssistantPeer(ASSISTANT_ID, MANAGER_FROM)).toBe(true);
    expect(isAssistantPeer(ASSISTANT_ID, MANAGER_RECIPIENT)).toBe(true);
    expect(isAssistantPeer(ASSISTANT_ID, "59899123456")).toBe(true);
    expect(isAssistantPeer(ASSISTANT_ID, CUSTOMER_FROM)).toBe(false);
    expect(isAssistantPeer(OTHER_LINE_ID, MANAGER_FROM)).toBe(false);
  });

  it("sin remitentes cargados no deja pasar a nadie", () => {
    vi.stubEnv("ASSISTANT_ALLOWED_SENDERS", " , ");
    expect(isAssistantPeer(ASSISTANT_ID, MANAGER_FROM)).toBe(false);
  });
});
