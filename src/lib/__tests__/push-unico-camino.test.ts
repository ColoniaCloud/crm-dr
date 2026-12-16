import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Todo aviso de la campanita tiene que salir también al celular, y eso solo
 * pasa si se crea con `createNotifications()` (src/lib/push.ts). Un
 * `prisma.notification.create(...)` directo guarda el aviso y se olvida del
 * push sin que nada lo note: esta prueba es lo que lo nota.
 */

const SRC = join(__dirname, "..", "..");
const PERMITIDO = join("lib", "push.ts");

function archivos(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) return nombre === "node_modules" ? [] : archivos(ruta);
    return /\.(ts|tsx)$/.test(nombre) && !nombre.endsWith(".test.ts") ? [ruta] : [];
  });
}

describe("avisos de la campanita", () => {
  it("se crean solo con createNotifications()", () => {
    const directos = archivos(SRC)
      .filter((f) => relative(SRC, f) !== PERMITIDO)
      .filter((f) => /\bnotification\s*\.\s*(create|createMany|createManyAndReturn|upsert)\s*\(/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f).split(sep).join("/"));
    expect(directos).toEqual([]);
  });
});
