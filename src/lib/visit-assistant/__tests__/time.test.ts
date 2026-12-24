import { describe, expect, it } from "vitest";
import { arDate, arDayRange, arInstant, arTime, isDate, isTime, longDate, upcomingDays } from "@/lib/visit-assistant/time";

describe("fechas en hora argentina", () => {
  it("de noche sigue siendo el mismo día, aunque en UTC ya sea el siguiente", () => {
    const night = new Date("2026-12-25T01:30:00Z");
    expect(arDate(night)).toBe("2026-12-24");
    expect(arTime(night)).toBe("22:30");
    expect(longDate(night, true)).toBe("jueves 24 de diciembre de 2026");
  });

  it("arma el instante y el día completo", () => {
    expect(arInstant("2026-12-31", "10:00").toISOString()).toBe("2026-12-31T13:00:00.000Z");
    expect(arDayRange("2026-12-31").end.toISOString()).toBe("2027-01-01T03:00:00.000Z");
  });

  it("rechaza fechas y horas que no existen", () => {
    expect([isDate("2026-02-30"), isDate("31/12/2026"), isDate(null), isDate("2026-12-31")]).toEqual([false, false, false, true]);
    expect([isTime("24:00"), isTime("9:00"), isTime("09:00")]).toEqual([false, false, true]);
  });

  it("le da a la IA los días con nombre", () => {
    expect(upcomingDays(new Date("2026-12-24T13:00:00Z"), 8)).toEqual([
      "2026-12-24 jueves (hoy)",
      "2026-12-25 viernes (mañana)",
      "2026-12-26 sábado",
      "2026-12-27 domingo",
      "2026-12-28 lunes",
      "2026-12-29 martes",
      "2026-12-30 miércoles",
      "2026-12-31 jueves",
    ]);
  });
});
