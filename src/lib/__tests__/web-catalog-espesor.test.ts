import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { THICKNESS_UNITS, parseWebFields } from "@/lib/web-catalog";

describe("unidad del espesor", () => {
  it("acepta ply, mil y micrones", () => {
    expect(THICKNESS_UNITS).toEqual(["ply", "mil", "micrones"]);
    for (const unit of THICKNESS_UNITS) {
      const { data, error } = parseWebFields({ thicknessUnit: unit, thicknessValue: "25" });
      expect(error).toBeNull();
      expect(data).toMatchObject({ thicknessUnit: unit, thicknessValue: 25 });
    }
  });

  it("una unidad que no existe se guarda vacía", () => {
    expect(parseWebFields({ thicknessUnit: "pulgadas" }).data).toMatchObject({ thicknessUnit: null });
  });
});
