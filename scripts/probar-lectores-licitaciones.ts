/**
 * Prueba los lectores de portales de compras contra los sitios reales, sin
 * tocar la base ni la IA. Solo lee.
 *
 *   npx tsx scripts/probar-lectores-licitaciones.ts [término]
 */
import { PortalSession } from "../src/lib/tenders/http";
import { fetchDetail, listUpcoming, searchByName } from "../src/lib/tenders/readers/comprar";

const term = process.argv[2] ?? "polarizado";

async function probarAvanzado(nombre: string, url: string) {
  try {
    const s = new PortalSession();
    const rows = await searchByName(s, url, term);
    console.log(`\n== ${nombre}: ${rows.length} procesos con «${term}»`);
    for (const r of rows.slice(0, 5)) {
      console.log(`  ${r.processNumber} | ${r.statusRaw} | ${r.openingAt?.toISOString() ?? "-"} | ${r.title.slice(0, 80)} | ${r.buyer}`);
    }
    const conDetalle = rows.find((r) => /adjudic/i.test(r.statusRaw ?? "")) ?? rows[0];
    if (conDetalle) {
      const d = await fetchDetail(s, conDetalle);
      console.log("  detalle:", d ? { ...d, url: d.url.slice(0, 90) } : null);
      const otro = rows.find((r) => r !== conDetalle);
      if (otro) {
        const d2 = await fetchDetail(s, otro);
        console.log("  segundo detalle desde la misma página:", d2 ? d2.url.slice(0, 90) : null);
      }
    }
  } catch (err) {
    console.log(`\n== ${nombre}: ERROR`, err instanceof Error ? err.message : err);
  }
}

async function probarProxima(nombre: string, url: string) {
  try {
    const rows = await listUpcoming(new PortalSession(), url, 3);
    console.log(`\n== ${nombre}: ${rows.length} procesos en las primeras páginas de próxima apertura`);
    for (const r of rows.slice(0, 3)) console.log(`  ${r.processNumber} | ${r.openingAt?.toISOString()} | ${r.title.slice(0, 70)}`);
  } catch (err) {
    console.log(`\n== ${nombre}: ERROR`, err instanceof Error ? err.message : err);
  }
}

async function main() {
  await probarAvanzado("COMPR.AR Nación", "https://comprar.gob.ar/BuscarAvanzado.aspx");
  await probarAvanzado("Buenos Aires Compras (CABA)", "https://www.buenosairescompras.gob.ar/BuscarAvanzado.aspx");
  await probarProxima("COMPR.AR Mendoza", "https://comprar.mendoza.gov.ar/Compras.aspx?qs=W1HXHGHtH10=");
  await probarProxima("COMPR.AR Río Negro", "https://comprar.rionegro.gov.ar/Compras.aspx?qs=W1HXHGHtH10=");
}

main();
