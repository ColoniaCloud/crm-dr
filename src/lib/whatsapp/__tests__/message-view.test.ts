import { describe, expect, it } from "vitest";
import { STUB_CONTENT } from "@/lib/whatsapp/stub";
import { previewOf, viewMessage } from "@/lib/whatsapp/message-view";

describe("viewMessage", () => {
  it("rotula la fila mínima de un estado sin mensaje como enviada fuera del CRM", () => {
    expect(viewMessage("unknown", STUB_CONTENT)).toEqual({ kind: "other", label: "Enviado fuera del CRM" });
    expect(previewOf("unknown", STUB_CONTENT)).toBe("Enviado fuera del CRM");
  });

  it("una fila vieja de tipo unknown con contenido vacío no dice lo mismo", () => {
    expect(viewMessage("unknown", {})).toEqual({ kind: "other", label: "Mensaje sin contenido guardado" });
  });

  it("muestra el texto de un mensaje", () => {
    expect(previewOf("text", { text: { body: "Hola" } })).toBe("Hola");
  });

  it("muestra un contacto compartido con nombre, teléfono y empresa", () => {
    const content = {
      type: "contacts",
      contacts: [
        {
          name: { formatted_name: "Pablo HSF", first_name: "Pablo" },
          phones: [{ phone: "+54 9 11 2345-6789", wa_id: "5491123456789", type: "CELL" }],
          emails: [{ email: "pablo@example.com" }],
          org: { company: "High Security Films" },
        },
      ],
    };
    expect(viewMessage("contacts", content)).toEqual({
      kind: "contacts",
      contacts: [
        {
          name: "Pablo HSF",
          phones: [{ phone: "+54 9 11 2345-6789", waId: "5491123456789", type: "CELL" }],
          emails: ["pablo@example.com"],
          org: "High Security Films",
        },
      ],
    });
    expect(previewOf("contacts", content)).toBe("Contacto: Pablo HSF");
  });

  it("un contacto compartido sin datos no rompe", () => {
    expect(viewMessage("contacts", {})).toEqual({ kind: "other", label: "Contacto compartido" });
  });

  it("tolera un tipo que no conoce", () => {
    expect(viewMessage("order", {}).kind).toBe("other");
  });
});
