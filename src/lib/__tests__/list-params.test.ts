import { describe, expect, it } from "vitest";
import { createdAtOrder, parsePageParams } from "@/lib/list-params";

const params = (q: string) => parsePageParams(new URLSearchParams(q));

describe("parsePageParams", () => {
  it("usa página 1 y 30 por página si no viene nada", () => {
    expect(params("")).toEqual({ page: 1, limit: 30, skip: 0 });
  });

  it("calcula cuántas filas salta", () => {
    expect(params("page=3&limit=20")).toEqual({ page: 3, limit: 20, skip: 40 });
  });

  it("un valor que no es número vuelve al por defecto en vez de dar NaN", () => {
    expect(params("page=abc&limit=xyz")).toEqual({ page: 1, limit: 30, skip: 0 });
    expect(params("page=0&limit=-5")).toEqual({ page: 1, limit: 30, skip: 0 });
  });

  it("limita las filas por página a 100", () => {
    expect(params("limit=5000").limit).toBe(100);
  });

  it("limit=all no pagina", () => {
    expect(params("limit=all&page=4")).toEqual({ page: 4, limit: undefined, skip: 0 });
  });
});

describe("createdAtOrder", () => {
  it("ordena por fecha y desempata por id, en el mismo sentido", () => {
    expect(createdAtOrder(null)).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(createdAtOrder("asc")).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(createdAtOrder("cualquier cosa")).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });
});
