import { prisma } from "@/lib/prisma";
import { lineSlug, logoVersion, type LogoMime } from "@/lib/web-line-logo";

/**
 * Las líneas del catálogo web y sus logos en la base (tabla `web_lines`).
 * La validación y el slug están en web-line-logo.ts; esto es solo lectura y
 * escritura.
 *
 * El slug no es @unique en la base (frenaría el `db push` del deploy): se
 * respeta acá, buscando antes de crear. Si alguna vez quedaran dos filas con
 * el mismo slug, manda la del logo más nuevo.
 */

export interface WebLineSummary {
  name: string;
  slug: string;
  /** Productos que la usan. 0 = línea creada solo para cargarle el logo. */
  products: number;
  /** Cambia con cada subida. Null = sin logo en el CRM. */
  logoVersion: string | null;
}

async function findBySlug(slug: string) {
  return prisma.webLine.findFirst({
    where: { slug },
    orderBy: [{ logoUpdatedAt: "desc" }, { createdAt: "asc" }],
  });
}

/** Líneas que usa algún producto, con el estado de su logo, ordenadas por nombre. */
export async function listWebLines(): Promise<WebLineSummary[]> {
  const [groups, versionBySlug] = await Promise.all([
    prisma.product.groupBy({ by: ["webLine"], where: { webLine: { not: null } }, _count: { _all: true } }),
    logoVersionsBySlug(),
  ]);

  const bySlug = new Map<string, WebLineSummary & { nameCount: number }>();
  for (const g of groups) {
    const name = g.webLine?.trim();
    if (!name) continue;
    const slug = lineSlug(name);
    if (!slug) continue;
    const count = g._count._all;
    const prev = bySlug.get(slug);
    // Dos escrituras de la misma línea («Keram X» y «KeramX») son una sola en la
    // web: se muestra la que usan más productos.
    if (prev) {
      prev.products += count;
      if (count > prev.nameCount) { prev.name = name; prev.nameCount = count; }
      continue;
    }
    bySlug.set(slug, { name, slug, products: count, nameCount: count, logoVersion: versionBySlug.get(slug) ?? null });
  }
  return [...bySlug.values()]
    .map(({ name, slug, products, logoVersion }) => ({ name, slug, products, logoVersion }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/** Versión del logo de cada línea que tiene uno en el CRM. */
export async function logoVersionsBySlug(): Promise<Map<string, string>> {
  const rows = await prisma.webLine.findMany({
    where: { logoUpdatedAt: { not: null } },
    select: { slug: true, logoUpdatedAt: true },
    orderBy: { logoUpdatedAt: "asc" },
  });
  return new Map(rows.map((r) => [r.slug, logoVersion(r.logoUpdatedAt!)]));
}

export async function getLineLogo(slug: string): Promise<{ mime: string; bytes: Buffer; version: string } | null> {
  const row = await findBySlug(slug);
  if (!row?.logo || !row.logoMime || !row.logoUpdatedAt) return null;
  return { mime: row.logoMime, bytes: Buffer.from(row.logo), version: logoVersion(row.logoUpdatedAt) };
}

export async function saveLineLogo(name: string, mime: LogoMime, bytes: Buffer): Promise<{ slug: string; version: string }> {
  const slug = lineSlug(name);
  const now = new Date();
  const data = { name: name.trim().slice(0, 100), logoMime: mime, logo: new Uint8Array(bytes), logoUpdatedAt: now };
  const existing = await findBySlug(slug);
  if (existing) await prisma.webLine.update({ where: { id: existing.id }, data });
  else await prisma.webLine.create({ data: { slug, ...data } });
  return { slug, version: logoVersion(now) };
}

/** Saca el logo del CRM: la web vuelve a su archivo fijo, si tiene uno. */
export async function deleteLineLogo(slug: string): Promise<boolean> {
  const { count } = await prisma.webLine.updateMany({
    where: { slug, logoUpdatedAt: { not: null } },
    data: { logo: null, logoMime: null, logoUpdatedAt: null },
  });
  return count > 0;
}
