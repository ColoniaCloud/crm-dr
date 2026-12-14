import { esDemo } from "@/lib/demo-context";

/**
 * Las líneas de WhatsApp del CRM: cada una es un número de la Cloud API con su
 * propia bandeja.
 *
 *   WPP Carlos — la línea de siempre. Sus ids salen de las variables de entorno
 *                (`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`) y por ella salen
 *                los avisos automáticos (garantías, turnos, invitaciones).
 *   WPP Nati   — un número solo por la API (desde el 2026-11-16; antes estuvo
 *                vinculado a la app de WhatsApp Business del celular), en su
 *                propia cuenta de Meta: tiene sus propias plantillas y su propia
 *                facturación.
 *
 * Todo cuelga de la misma app de Meta, así que el webhook y el token son los
 * mismos; lo que distingue un mensaje de otro es el `phoneNumberId` con que se
 * guardó.
 *
 * Quién ve qué (se decide solo acá, ver `linesFor`):
 *   - quien tiene una línea asignada ve **solo** esa, sea cual sea su rol;
 *   - SUPERADMIN ve todas, cada una por separado;
 *   - el resto (ADMIN) ve la línea principal, como siempre.
 *
 * Mandar plantillas es un permiso aparte y un poco más amplio (`templateLinesFor`):
 * una línea asignada puede sumar otras **solo para enviar plantillas**, sin ver su
 * bandeja, escribir texto libre ni crear o borrar sus plantillas. Es el caso de
 * WPP Nati, que también manda por WPP Carlos.
 *
 * Los ids de una línea no son secretos (el token sí, y sigue en el entorno).
 */

export type WhatsAppLine = {
  /** Va en la URL (`?line=`) y en el selector. */
  key: string;
  label: string;
  /** Id del número en la Cloud API: con qué se manda y qué mensajes son de esta línea. */
  phoneNumberId: string;
  /** Cuenta de WhatsApp (WABA) dueña de las plantillas de esta línea. */
  wabaId: string;
  /** El número visible, sin "+", si se conoce. */
  businessNumber?: string;
  primary: boolean;
  /** Emails de quienes solo pueden usar esta línea. */
  users: string[];
  /**
   * Ids de números que esta línea usó antes. Los mensajes guardados con ellos
   * siguen siendo de esta línea: sin esto, al cambiar de número los chats viejos
   * pasarían a la bandeja principal.
   */
  previousPhoneNumberIds?: string[];
  /**
   * Claves de otras líneas desde las que quienes tienen esta asignada también
   * pueden enviar plantillas (solo enviar: la bandeja ajena no la ven).
   */
  alsoSendsTemplatesFrom?: string[];
};

/** Una línea desde la que se puede enviar una plantilla, como la recibe la pantalla. */
export type TemplateLineInfo = {
  key: string;
  label: string;
  primary: boolean;
  /** Quien pregunta también ve la bandeja de esta línea (puede abrir ahí el chat). */
  inbox: boolean;
};

/** Lo que se le manda a la pantalla: nada de ids de Meta. */
export type WhatsAppLineInfo = {
  key: string;
  label: string;
  primary: boolean;
  /** Conversaciones cuyo último mensaje es del cliente. */
  awaiting: number;
};

const SECONDARY_LINES: Omit<WhatsAppLine, "primary">[] = [
  {
    key: "nati",
    label: "WPP Nati",
    phoneNumberId: "1578594722012702",
    wabaId: "1210976871594819",
    businessNumber: "5491168477185",
    users: ["natalia@kristallfilm.com"],
    alsoSendsTemplatesFrom: ["carlos"],
    // El mismo número cuando estaba vinculado a la app del celular (hasta el 2026-11-16).
    previousPhoneNumberIds: ["925630763976057"],
  },
];

const digits = (value: string | undefined) => (value ?? "").replace(/\D/g, "");

export function primaryLine(): WhatsAppLine {
  return {
    key: "carlos",
    label: "WPP Carlos",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    wabaId: process.env.WHATSAPP_WABA_ID ?? "",
    businessNumber: digits(process.env.WHATSAPP_BUSINESS_NUMBER) || undefined,
    primary: true,
    users: [],
  };
}

