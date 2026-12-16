import { readFileSync } from "node:fs";
import { join } from "node:path";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { BRAND } from "@/lib/brand";
import { DM_SANS_BOLD, DM_SANS_REGULAR } from "@/lib/pdf-fonts/brand-fonts";
import { TITLES } from "@/lib/price-list-titles";
import type { PriceList, PriceListRow } from "@/lib/price-list";

/**
 * El PDF de la lista de precios: A4 horizontal, una hoja para Automotriz y otra
 * para Arquitectura. Tabla corrida como una planilla, con el estilo de la guía de
 * marca (cabecera negra, primera columna con tinte, títulos en Clash Display y
 * texto en DM Sans).
 */

type RGB = [number, number, number];
const BLACK: RGB = [0, 0, 0];
const INK: RGB = [26, 26, 26];
const MUTED: RGB = [112, 112, 108];
const GRID: RGB = [222, 222, 218];
const TINT: RGB = [245, 245, 243];
const RED: RGB = [235, 52, 57];
/** Rojo para texto chico sobre blanco: el de la bandera no llega de contraste. */
const RED_TEXT: RGB = [204, 0, 0];
const YELLOW: RGB = [255, 218, 44];

const M = 14;
const TABLE_TOP = 38;
/** Desde acá para abajo es el pie. */
const TABLE_BOTTOM = 172;
const HEAD_H = 11;

const BODY = "DMSans";

export const PRICE_LIST_CONTACT = {
  address: "Av. Juan B. Justo 2918, CABA",
  whatsapp: "+54 9 11 6048-4312",
  whatsappUrl: "https://wa.me/5491160484312",
  web: BRAND.websiteLabel,
  email: BRAND.salesEmail,
} as const;

const TZ = "America/Argentina/Buenos_Aires";
const longDate = (d: Date) =>
  new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: TZ }).format(d);
const shortDate = (d: Date) =>
  new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ }).format(d);

const meters = (n: number | null) =>
  n === null ? "—" : `${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })} m`;

