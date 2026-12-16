import { describe, expect, it } from "vitest";
import { checkLogo, lineSlug, parseDataUrl, webStaticLogoPath, LOGO_MAX_BYTES } from "@/lib/web-line-logo";

const svg = (body: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`);

/** PNG mínimo: firma + IHDR con el tipo de color pedido (+ tRNS si se pide). */
function png(colorType: number, trns = false): Buffer {
  const firma = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "ascii");
  ihdr.writeUInt32BE(10, 8);
  ihdr.writeUInt32BE(10, 12);
  ihdr[16] = 8;
  ihdr[17] = colorType;
  const extra = trns ? Buffer.from("\0\0\0\x01tRNS\0\0\0\0\0", "binary") : Buffer.alloc(0);
  return Buffer.concat([firma, ihdr, extra, Buffer.from("IEND")]);
}

describe("slug de línea (igual que kristall-web)", () => {
  it("arma los mismos slugs que la web", () => {
    expect(lineSlug("Keram X")).toBe("keram-x");
    expect(lineSlug(" Kreflect Silver ")).toBe("kreflect-silver");
    expect(lineSlug("Kórtex")).toBe("kortex");
    expect(lineSlug("PPF")).toBe("ppf");
  });

  it("el archivo fijo de la web respeta los nombres cortos", () => {
    expect(webStaticLogoPath("keram-x")).toBe("/Productos/logo-linea/keramx.svg");
    expect(webStaticLogoPath("klass")).toBe("/Productos/logo-linea/klass.svg");
  });
});

describe("validación del logo", () => {
  it("acepta un SVG de solo formas", () => {
    const r = checkLogo(svg('<path d="M0 0h10v10H0z" fill="#000"/>'), "image/svg+xml");
    expect(r.ok && r.mime).toBe("image/svg+xml");
  });

  it("acepta el xmlns del SVG (no es un recurso externo)", () => {
    expect(checkLogo(svg('<g><rect width="5" height="5"/></g>'), "image/svg+xml").ok).toBe(true);
  });

  it("rechaza SVG con código, eventos o recursos de afuera", () => {
    for (const body of [
      "<script>alert(1)</script>",
      '<rect onload="alert(1)"/>',
      '<a href="javascript:alert(1)"><rect/></a>',
      "<foreignObject><div/></foreignObject>",
      '<image href="https://evil.example/x.png"/>',
      '<style>@import url("https://evil.example/a.css")</style>',
    ]) {
      expect(checkLogo(svg(body), "image/svg+xml").ok, body).toBe(false);
    }
  });

  it("acepta PNG con alfa o con tRNS, rechaza PNG opaco", () => {
    expect(checkLogo(png(6), "image/png")).toMatchObject({ ok: true, mime: "image/png" });
    expect(checkLogo(png(4), "image/png").ok).toBe(true);
    expect(checkLogo(png(3, true), "image/png").ok).toBe(true);
    const opaco = checkLogo(png(2), "image/png");
    expect(opaco.ok).toBe(false);
    if (!opaco.ok) expect(opaco.error).toMatch(/transparente/);
  });

  it("rechaza lo que no es SVG ni PNG, y lo vacío o pesado", () => {
    expect(checkLogo(Buffer.from("GIF89a..."), "image/gif").ok).toBe(false);
    expect(checkLogo(Buffer.from("no soy png"), "image/png").ok).toBe(false);
    expect(checkLogo(Buffer.alloc(0), "image/svg+xml").ok).toBe(false);
    expect(checkLogo(Buffer.concat([svg(""), Buffer.alloc(LOGO_MAX_BYTES)]), "image/svg+xml").ok).toBe(false);
  });
});

describe("data URL", () => {
  it("lee base64 y texto plano", () => {
    const b64 = parseDataUrl(`data:image/png;base64,${Buffer.from("hola").toString("base64")}`);
    expect(b64).toEqual({ mime: "image/png", bytes: Buffer.from("hola") });
    const plano = parseDataUrl("data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E");
    expect(plano?.bytes.toString()).toBe("<svg></svg>");
  });

  it("devuelve null si no es una data URL", () => {
    expect(parseDataUrl("https://x/y.png")).toBeNull();
  });
});
