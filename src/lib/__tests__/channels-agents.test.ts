import { describe, expect, it } from "vitest";
import { buildAgentHistory, lowestRole, redactContactData, type ContextRow } from "@/lib/channels/agent-context";
import { agentBlockedIn, canSeeChannel, canSeeRecordType, isOpenConversation, rolesThatSee } from "@/lib/channels/access";
import { roundPostContent } from "@/lib/channels/agent-posts";

describe("redactContactData", () => {
  it("tapa emails, teléfonos y documentos", () => {
    expect(redactContactData("escribile a juan.perez@gmail.com hoy")).toBe("escribile a [email] hoy");
    expect(redactContactData("su cel es +54 9 11 4567-8901.")).toBe("su cel es [teléfono].");
    expect(redactContactData("llamalo al 1145678901")).toBe("llamalo al [teléfono]");
    expect(redactContactData("DNI 30.123.456")).toBe("DNI [documento]");
    expect(redactContactData("CUIT 20-30123456-7")).toBe("CUIT [documento]");
  });

  it("no toca montos, ventas, fechas ni números cortos", () => {
    const texto = "la venta #12345678 de $ 12.345.678 vence el 2026-12-04, son 3 rollos de 1.52 m";
    expect(redactContactData(texto)).toBe(texto);
    expect(redactContactData("US$ 1.250.000 cobrados")).toBe("US$ 1.250.000 cobrados");
  });
});

describe("lowestRole", () => {
  it("devuelve el rol que menos ve", () => {
    expect(lowestRole(["SUPERADMIN", "ADMIN"])).toBe("ADMIN");
    expect(lowestRole(["SUPERADMIN", "OPERATOR", "ADMIN"])).toBe("OPERATOR");
    expect(lowestRole(["SUPERADMIN"])).toBe("SUPERADMIN");
  });

  it("un rol desconocido cuenta como el más bajo", () => {
    expect(lowestRole(["SUPERADMIN", "RARO"])).toBe("OPERATOR");
  });
});

describe("agentBlockedIn", () => {
  const normal = { kind: "COLLECTIONS", visibleToUserIds: null };
  const privado = { kind: "COLLECTIONS", visibleToUserIds: ["a", "b"] };

  it("un agente normal entra a cualquier conversación", () => {
    expect(agentBlockedIn(normal, ["a", "x"], true)).toBeNull();
  });

  it("el Supervisor del equipo no entra a ninguna", () => {
    expect(agentBlockedIn({ kind: "TEAM_SUPERVISOR", visibleToUserIds: ["a"] }, ["a"], false)).not.toBeNull();
  });

  it("uno privado solo donde todos son dueños, y nunca en un canal público", () => {
    expect(agentBlockedIn(privado, ["a", "b"], false)).toBeNull();
    expect(agentBlockedIn(privado, ["a", "x"], false)).not.toBeNull();
    expect(agentBlockedIn(privado, ["a"], true)).not.toBeNull();
  });
});

