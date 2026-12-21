import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  sale: { groupBy: vi.fn() },
  payment: { groupBy: vi.fn() },
  accountAdjustment: { groupBy: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { contactIdsWithBalance, getClientBalance, getClientTotals } from "@/lib/account";

const dec = (n: number) => n; // los _sum de Prisma son Decimal; Number() los lee igual.

beforeEach(() => {
  db.sale.groupBy.mockReset();
  db.payment.groupBy.mockReset();
  db.accountAdjustment.groupBy.mockReset();
  db.sale.groupBy.mockResolvedValue([]);
  db.payment.groupBy.mockResolvedValue([]);
  db.accountAdjustment.groupBy.mockResolvedValue([]);
});

describe("getClientTotals", () => {
  it("el saldo es compras − pagos + ajustes", async () => {
    db.sale.groupBy.mockResolvedValue([{ contactId: "a", _sum: { total: dec(1000) } }]);
    db.payment.groupBy.mockResolvedValue([{ contactId: "a", _sum: { amount: dec(300) } }]);
    db.accountAdjustment.groupBy.mockResolvedValue([{ contactId: "a", _sum: { amount: dec(-50.5) } }]);

    const totals = await getClientTotals();

    expect(totals.get("a")).toEqual({ purchases: 1000, paid: 300, adjustments: -50.5, balance: 649.5 });
  });

  it("deja afuera las ventas anuladas y sus pagos", async () => {
    await getClientTotals();

    expect(db.sale.groupBy.mock.calls[0][0].where).toMatchObject({ status: { not: "CANCELLED" } });
    expect(db.payment.groupBy.mock.calls[0][0].where).toMatchObject({ sale: { status: { not: "CANCELLED" } } });
  });

  it("con ids, consulta solo esos contactos; sin ids, todos", async () => {
    await getClientTotals(["a", "b"]);
    expect(db.sale.groupBy.mock.calls[0][0].where).toMatchObject({ contactId: { in: ["a", "b"] } });

    db.sale.groupBy.mockClear();
    await getClientTotals();
    expect(db.sale.groupBy.mock.calls[0][0].where).not.toHaveProperty("contactId");
  });

  it("con una lista de ids vacía no consulta nada", async () => {
    expect((await getClientTotals([])).size).toBe(0);
    expect(db.sale.groupBy).not.toHaveBeenCalled();
  });

  it("un contacto que solo tiene pagos o ajustes también aparece", async () => {
    db.payment.groupBy.mockResolvedValue([{ contactId: "b", _sum: { amount: dec(20) } }]);
    expect((await getClientTotals()).get("b")?.balance).toBe(-20);
  });
});

describe("contactIdsWithBalance", () => {
  it("devuelve solo a quienes deben (saldo > 0)", async () => {
    db.sale.groupBy.mockResolvedValue([
      { contactId: "debe", _sum: { total: dec(100) } },
      { contactId: "al-dia", _sum: { total: dec(100) } },
      { contactId: "a-favor", _sum: { total: dec(100) } },
    ]);
    db.payment.groupBy.mockResolvedValue([
      { contactId: "al-dia", _sum: { amount: dec(100) } },
      { contactId: "a-favor", _sum: { amount: dec(150) } },
    ]);

    expect(await contactIdsWithBalance()).toEqual(["debe"]);
  });
});

describe("getClientBalance", () => {
  it("es el saldo de ese contacto, o 0 si no tiene movimientos", async () => {
    db.sale.groupBy.mockResolvedValue([{ contactId: "a", _sum: { total: dec(80) } }]);
    expect(await getClientBalance("a")).toBe(80);
    expect(await getClientBalance("z")).toBe(0);
  });
});
