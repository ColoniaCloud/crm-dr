import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePrisma, resetFakePrisma } from "./fake-prisma";
import { CUSTOMER_WA } from "./payloads";

/**
 * Plantillas con encabezado de archivo (PDF o imagen): cómo se crean, cómo se
 * listan, cómo se mandan, y la ruta que sube el archivo a Meta.
 */

const graph = vi.hoisted(() => ({
  createTemplate: vi.fn(async (_template: unknown) => ({ id: "tpl_1", status: "PENDING", category: "MARKETING" })),
  sendTemplateMessage: vi.fn(async () => ({ messaging_product: "whatsapp", contacts: [], messages: [{ id: "wamid.SENT_DOC" }] })),
  sendTextMessage: vi.fn(),
  listTemplates: vi.fn(),
  uploadMedia: vi.fn(async () => "1234567890"),
  uploadTemplateSample: vi.fn(async () => "4::aW1hZ2U="),
}));
const session = vi.hoisted(() => ({ user: { id: "u1", role: "ADMIN", email: "otro@kristallfilm.com" } }));

vi.mock("@/lib/prisma", () => ({ prisma: fakePrisma }));
vi.mock("@/lib/demo-context", () => ({ esDemo: () => false }));
vi.mock("@/lib/api-auth", () => ({ requireRole: async () => ({ success: true, session }) }));
vi.mock("@/lib/notifications", () => ({ notifyAdmins: async () => undefined, escapeHtml: (s: string) => s }));
vi.mock("@/lib/logger", () => {
  const noop = () => undefined;
  return { createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop }) };
});
vi.mock("@/lib/whatsapp/client", () => ({
  ...graph,
  isCloudApiConfigured: () => true,
  WhatsAppApiError: class WhatsAppApiError extends Error {
    constructor(message: string, readonly httpStatus: number, readonly code?: number) {
      super(message);
    }
  },
}));

import * as mediaRoute from "@/app/api/whatsapp/media/route";
import { InboxSendError, sendToPeer } from "@/lib/whatsapp/inbox";
import { primaryLine } from "@/lib/whatsapp/lines";
import { sniffMime, validateNewTemplate, type NewTemplateInput } from "@/lib/whatsapp/template-rules";
import { clearTemplateCache, submitNewTemplate, toInboxTemplates, toTemplateRows } from "@/lib/whatsapp/templates";

const LINE = primaryLine();
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const base: NewTemplateInput = {
  name: "kristall_catalogo",
  language: "es_AR",
  category: "MARKETING",
  body: "Hola, te dejamos el catálogo de Kristall con todos los productos y precios actualizados.",
  examples: [],
  headerMedia: { format: "DOCUMENT", handle: "4::abc", filename: "catalogo.pdf" },
};

describe("reglas de un encabezado con archivo", () => {
  it("lo acepta, pero no junto con un encabezado de texto", () => {
    expect(validateNewTemplate(base)).toBeNull();
    expect(validateNewTemplate({ ...base, header: "Catálogo" })).toMatch(/texto o es un archivo/);
  });

  it("pide la muestra", () => {
    expect(validateNewTemplate({ ...base, headerMedia: { format: "DOCUMENT", handle: " ", filename: "" } })).toMatch(/muestra/);
  });

  it("reconoce PDF, JPG y PNG por sus primeros bytes y nada más", () => {
    expect(sniffMime(PDF)).toBe("application/pdf");
    expect(sniffMime(PNG)).toBe("image/png");
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(new TextEncoder().encode("<script>alert(1)</script>"))).toBeNull();
  });
});

describe("crear y listar", () => {
  beforeEach(() => graph.createTemplate.mockClear());

  it("manda a Meta el encabezado DOCUMENT con el handle de la muestra", async () => {
    await submitNewTemplate(base);

    const sent = graph.createTemplate.mock.calls[0][0] as { components: unknown[] };
    expect(sent.components[0]).toEqual({ type: "HEADER", format: "DOCUMENT", example: { header_handle: ["4::abc"] } });
  });

  it("una plantilla con PDF se puede mandar desde la bandeja y avisa que lleva archivo; la de video, no", () => {
    const list = toInboxTemplates([
      { name: "con_pdf", language: "es_AR", status: "APPROVED", components: [{ type: "HEADER", format: "DOCUMENT" }, { type: "BODY", text: "x" }] },
      { name: "con_foto", language: "es_AR", status: "APPROVED", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "x" }] },
      { name: "con_video", language: "es_AR", status: "APPROVED", components: [{ type: "HEADER", format: "VIDEO" }, { type: "BODY", text: "x" }] },
    ]);

    expect(list.find((t) => t.name === "con_pdf")).toMatchObject({ headerMedia: "DOCUMENT", unsupported: undefined });
    expect(list.find((t) => t.name === "con_foto")).toMatchObject({ headerMedia: "IMAGE", unsupported: undefined });
    expect(list.find((t) => t.name === "con_video")?.unsupported).toMatch(/video/);
  });

  it("la gestión muestra qué tipo de archivo lleva", () => {
    const rows = toTemplateRows([
      { id: "1", name: "con_pdf", language: "es_AR", status: "APPROVED", components: [{ type: "HEADER", format: "DOCUMENT" }, { type: "BODY", text: "x" }] },
    ]);
    expect(rows[0].headerFormat).toBe("DOCUMENT");
  });
});