describe("buildAgentHistory", () => {
  const row = (r: Partial<ContextRow>): ContextRow => ({
    authorUserId: null,
    authorAgentId: null,
    authorName: "Ana",
    content: "",
    attachments: null,
    ...r,
  });

  it("personas como user con su nombre, el agente como assistant con su rastro", () => {
    const h = buildAgentHistory(
      [
        row({ authorUserId: "u1", authorName: "Ana", content: "<@cagentcobranzas01> ¿quién debe?" }),
        row({
          authorAgentId: "ag1",
          authorName: "Cobranzas",
          content: "Debe Pérez.",
          attachments: [{ type: "trace", calls: ["ver_deudas({}) → […]"] }],
        }),
        row({ authorUserId: "u2", authorName: "Beto", content: "<@cagentcobranzas01> su mail es beto@x.com?" }),
      ],
      "ag1",
      { cagentcobranzas01: "Cobranzas" }
    );
    expect(h).toEqual([
      { role: "user", content: "[Ana] @Cobranzas ¿quién debe?" },
      { role: "assistant", content: "(Consultas que hice: ver_deudas({}) → […])\nDebe Pérez." },
      { role: "user", content: "[Beto] @Cobranzas su mail es [email]?" },
    ]);
  });

  it("junta turnos seguidos, marca a otros agentes y arranca con un turno de usuario", () => {
    const h = buildAgentHistory(
      [
        row({ authorAgentId: "ag1", authorName: "Cobranzas", content: "Respuesta vieja" }),
        row({ authorUserId: "u1", authorName: "Ana", content: "hola" }),
        row({ authorAgentId: "ag2", authorName: "Prioridades", content: "otra cosa" }),
      ],
      "ag1",
      {}
    );
    expect(h).toEqual([{ role: "user", content: "[Ana] hola\n\n[Prioridades (agente)] otra cosa" }]);
  });

  it("tapa respuestas de agentes dadas para un público que veía más", () => {
    const h = buildAgentHistory(
      [
        row({ authorUserId: "u1", authorName: "Ana", content: "¿cuánto gastaste?" }),
        row({ authorAgentId: "ag1", authorName: "Cobranzas", content: "US$ 0,50 de 1", audienceRole: "SUPERADMIN" }),
        row({ authorAgentId: "ag2", authorName: "Otro", content: "deuda de $ 100", audienceRole: "ADMIN" }),
        row({ authorUserId: "u2", authorName: "Beto", content: "¿y ahora?" }),
      ],
      "ag1",
      {},
      "OPERATOR"
    );
    expect(h).toHaveLength(3);
    expect(String(h[1].content)).not.toContain("0,50");
    expect(String(h[2].content)).not.toContain("$ 100");
    expect(String(h[2].content)).toContain("[Beto] ¿y ahora?");
  });
});

describe("conversaciones de registro", () => {
  const record = (recordType: string) => ({ kind: "RECORD", isPrivate: false, recordType, createdById: "x" });

  it("un contacto lo ve todo el equipo; una venta o un reclamo, de ADMIN para arriba", () => {
    expect(rolesThatSee("CONTACT")).toEqual(["OPERATOR", "ADMIN", "SUPERADMIN"]);
    expect(rolesThatSee("SALE")).toEqual(["ADMIN", "SUPERADMIN"]);
    expect(rolesThatSee("WARRANTY_CLAIM")).toEqual(["ADMIN", "SUPERADMIN"]);
    expect(rolesThatSee("OTRA_COSA")).toEqual([]);
  });

  it("la conversación sigue al registro, la siga uno o no", () => {
    expect(canSeeChannel(record("SALE"), true, "OPERATOR")).toBe(false);
    expect(canSeeChannel(record("SALE"), false, "ADMIN")).toBe(true);
    expect(canSeeChannel(record("CONTACT"), false, "OPERATOR")).toBe(true);
    expect(canSeeRecordType(undefined, "CONTACT")).toBe(false);
  });

  it("es abierta: un agente con dueños no entra", () => {
    expect(isOpenConversation({ kind: "RECORD", isPrivate: false })).toBe(true);
    expect(isOpenConversation({ kind: "CHANNEL", isPrivate: true })).toBe(false);
    expect(agentBlockedIn({ kind: "COLLECTIONS", visibleToUserIds: ["a"] }, ["a"], isOpenConversation({ kind: "RECORD", isPrivate: false }))).not.toBeNull();
  });
});

describe("roundPostContent", () => {
  it("el parte arriba y cada aviso con su detalle, como mucho 25 líneas", () => {
    const detail = Array.from({ length: 30 }, (_, i) => `Cliente ${i + 1}`);
    const text = roundPostContent({
      trigger: "SCHEDULE",
      summary: "Revisé 12 deudas.",
      notices: [{ title: "Cobranzas: 30 reclamo(s) para aprobar", message: "Esperan tu aprobación.", detail }],
    });
    expect(text.startsWith("**Ronda programada** — Revisé 12 deudas.")).toBe(true);
    expect(text).toContain("**Cobranzas: 30 reclamo(s) para aprobar**\nEsperan tu aprobación.\n• Cliente 1");
    expect(text).toContain("• Cliente 25");
    expect(text).not.toContain("Cliente 26");
  });

  it("sin avisos, solo el parte", () => {
    expect(roundPostContent({ trigger: "MANUAL", summary: "Nada nuevo.", notices: [] })).toBe("**Ronda manual** — Nada nuevo.");
  });
});