/** Las líneas que no son la principal (si el entorno apunta a una de ellas, esa pasa a ser la principal). */
function secondaryLines(): WhatsAppLine[] {
  const primaryId = primaryLine().phoneNumberId;
  return SECONDARY_LINES.filter((l) => l.phoneNumberId !== primaryId).map((l) => ({ ...l, primary: false }));
}

/**
 * Qué líneas puede usar alguien, la primera es la que se le abre por defecto.
 *
 * La asignación manda sobre el rol, y nunca cae a la línea principal: si alguien
 * está asignado a una línea, esa es la única que ve aunque algo esté mal
 * configurado.
 */
export function linesFor(user: { role?: string | null; email?: string | null }): WhatsAppLine[] {
  const email = (user.email ?? "").trim().toLowerCase();
  const assigned = email ? secondaryLines().filter((l) => l.users.includes(email)) : [];
  if (assigned.length) return assigned;

  if (user.role === "SUPERADMIN" && severalLines()) return [primaryLine(), ...secondaryLines()];
  return [primaryLine()];
}

/** En la demostración, o sin la Cloud API configurada, hay una sola línea. */
const severalLines = () => Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID) && !esDemo();

/**
 * Desde qué líneas puede alguien **enviar una plantilla**: las de su bandeja
 * (primero, así la de por defecto no cambia) y las que su línea tenga sumadas.
 */
export function templateLinesFor(user: { role?: string | null; email?: string | null }): WhatsAppLine[] {
  const own = linesFor(user);
  if (!severalLines()) return own;
  const extra = new Set(own.flatMap((l) => l.alsoSendsTemplatesFrom ?? []));
  const added = [primaryLine(), ...secondaryLines()].filter(
    (l) => extra.has(l.key) && !own.some((o) => o.key === l.key)
  );
  return [...own, ...added];
}

/** Está asignado a una línea que no es la principal: no ve su bandeja ni escribe texto libre por ella. */
export function isLineRestricted(user: { role?: string | null; email?: string | null }): boolean {
  return linesFor(user).every((l) => !l.primary);
}

/** Todos los ids de número de una línea: el actual y los que usó antes. */
const idsOf = (line: WhatsAppLine): string[] => [line.phoneNumberId, ...(line.previousPhoneNumberIds ?? [])];

/** A qué línea pertenece un mensaje, por el id del número con que se guardó. */
export function lineOfPhoneNumberId(phoneNumberId: string | null | undefined): WhatsAppLine {
  return secondaryLines().find((l) => idsOf(l).includes(phoneNumberId ?? "")) ?? primaryLine();
}

export function isPrimaryPhoneNumberId(phoneNumberId: string | null | undefined): boolean {
  return lineOfPhoneNumberId(phoneNumberId).primary;
}

/**
 * El filtro de Prisma con los mensajes de una línea.
 *
 * La principal es "todo lo que no es de otra línea" y no "lo que tiene su id":
 * así entran también las filas viejas o de prueba que se guardaron con otro id,
 * y nada queda huérfano sin bandeja.
 */
export function lineWhere(line: WhatsAppLine): { phoneNumberId: string | { in: string[] } | { notIn: string[] } } {
  if (!line.primary) {
    const ids = idsOf(line);
    return { phoneNumberId: ids.length === 1 ? ids[0] : { in: ids } };
  }
  return { phoneNumberId: { notIn: secondaryLines().flatMap(idsOf) } };
}

/**
 * La cuenta cuyas plantillas usa una línea, como la piden `templates.ts` y el
 * cliente de Meta: `""` es la de las variables de entorno (la principal).
 */
export function templatesAccountOf(line: WhatsAppLine): string {
  return line.primary ? "" : line.wabaId;
}

/** Todas las cuentas de plantillas configuradas (la principal es `""`), sin repetir. */
export function allTemplateAccounts(): string[] {
  return [...new Set(["", ...secondaryLines().map(templatesAccountOf)])];
}
