import type { Prisma } from "@prisma/client";

/**
 * La búsqueda de las listas de contactos (Leads, Clientes, Instaladores).
 *
 * Antes cada lista armaba un `OR` de «contiene el texto entero» sobre cada
 * campo. Eso fallaba con lo que la gente escribe de verdad:
 *   - un nombre completo («Juan Perez»): nombre y apellido son campos distintos,
 *     ningún campo contiene las dos palabras juntas;
 *   - el código que muestra la lista («L-3888», «C-0012»);
 *   - un teléfono pegado sin los espacios o guiones con que se guardó.
 *
 * Ahora el texto se parte en palabras y cada palabra tiene que aparecer en
 * algún campo (Y entre palabras, O entre campos).
 */

/** Más palabras que esto no ayudan a encontrar a nadie y encarecen la consulta. */
const MAX_TERMS = 6;

/** «L-3888», «c0012», «L 12»: el código que muestra la lista. */
const CODE = /^[lc][-\s]?(\d{1,9})$/i;

/** Solo dígitos: un código sin letra o parte de un teléfono. */
const DIGITS = /^\d+$/;

/** Dígitos con los separadores habituales de un teléfono (+, paréntesis, guiones, puntos). */
const PHONELIKE = /^\+?\d[\d().-]*$/;

/** Las palabras de la búsqueda, sin vacíos y con tope. */
export function searchTerms(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_TERMS);
}

/** Qué número de ficha (`leadNumber`) puede estar pidiendo esta palabra, o null si no parece un código. */
export function leadNumberOf(term: string): number | null {
  const coded = CODE.exec(term);
  if (coded) return Number(coded[1]);
  // Un número suelto de 1 o 2 cifras es casi seguro parte de un teléfono, no un código.
  if (DIGITS.test(term) && term.length >= 3 && term.length <= 9) return Number(term);
  return null;
}

/** Condiciones para el `AND` del `where`: una por palabra, cada una un `OR` entre los campos. */
export function contactSearchConditions(raw: string | null | undefined): Prisma.ContactWhereInput[] {
  return searchTerms(raw).map((term) => {
    const fields: Prisma.ContactWhereInput[] = [
      { firstName: { contains: term } },
      { lastName: { contains: term } },
      { company: { contains: term } },
      { email: { contains: term } },
      { phone: { contains: term } },
      { whatsapp: { contains: term } },
      // El id interno solo si se pega completo: el fragmento daba coincidencias al azar.
      { id: term },
    ];

    // Si parece un teléfono, también se busca contra el normalizado (solo dígitos): así «+54 (11) 4444-5555»
    // o «1144445555» encuentran lo que se guardó con otro formato.
    if (PHONELIKE.test(term)) {
      const digits = term.replace(/\D/g, "");
      if (digits.length >= 3) fields.push({ phoneE164: { contains: digits } });
    }

    const number = leadNumberOf(term);
    if (number !== null) fields.push({ leadNumber: number });

    return { OR: fields };
  });
}
