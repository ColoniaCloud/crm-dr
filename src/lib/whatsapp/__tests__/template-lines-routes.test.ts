import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WPP Nati puede enviar plantillas por WPP Carlos, y nada más: ni ver su bandeja,
 * ni escribir texto libre, ni crear o borrar plantillas en esa cuenta. Se prueba
 * sobre las rutas reales porque ahí es donde se decide.
 */

const session = vi.hoisted(() => ({ user: { id: "u1", role: "ADMIN", email: "natalia@kristallfilm.com" } }));
const calls = vi.hoisted(() => ({ sent: [] as string[], templates: [] as string[] }));

vi.mock("@/lib/api-auth", () => ({ requireRole: async () => ({ success: true, session }) }));
vi.mock("@/lib/demo-context", () => ({ esDemo: () => false }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/notifications", () => ({ logOperatorAction: async () => undefined }));
vi.mock("@/lib/logger", () => {
  const noop = () => undefined;
  return { createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop }) };
});
vi.mock("@/lib/whatsapp/client", () => ({ isCloudApiConfigured: () => true, WhatsAppApiError: class extends Error {} }));
vi.mock("@/lib/whatsapp/inbox", () => ({
  InboxSendError: class extends Error {},
  getThread: async () => ({ messages: [] }),
  getPeerStatus: async () => ({ hasConversation: false, windowOpen: false }),
  listConversations: async () => [],
  sendToPeer: async (_peer: string, input: { kind: string }, _user: string, line: { key: string }) => {
    calls.sent.push(`${input.kind}:${line.key}`);
    return { wamid: "wamid.X" };
  },
}));
vi.mock("@/lib/whatsapp/templates", () => ({
  getApprovedTemplates: async (_force: boolean, account: string) => {
    calls.templates.push(account);
    return [];
  },
  getAllTemplates: async () => [],
  removeTemplate: async () => undefined,
  submitNewTemplate: async () => ({ id: "1", status: "PENDING", category: "UTILITY" }),
}));

import * as linesRoute from "@/app/api/whatsapp/lines/route";
import * as messagesRoute from "@/app/api/whatsapp/conversations/[peer]/messages/route";
import * as templatesRoute from "@/app/api/whatsapp/templates/route";

const ctx = { params: Promise.resolve({ peer: "5491166660000" }) };
const url = (path: string) => `http://crm.test/api/whatsapp/${path}`;
const post = (path: string, body: unknown) =>
  new Request(url(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const template = { kind: "template", name: "hola", language: "es_AR", params: [] };
const messages = "conversations/5491166660000/messages";

beforeEach(() => {
  calls.sent = [];
  calls.templates = [];
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "111111111111111");
  vi.stubEnv("WHATSAPP_WABA_ID", "222222222222222");
});

afterEach(() => vi.unstubAllEnvs());

describe("Nati sobre la línea de Carlos", () => {
  it("lista las aprobadas de esa cuenta y manda una plantilla", async () => {
    expect((await templatesRoute.GET(new Request(url("templates?line=carlos")))).status).toBe(200);
    expect(calls.templates).toEqual([""]);

    expect((await messagesRoute.POST(post(`${messages}?line=carlos`, template), ctx)).status).toBe(200);
    expect(calls.sent).toEqual(["template:carlos"]);
  });

  it("no escribe texto libre", async () => {
    const res = await messagesRoute.POST(post(`${messages}?line=carlos`, { kind: "text", text: "hola" }), ctx);
    expect(res.status).toBe(403);
    expect(calls.sent).toEqual([]);
  });

  it("no ve sus chats", async () => {
    expect((await messagesRoute.GET(new Request(url(`${messages}?line=carlos`)), ctx)).status).toBe(403);
  });

  it("no crea ni borra plantillas de esa cuenta", async () => {
    expect((await templatesRoute.POST(post("templates?line=carlos", {}))).status).toBe(403);
    expect((await templatesRoute.DELETE(post("templates?line=carlos", { name: "hola" }))).status).toBe(403);
  });

  it("sin elegir línea sigue saliendo por la suya", async () => {
    await messagesRoute.POST(post(messages, template), ctx);
    expect(calls.sent).toEqual(["template:nati"]);
  });

  it("el selector le ofrece las dos, y solo la propia con bandeja", async () => {
    const res = await linesRoute.GET(new Request(url("lines?for=templates")));
    expect(await res.json()).toEqual({
      lines: [
        { key: "nati", label: "WPP Nati", primary: false, inbox: true },
        { key: "carlos", label: "WPP Carlos", primary: true, inbox: false },
      ],
    });
  });
});