function price(n: number | null, currency: PriceList["currency"], empty: string): string {
  if (n === null) return empty;
  const decimals = currency === "USD" && !Number.isInteger(n) ? 2 : 0;
  const value = n.toLocaleString("es-AR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return currency === "USD" ? `USD ${value}` : `$ ${value}`;
}

let logoCache: string | null | undefined;
function logo(): string | null {
  if (logoCache !== undefined) return logoCache;
  try {
    logoCache = `data:image/png;base64,${readFileSync(join(process.cwd(), "public", "LogoPlano.png")).toString("base64")}`;
  } catch {
    logoCache = null;
  }
  return logoCache;
}

function registerFonts(doc: jsPDF) {
  const add = (file: string, data: string, family: string, style: "normal" | "bold") => {
    doc.addFileToVFS(file, data);
    doc.addFont(file, family, style);
  };
  add("DMSans-Regular.ttf", DM_SANS_REGULAR, BODY, "normal");
  add("DMSans-Bold.ttf", DM_SANS_BOLD, BODY, "bold");
}

/** El título de la hoja (ver price-list-titles.ts), alineado a la derecha. */
function drawTitle(doc: jsPDF, section: keyof typeof TITLES, right: number, baseline: number, points: number) {
  const { width, ops } = TITLES[section];
  const unit = (points * 25.4) / 72 / 1000;
  const left = right - width * unit;
  doc.setFillColor(...BLACK);
  doc.path(ops.map(([op, c]) => ({ op, c: c.map((v, i) => (i % 2 ? baseline - v * unit : left + v * unit)) })));
  doc.fill();
}

function drawHeader(doc: jsPDF, section: keyof typeof TITLES, subtitle: string) {
  const W = doc.internal.pageSize.getWidth();
  const img = logo();
  if (img) {
    // 2222×371 px.
    doc.addImage(img, "PNG", M, 13, 64, 64 * (371 / 2222), "logo", "MEDIUM");
  } else {
    doc.setFont(BODY, "bold");
    doc.setFontSize(20);
    doc.setTextColor(...BLACK);
    doc.text(BRAND.name, M, 21);
  }

  drawTitle(doc, section, W - M, 20, 24);
  doc.setFont(BODY, "normal");
  doc.setFontSize(9);
  doc.setTextColor(...MUTED);
  doc.text(subtitle, W - M, 27, { align: "right" });

  // La bandera de la marca: un filete negro a todo el ancho que termina en rojo y amarillo.
  const y = 32;
  const flag = 18;
  doc.setFillColor(...BLACK);
  doc.rect(M, y, W - 2 * M - 2 * flag, 1.2, "F");
  doc.setFillColor(...RED);
  doc.rect(W - M - 2 * flag, y, flag, 1.2, "F");
  doc.setFillColor(...YELLOW);
  doc.rect(W - M - flag, y, flag, 1.2, "F");
}

/** La aclaración de la venta en pesos, justo abajo de la tabla. */
function drawPesosNotice(doc: jsPDF, y: number) {
  const before = "La venta en pesos está sujeta a la cotización del día del dólar BNA. Podés consultar los precios en pesos en ";
  doc.setFont(BODY, "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(...INK);
  doc.text(before, M, y);
  const x = M + doc.getTextWidth(before);
  doc.setFont(BODY, "bold");
  doc.text(BRAND.websiteLabel, x, y);
  const width = doc.getTextWidth(BRAND.websiteLabel);
  doc.link(x, y - 3.5, width, 5, { url: BRAND.website });
  doc.setFont(BODY, "normal");
  doc.text(".", x + width, y);
}

function drawFooter(doc: jsPDF, note: string, page: number, pages: number) {
  const W = doc.internal.pageSize.getWidth();

  drawPesosNotice(doc, 177.5);

  doc.setFont(BODY, "normal");
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  doc.text(note, M, 182.5);
  doc.text(`Hoja ${page} de ${pages}`, W - M, 182.5, { align: "right" });

  doc.setDrawColor(...BLACK);
  doc.setLineWidth(0.3);
  doc.line(M, 186, W - M, 186);

  const c = PRICE_LIST_CONTACT;
  const cols: { label: string; value: string; x: number; url?: string }[] = [
    { label: "Local", value: c.address, x: M },
    { label: "Web", value: c.web, x: 100, url: BRAND.website },
    { label: "WhatsApp", value: c.whatsapp, x: 164, url: c.whatsappUrl },
    { label: "Ventas", value: c.email, x: 224, url: `mailto:${c.email}` },
  ];
  for (const col of cols) {
    doc.setFont(BODY, "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    doc.text(col.label, col.x, 192);
    doc.setFont(BODY, "bold");
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    doc.text(col.value, col.x, 197.5);
    if (col.url) doc.link(col.x, 189, doc.getTextWidth(col.value), 10, { url: col.url });
  }
}

/** Alto de fila que hace entrar la sección en una hoja, mientras siga siendo legible. */
function rowHeight(rows: number): number {
  // 1 mm de holgura: justo al límite, el redondeo manda la última fila a otra hoja.
  const free = TABLE_BOTTOM - TABLE_TOP - HEAD_H - 1;
  return Math.min(9, Math.max(4.8, free / Math.max(rows, 1)));
}

type TableSize = { h: number; fontSize: number };

const fontFor = (h: number) => (h >= 7.5 ? 10.5 : h >= 6.4 ? 9.5 : h >= 5.4 ? 8.5 : 7.5);

/**
 * Los tamaños a probar, del más cómodo al más apretado. El primero es el que
 * corresponde a la cantidad de filas; si con ese la sección se pasa a otra hoja
 * (hay muchos productos o nombres largos que se parten), se prueba con el
 * siguiente, hasta que entre en una.
 */
function sizesToTry(rows: number): TableSize[] {
  const h = rowHeight(rows);
  return [
    { h, fontSize: fontFor(h) },
    { h: 4.6, fontSize: 7.5 },
    { h: 4.2, fontSize: 7 },
    { h: 3.9, fontSize: 6.5 },
    { h: 3.6, fontSize: 6 },
  ].filter((size, i, all) => i === 0 || size.h < all[i - 1].h);
}

/** Dibuja la tabla en el tamaño más cómodo con el que la sección entra en una sola hoja. */
function drawFittedTable(doc: jsPDF, rows: PriceListRow[], currency: PriceList["currency"]) {
  const sizes = sizesToTry(rows.length);
  const fitting = sizes.find((size) => {
    const trial = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
    registerFonts(trial);
    drawTable(trial, rows, currency, size);
    return trial.getNumberOfPages() === 1;
  });
  drawTable(doc, rows, currency, fitting ?? sizes[sizes.length - 1]);
}

function drawTable(doc: jsPDF, rows: PriceListRow[], currency: PriceList["currency"], { h, fontSize }: TableSize) {
  const PAD = 2.5;
  const LIST_COL = 8;
  const PROMO_COL = 9;

  autoTable(doc, {
    startY: TABLE_TOP,
    margin: { left: M, right: M, top: TABLE_TOP, bottom: doc.internal.pageSize.getHeight() - TABLE_BOTTOM },
    theme: "grid",
    head: [["Nombre del rollo", "Tipo", "VLT", "UVR", "IRR", "Espesor", "Ancho", "Largo", "Precio de lista", "Precio promocional", "Precio por metro", "Garantía"]],
    body: rows.map((r) => [
      r.name,
      r.type ?? "—",
      r.vlt === null ? "—" : `${r.vlt}%`,
      r.uvr === null ? "—" : `${r.uvr}%`,
      r.ir === null ? "—" : `${r.ir}%`,
      r.thickness ?? "—",
      meters(r.width),
      meters(r.length),
      price(r.list, currency, "Consultar"),
      price(r.promo, currency, "—"),
      price(r.meter, currency, "—"),
      r.warrantyYears === null ? "—" : `${r.warrantyYears} ${r.warrantyYears === 1 ? "año" : "años"}`,
    ]),
    styles: {
      font: BODY,
      fontSize,
      textColor: INK,
      lineColor: GRID,
      lineWidth: 0.15,
      valign: "middle",
      minCellHeight: h,
      cellPadding: { top: 0.4, bottom: 0.4, left: PAD, right: PAD },
    },
    headStyles: { fillColor: BLACK, textColor: 255, fontStyle: "bold", fontSize: 8, minCellHeight: HEAD_H, lineColor: BLACK },
    columnStyles: {
      0: { cellWidth: "auto", fontStyle: "bold", fillColor: TINT },
      // Todas las columnas, salvo el nombre, miden lo que mide su contenido (`wrap`):
      // el nombre se queda con el resto del ancho y así no se parte en dos renglones,
      // que es lo que hacía que una sección larga se pasara a una segunda hoja.
      1: { cellWidth: "wrap" },
      2: { cellWidth: "wrap", halign: "right" },
      3: { cellWidth: "wrap", halign: "right" },
      4: { cellWidth: "wrap", halign: "right" },
      5: { cellWidth: "wrap", halign: "right" },
      6: { cellWidth: "wrap", halign: "right" },
      7: { cellWidth: "wrap", halign: "right" },
      8: { cellWidth: "wrap", halign: "right" },
      9: { cellWidth: "wrap", halign: "right" },
      10: { cellWidth: "wrap", halign: "right" },
      11: { cellWidth: "wrap", halign: "right" },
    },
    rowPageBreak: "avoid",
    didParseCell: (data) => {
      // Los títulos de las columnas numéricas, alineados con sus números.
      if (data.section === "head" && data.column.index > 1) data.cell.styles.halign = "right";
      if (data.section !== "body") return;
      const row = rows[data.row.index];
      if (data.column.index === LIST_COL && row.promo !== null) data.cell.styles.textColor = MUTED;
      if (data.column.index === PROMO_COL && row.promo !== null) {
        data.cell.styles.fontStyle = "bold";
        data.cell.styles.textColor = RED_TEXT;
      }
    },
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== LIST_COL) return;
      const row = rows[data.row.index];
      if (row.promo === null || row.list === null) return;
      // El tachado: justo sobre el número, que está alineado a la derecha.
      doc.setFont(BODY, "normal");
      doc.setFontSize(fontSize);
      const width = doc.getTextWidth(data.cell.text.join(""));
      const right = data.cell.x + data.cell.width - PAD;
      const middle = data.cell.y + data.cell.height / 2;
      doc.setDrawColor(...INK);
      doc.setLineWidth(0.3);
      doc.line(right - width - 0.8, middle, right + 0.8, middle);
    },
  });
}

export function buildPriceListPdf(list: PriceList, now = new Date()): Buffer {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
  registerFonts(doc);
  doc.setProperties({ title: `Lista de precios ${BRAND.name}`, author: BRAND.name });

  const subtitle = `Lista de precios al ${longDate(now)}`;
  const note = list.rate
    ? `Precios en pesos, IVA incluido, calculados al dólar oficial BNA $ ${list.rate.venta.toLocaleString("es-AR")} del ${shortDate(new Date(list.rate.fecha))}. Sujetos a cambios sin previo aviso.`
    : "Precios finales en dólares estadounidenses, IVA incluido. Sujetos a cambios sin previo aviso.";

  const sections: [keyof typeof TITLES, PriceListRow[]][] = [
    ["Automotriz", list.automotive],
    ["Arquitectura", list.architectural],
  ];
  /** Qué sección es cada hoja: una sección muy larga ocupa más de una. */
  const pageSections: (keyof typeof TITLES)[] = [];
  sections.forEach(([section, rows], i) => {
    if (i > 0) doc.addPage();
    if (rows.length === 0) {
      doc.setFont(BODY, "normal");
      doc.setFontSize(11);
      doc.setTextColor(...MUTED);
      doc.text(`Todavía no hay productos de ${section.toLowerCase()} publicados en la web.`, M, TABLE_TOP + 8);
    } else {
      drawFittedTable(doc, rows, list.currency);
    }
    while (pageSections.length < doc.getNumberOfPages()) pageSections.push(section);
  });

  pageSections.forEach((section, i) => {
    doc.setPage(i + 1);
    drawHeader(doc, section, subtitle);
    drawFooter(doc, note, i + 1, pageSections.length);
  });

  return Buffer.from(doc.output("arraybuffer"));
}

export function priceListFilename(list: PriceList, now = new Date()): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
  return `lista-de-precios-kristall-${list.currency.toLowerCase()}-${day}.pdf`;
}
