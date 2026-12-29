import { createLogger } from "@/lib/logger";

const log = createLogger("lib/api-key-last-used");

/**
 * Anota el último uso de una api key sin que un fallo corte el pedido.
 *
 * `lastUsedAt` es un dato informativo de /settings, pero se escribe en el
 * camino de autenticación. kristall-web pide varios datos a la vez para armar
 * una pantalla: si dos llamadas intentan anotarlo juntas, MariaDB rechaza una
 * con el error 1020 («Record has changed since last read»). Si ese rechazo se
 * propaga, un pedido con la key válida termina en 500 y el Cliente ve «No
 * pudimos cargar tus datos». Perder una anotación no importa: la otra llamada
 * escribió prácticamente la misma hora.
 */
export async function anotarUltimoUso(escribir: () => Promise<unknown>): Promise<void> {
  try {
    await escribir();
  } catch (err) {
    log.warn({ err }, "No se pudo anotar el último uso de una api key");
  }
}
