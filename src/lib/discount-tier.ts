import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/utils";
import { WHERE_COMPRADOR } from "@/lib/contact-types";
import { describeTag } from "@/lib/discount-tag-calc";

type TierChange = { ok: true; log: string } | { ok: false; error: string; status: number };

/**
 * Si se le puede poner (o quitar) este escalafón de descuento a este cliente.
 *
 * Un OPERATOR solo mueve a un cliente entre los escalafones marcados «lo asigna
 * un operador». Eso vale en los dos sentidos: tampoco puede sacar a alguien de
 * uno alto, porque después no podría volver a ponerlo.
 */
export async function resolveTierChange(
  contactId: string,
  tierId: string | null,
  role: string | undefined
): Promise<TierChange> {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, ...WHERE_COMPRADOR },
    select: { firstName: true, lastName: true, company: true, discountTag: true },
  });
  if (!contact) return { ok: false, error: "Cliente no encontrado", status: 404 };

  const tier = tierId ? await prisma.discountTag.findUnique({ where: { id: tierId } }) : null;
  if (tierId && (!tier || !tier.active || tier.level === null)) {
    return { ok: false, error: "Ese escalafón no existe o está desactivado", status: 400 };
  }

  const actual = contact.discountTag;
  if (!isAdminRole(role)) {
    const reservado = [tier, actual].find((t) => t && !t.operatorCanAssign);
    if (reservado) {
      return {
        ok: false,
        error: `El escalafón ${reservado.name} solo lo puede asignar o quitar un administrador`,
        status: 403,
      };
    }
  }

  const nombre = contact.company || `${contact.firstName} ${contact.lastName}`.trim();
  const texto = (t: typeof tier) => (t ? describeTag(t) : "sin escalafón");
  return {
    ok: true,
    log: `Cambió el escalafón de descuento de "${nombre}": ${texto(actual)} → ${texto(tier)}`,
  };
}