describe("enviar con archivo", () => {
  beforeEach(() => {
    resetFakePrisma();
    clearTemplateCache();
    graph.sendTemplateMessage.mockClear();
    graph.listTemplates.mockResolvedValue([
      { name: "kristall_catalogo", language: "es_AR", status: "APPROVED", category: "MARKETING", components: [{ type: "HEADER", format: "DOCUMENT" }, { type: "BODY", text: "Hola {{1}}, te dejamos el catálogo de Kristall con todos los productos." }] },
      { name: "sin_archivo", language: "es_AR", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "Hola, esto es un aviso sin adjuntos de ningún tipo." }] },
    ]);
  });

  const send = (name: string, params: string[], media?: { id: string; filename?: string }) =>
    sendToPeer(CUSTOMER_WA, { kind: "template", name, language: "es_AR", params, ...(media ? { media } : {}) }, "user_1", LINE);

  it("pone el documento en el encabezado y las variables en el cuerpo", async () => {
    await send("kristall_catalogo", ["Marcos"], { id: "1234567890", filename: "catalogo.pdf" });

    // Sin historial con ese número, se escribe al formato normalizado (54…).
    expect(graph.sendTemplateMessage).toHaveBeenCalledWith(
      "541166660000",
      "kristall_catalogo",
      "es_AR",
      [
        { type: "header", parameters: [{ type: "document", document: { id: "1234567890", filename: "catalogo.pdf" } }] },
        { type: "body", parameters: [{ type: "text", text: "Marcos" }] },
      ],
      LINE.phoneNumberId
    );
    expect(fakePrisma.whatsAppCloudMessage.rows.find((m) => m.wamid === "wamid.SENT_DOC")).toMatchObject({ type: "template", templateName: "kristall_catalogo" });
  });

  it("no la manda sin el archivo, ni le agrega uno a una plantilla que no lo lleva", async () => {
    await expect(send("kristall_catalogo", ["Marcos"])).rejects.toThrow(/PDF/);
    await expect(send("sin_archivo", [], { id: "1234567890" })).rejects.toBeInstanceOf(InboxSendError);
    expect(graph.sendTemplateMessage).not.toHaveBeenCalled();
  });
});

describe("POST /api/whatsapp/media", () => {
  beforeEach(() => {
    graph.uploadMedia.mockClear();
    graph.uploadTemplateSample.mockClear();
  });

  const upload = (bytes: Uint8Array, fields: Record<string, string>, name = "catalogo.pdf", query = "") => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(bytes)], name));
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return mediaRoute.POST(new Request(`http://crm.test/api/whatsapp/media${query}`, { method: "POST", body: form }));
  };

  it("sube el PDF al número de la línea y devuelve el id para mandarlo", async () => {
    const res = await upload(PDF, { format: "DOCUMENT", purpose: "send" });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, id: "1234567890", filename: "catalogo.pdf" });
    expect(graph.uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ mimeType: "application/pdf" }), LINE.phoneNumberId);
  });

  it("para la muestra de una plantilla devuelve el handle", async () => {
    const res = await upload(PDF, { format: "DOCUMENT", purpose: "sample" });
    expect(await res.json()).toMatchObject({ ok: true, handle: "4::aW1hZ2U=" });
    expect(graph.uploadMedia).not.toHaveBeenCalled();
  });

  it("rechaza lo que no es un PDF aunque se llame .pdf, y un formato que no coincide", async () => {
    const fake = new TextEncoder().encode("<html>no soy un pdf</html>");
    expect((await upload(fake, { format: "DOCUMENT", purpose: "send" })).status).toBe(400);
    expect((await upload(PNG, { format: "DOCUMENT", purpose: "send" }, "foto.pdf")).status).toBe(400);
    expect((await upload(PDF, { format: "IMAGE", purpose: "send" })).status).toBe(400);
    expect(graph.uploadMedia).not.toHaveBeenCalled();
  });

  it("rechaza un archivo vacío, uno pasado de tamaño y un pedido incompleto", async () => {
    expect((await upload(new Uint8Array(), { format: "DOCUMENT", purpose: "send" })).status).toBe(400);
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    expect((await upload(big, { format: "IMAGE", purpose: "send" }, "foto.png")).status).toBe(413);
    expect((await upload(PDF, { format: "DOCUMENT" })).status).toBe(400);
  });

  it("no deja subir por una línea que no es de quien pregunta", async () => {
    expect((await upload(PDF, { format: "DOCUMENT", purpose: "send" }, "catalogo.pdf", "?line=nati")).status).toBe(403);
  });
});
