import { describe, expect, it } from "vitest";
import { arWeekday, firstRunFrom, isArWeekend, nextRunAfter, parseArDateTime } from "@/lib/tenders/dates";
import { classifyStatus } from "@/lib/tenders/status";
import { looksRelevant } from "@/lib/tenders/keywords";

// Ayuda: un instante dado en hora argentina.
const ar = (iso: string) => new Date(`${iso}-03:00`);
const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const dia = (d: Date) => DIAS[arWeekday(d)];

describe("fechas en hora argentina", () => {
  it("lee las fechas de COMPR.AR como hora argentina", () => {
    expect(parseArDateTime("19/08/2026 09:00 Hrs.")?.toISOString()).toBe("2026-08-19T12:00:00.000Z");
    expect(parseArDateTime("06/08/2026")?.toISOString()).toBe("2026-08-06T03:00:00.000Z");
    expect(parseArDateTime("sin fecha")).toBeNull();
  });

  it("un viernes a las 22 en Argentina sigue siendo viernes aunque en UTC sea sábado", () => {
    const d = ar("2026-11-27T22:00:00");
    expect(d.getUTCDay()).toBe(6);
    expect(dia(d)).toBe("vie");
    expect(isArWeekend(d)).toBe(false);
  });
});

describe("cada 4 días, sin fines de semana", () => {
  it("de lunes pasa a viernes a las 7:00", () => {
    const next = nextRunAfter(ar("2026-11-30T07:05:00"), 4);
    expect(dia(next)).toBe("vie");
    expect(next.toISOString()).toBe(ar("2026-12-04T07:00:00").toISOString());
  });

  it("si cae sábado o domingo se corre al lunes", () => {
    expect(dia(nextRunAfter(ar("2026-12-02T07:00:00"), 4))).toBe("lun"); // miércoles + 4 = domingo
    expect(dia(nextRunAfter(ar("2026-12-01T07:00:00"), 4))).toBe("lun"); // martes + 4 = sábado
    expect(nextRunAfter(ar("2026-12-01T07:00:00"), 4).toISOString()).toBe(ar("2026-12-07T07:00:00").toISOString());
  });

  it("cuenta desde el día en que corrió de verdad", () => {
    // jue 3 → lun 7 (era dom) → vie 11
    const a = nextRunAfter(ar("2026-12-03T07:00:00"), 4);
    expect(dia(a)).toBe("lun");
    const b = nextRunAfter(a, 4);
    expect(dia(b)).toBe("vie");
    expect(b.toISOString()).toBe(ar("2026-12-11T07:00:00").toISOString());
  });

  it("nunca programa en fin de semana, con cualquier intervalo", () => {
    let d = ar("2026-11-30T07:00:00");
    for (let i = 0; i < 60; i++) {
      d = nextRunAfter(d, 1 + (i % 7));
      expect(isArWeekend(d)).toBe(false);
    }
  });

  it("al activar: hoy a las 7 si no pasó, si no el próximo día hábil", () => {
    expect(firstRunFrom(ar("2026-11-30T06:00:00")).toISOString()).toBe(ar("2026-11-30T07:00:00").toISOString());
    expect(firstRunFrom(ar("2026-11-30T09:00:00")).toISOString()).toBe(ar("2026-12-01T07:00:00").toISOString());
    expect(dia(firstRunFrom(ar("2026-11-28T10:00:00")))).toBe("lun"); // sábado
  });
});

describe("estado de la licitación", () => {
  const ahora = ar("2026-11-28T12:00:00");
  it("agrupa los estados de COMPR.AR", () => {
    expect(classifyStatus("Adjudicado", null, ahora)).toBe("AWARDED");
    expect(classifyStatus("Dejado Sin Efecto", null, ahora)).toBe("CANCELLED");
    expect(classifyStatus("Preadjudicado", null, ahora)).toBe("EVALUATION");
    expect(classifyStatus("Publicado", ar("2026-12-02T10:00:00"), ahora)).toBe("OPEN");
  });
  it("publicado con la apertura ya pasada está en evaluación", () => {
    expect(classifyStatus("Publicado", ar("2026-11-20T10:00:00"), ahora)).toBe("EVALUATION");
  });
});

describe("filtro previo por nombre", () => {
  it("deja pasar lo que puede ser de láminas", () => {
    expect(looksRelevant("CONTRATACIÓN DEL SERVICIO DE POLARIZADO DE VIDRIOS")).toBe(true);
    expect(looksRelevant("Colocación láminas c/solar")).toBe(true);
    expect(looksRelevant("Reparación de ventanales del edificio")).toBe(true);
  });
  it("descarta lo que no tiene nada que ver", () => {
    expect(looksRelevant("ADQUISICIÓN INSUMOS COMESTIBLES")).toBe(false);
    expect(looksRelevant("Electrodomesticos")).toBe(false);
  });
  it("suma las palabras extra de la configuración", () => {
    expect(looksRelevant("Provisión de PPF para flota", ["PPF"])).toBe(true);
  });
});
