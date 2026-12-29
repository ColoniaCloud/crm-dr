import { beforeEach, describe, expect, it, vi } from "vitest";

const { portal, warranty, publicSite } = vi.hoisted(() => {
  const modelo = () => ({ findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() });
  return { portal: modelo(), warranty: modelo(), publicSite: modelo() };
});

vi.mock("@/lib/prisma", () => {
  const cliente = {
    portalApiClient: portal,
    warrantyApiClient: warranty,
    publicSiteApiClient: publicSite,
  };
  return { prisma: cliente, prismaReal: cliente };
});
vi.mock("bcryptjs", () => ({
  default: { compare: async (key: string, hash: string) => key === hash, hash: vi.fn() },
}));

import { verifyPortalApiKey } from "@/lib/portal-api-auth";
import { verifyPublicSiteApiKey } from "@/lib/public-site-auth";
import { verifyWarrantyApiKey } from "@/lib/warranty-api-auth";

const choque = new Error("Record has changed since last read in table 'portal_api_clients'");
const pedido = (key: string) =>
  new Request("http://localhost/api", { headers: { "x-api-key": key } });

const casos = [
  ["portal", verifyPortalApiKey, portal],
  ["garantías", verifyWarrantyApiKey, warranty],
  ["sitio público", verifyPublicSiteApiKey, publicSite],
] as const;

describe.each(casos)("api key de %s: anotar el último uso", (nombre, verificar, modelo) => {
  const key = `key-${nombre}`;
  const cliente = { id: `c-${nombre}`, apiKeyHash: key, active: true };

  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    modelo.findMany.mockResolvedValue([cliente]);
    modelo.findFirst.mockResolvedValue(cliente);
    modelo.update.mockRejectedValue(choque);
  });

  it("la key válida entra aunque falle la escritura", async () => {
    await expect(verificar(pedido(key))).resolves.toEqual(cliente);
    expect(modelo.update).toHaveBeenCalledTimes(1);
  });

  it("una key inválida sigue rechazada", async () => {
    await expect(verificar(pedido("otra"))).resolves.toBeNull();
    expect(modelo.update).not.toHaveBeenCalled();
  });
});
