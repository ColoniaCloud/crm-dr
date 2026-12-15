import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * La pestaña de plantillas junta las de todas las líneas de quien mira, y Nati
 * usa las dos líneas como el SUPERADMIN. Se prueba sobre las rutas reales porque
 * ahí es donde se decide quién llega a qué cuenta.
 */

const session = vi.hoisted(() => ({ user: { id: "u1", role: "ADMIN", email: "natalia@kristallfilm.com" } }));
const calls = vi.hoisted(() => ({ sent: [] as string[], accounts: [] as string[], failing: new Set<string>() }));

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
  getApprovedTemplates: async () => [],
  getAllTemplates: async (_force: boolean, account: string) => {
    calls.accounts.push(account);
    if (calls.failing.has(account)) throw new Error("Meta no responde");
    return [{ id: "1", name: account ? "nati_saludo" : "carlos_presentacion", language: "es_AR", category: "UTILITY", status: "APPROVED", state: "approved", body: "Hola" }];
  },
  removeTemplate: async () => undefined,
  submitNewTemplate: async () => ({ id: "1", status: "PENDING", category: "UTILITY" }),
}));

import * as linesRoute from "@/app/api/whatsapp/lines/route";
import * as messagesRoute from "@/app/api/whatsapp/conversations/[peer]/messages/route";
import * as templatesRoute from "@/app/api/whatsapp/templates/route";

const NATI_ACCOUNT = "1210976871594819";
const ctx = { params: Promise.resolve({ peer: "5491166660000" }) };
const url = (path: string) => `http://crm.test/api/whatsapp/${path}`;
const post = (path: string, body: unknown) =>
  new Request(url(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const template = { kind: "template", name: "hola", language: "es_AR", params: [] };
const messages = "conversations/5491166660000/messages";

beforeEach(() => {
  calls.sent = [];
  calls.accounts = [];
  calls.failing.clear();
  session.user.role = "ADMIN";
  session.user.email = "natalia@kristallfilm.com";
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "111111111111111");
  vi.stubEnv("WHATSAPP_WABA_ID", "222222222222222");
});

afterEach(() => vi.unstubAllEnvs());

describe("pestaña de plantillas: todas las líneas juntas", () => {
  it("Nati recibe las de su cuenta y las de Carlos, cada una con su línea", async () => {
    const res = await templatesRoute.GET(new Request(url("templates?all=1&line=all")));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.templates.map((t: { name: string; lineKey: string }) => `${t.lineKey}:${t.name}`)).toEqual([
      "nati:nati_saludo",
      "carlos:carlos_presentacion",
    ]);
    expect(calls.accounts.sort()).toEqual(["", NATI_ACCOUNT]);
    expect(data.lines.map((l: { key: string }) => l.key)).toEqual(["nati", "carlos"]);
    expect(data.failed).toEqual([]);
  });

  it("un ADMIN sin línea asignada solo recibe las de la principal", async () => {
    session.user.email = "otro@kristallfilm.com";
    const data = await (await templatesRoute.GET(new Request(url("templates?all=1&line=all")))).json();

    expect(data.templates.map((t: { lineKey: string }) => t.lineKey)).toEqual(["carlos"]);
    expect(calls.accounts).toEqual([""]);
  });

  it("si la cuenta de una línea no responde, las otras igual se devuelven y se avisa cuál falló", async () => {
    calls.failing.add(NATI_ACCOUNT);
    const res = await templatesRoute.GET(new Request(url("templates?all=1&line=all")));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.templates.map((t: { lineKey: string }) => t.lineKey)).toEqual(["carlos"]);
    expect(data.failed).toEqual([{ line: "nati", label: "WPP Nati" }]);
  });

  it("si no responde ninguna, es un error", async () => {
    calls.failing.add(NATI_ACCOUNT).add("");
    expect((await templatesRoute.GET(new Request(url("templates?all=1&line=all")))).status).toBe(502);
  });

  it("«todas» solo vale con all=1, y no existe en las demás rutas", async () => {
    expect((await templatesRoute.GET(new Request(url("templates?line=all")))).status).toBe(400);
    expect((await messagesRoute.POST(post(`${messages}?line=all`, template), ctx)).status).toBe(403);
  });
});

describe("Nati usa las dos líneas", () => {
  it("manda plantillas por la de Carlos y por la suya, y sin elegir sale por la suya", async () => {
    expect((await messagesRoute.POST(post(`${messages}?line=carlos`, template), ctx)).status).toBe(200);
    await messagesRoute.POST(post(messages, template), ctx);
    expect(calls.sent).toEqual(["template:carlos", "template:nati"]);
  });

  it("ve los chats de Carlos y escribe por ahí", async () => {
    expect((await messagesRoute.GET(new Request(url(`${messages}?line=carlos`)), ctx)).status).toBe(200);
    expect((await messagesRoute.POST(post(`${messages}?line=carlos`, { kind: "text", text: "hola" }), ctx)).status).toBe(200);
  });

  it("un ADMIN sin línea asignada no entra a la de Nati", async () => {
    session.user.email = "otro@kristallfilm.com";
    expect((await messagesRoute.GET(new Request(url(`${messages}?line=nati`)), ctx)).status).toBe(403);
    expect((await templatesRoute.POST(post("templates?line=nati", {}))).status).toBe(403);
  });

  it("el selector le ofrece las dos con su número", async () => {
    const res = await linesRoute.GET(new Request(url("lines?for=templates")));
    expect(await res.json()).toEqual({
      lines: [
        { key: "nati", label: "WPP Nati", primary: false, number: "5491168477185" },
        { key: "carlos", label: "WPP Carlos", primary: true },
      ],
    });
  });
});
