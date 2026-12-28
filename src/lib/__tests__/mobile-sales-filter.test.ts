import { describe, expect, it } from "vitest";
import { mobileSalesWhere } from "@/lib/mobile-sales-filter";

const where = (query: string) => mobileSalesWhere(new URLSearchParams(query)).AND as Record<string, unknown>[];

describe("mobileSalesWhere", () => {
  it("sin filtros no restringe nada", () => {
    expect(where("")).toEqual([]);
    expect(where("search=%20%20")).toEqual([]);
  });

  it("un nombre completo pide cada palabra por separado", () => {
    const [cond] = where("search=Juan+Perez") as [{ contact: { AND: unknown[] } }];
    expect(cond.contact.AND).toHaveLength(2);
  });

  it("un número busca también por número de venta", () => {
    const [cond] = where("search=%23152") as [{ OR: unknown[] }];
    expect(cond.OR[0]).toEqual({ number: 152 });
  });

  it("arma el rango con el final exclusivo y combina con el cliente", () => {
    const conds = where("contactId=c1&from=2026-12-01T03:00:00.000Z&to=2026-12-02T03:00:00.000Z");
    expect(conds).toEqual([
      { contactId: "c1" },
      { createdAt: { gte: new Date("2026-12-01T03:00:00.000Z"), lt: new Date("2026-12-02T03:00:00.000Z") } },
    ]);
  });

  it("ignora una fecha inválida", () => {
    expect(where("from=ayer")).toEqual([]);
  });
});
