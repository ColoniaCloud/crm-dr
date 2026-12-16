import { describe, expect, it } from "vitest";
import {
  canDeleteMessage,
  canEditMessage,
  canManageChannel,
  canSeeChannel,
  directKeyFor,
  normalizeChannelName,
} from "@/lib/channels/access";
import { decodeMentions, encodeMentions, mentionedIds, parseContent, plainText } from "@/lib/channels/mentions";

const ANA = "cmana0000000000000001";
const ANAMARIA = "cmanamaria00000000002";

describe("menciones", () => {
  it("codifica el nombre más largo primero y no se come palabras", () => {
    const text = "Hola @Ana María y @Ana, mirá lo de @Anabela";
    const out = encodeMentions(text, [
      { id: ANA, name: "Ana" },
      { id: ANAMARIA, name: "Ana María" },
    ]);
    expect(out).toBe(`Hola <@${ANAMARIA}> y <@${ANA}>, mirá lo de @Anabela`);
    expect(mentionedIds(out)).toEqual([ANAMARIA, ANA]);
  });

  it("decodifica para editar y para avisos", () => {
    const names = { [ANA]: "Ana" };
    const content = `<@${ANA}> fijate <@${ANA}>`;
    expect(decodeMentions(content, names)).toEqual({ text: "@Ana fijate @Ana", picks: [{ id: ANA, name: "Ana" }] });
    expect(plainText(`<@${ANAMARIA}> hola`, names)).toBe("@alguien hola");
  });

  it("parte menciones, links y referencias a registros", () => {
    const parts = parseContent(`<@${ANA}> ver venta #123 y https://kristallfilm.com/x.`);
    expect(parts).toEqual([
      { kind: "mention", userId: ANA },
      { kind: "text", text: " ver " },
      { kind: "link", href: "/api/channels/resolve?type=sale&number=123", text: "venta #123" },
      { kind: "text", text: " y " },
      { kind: "link", href: "https://kristallfilm.com/x", text: "https://kristallfilm.com/x" },
      { kind: "text", text: "." },
    ]);
  });
});

describe("permisos", () => {
  const pub = { kind: "CHANNEL", isPrivate: false, createdById: "u1" };
  const priv = { kind: "CHANNEL", isPrivate: true, createdById: "u1" };
  const dm = { kind: "DIRECT", isPrivate: false, createdById: "u1" };

  it("ver: públicos todos, privados y directos solo miembros", () => {
    expect(canSeeChannel(pub, false)).toBe(true);
    expect(canSeeChannel(priv, false)).toBe(false);
    expect(canSeeChannel(dm, false)).toBe(false);
    expect(canSeeChannel(dm, true)).toBe(true);
  });

  it("administrar: creador o SUPERADMIN, y los directos nunca", () => {
    expect(canManageChannel(pub, "u1", "OPERATOR")).toBe(true);
    expect(canManageChannel(pub, "u2", "ADMIN")).toBe(false);
    expect(canManageChannel(pub, "u2", "SUPERADMIN")).toBe(true);
    expect(canManageChannel(dm, "u1", "SUPERADMIN")).toBe(false);
  });

  it("editar hasta 15 minutos y solo lo propio; borrar también SUPERADMIN", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const recent = { authorUserId: "u1", createdAt: new Date("2026-12-03T11:50:00Z"), deletedAt: null };
    const old = { ...recent, createdAt: new Date("2026-12-03T11:40:00Z") };
    expect(canEditMessage(recent, "u1", now)).toBe(true);
    expect(canEditMessage(old, "u1", now)).toBe(false);
    expect(canEditMessage(recent, "u2", now)).toBe(false);
    expect(canDeleteMessage(old, "u2", "SUPERADMIN")).toBe(true);
    expect(canDeleteMessage(old, "u2", "ADMIN")).toBe(false);
    expect(canDeleteMessage({ ...old, deletedAt: now }, "u1", "ADMIN")).toBe(false);
  });

  it("nombres de canal y clave de directos", () => {
    expect(normalizeChannelName("#Garantías Arquitectura!")).toBe("garantias-arquitectura");
    expect(directKeyFor(["b", "a", "b"])).toBe("a,b");
  });
});
