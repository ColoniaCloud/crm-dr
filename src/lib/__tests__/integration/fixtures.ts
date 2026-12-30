import { vi } from "vitest";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { notifyAdmins, sendNotification, logOperatorAction } from "@/lib/notifications";
import { notifyNewPurchase } from "@/lib/client-portal";
import { avisarFacturaPendiente } from "@/lib/factura-notify";
import { signMobileToken } from "@/lib/mobile-auth";
import { POST as crearVenta } from "@/app/api/sales/route";
import { PUT as actualizarVenta } from "@/app/api/sales/[id]/route";
import { POST as crearPlan } from "@/app/api/sales/[id]/payment-plan/route";
import { POST as crearVentaMovil } from "@/app/api/mobile/v1/sales/route";
import { POST as accionPresupuesto } from "@/app/api/quotes/[id]/route";

export const avisos = { notifyAdmins, sendNotification, logOperatorAction, notifyNewPurchase, avisarFacturaPendiente };

/** Con el precio en USD 100 y el dólar simulado a 1000, la unidad sale $100.000. */
export const PRECIO = 100_000;

const sufijo = () => randomBytes(6).toString("hex");

export async function usuario(role: "ADMIN" | "SUPERADMIN" | "OPERATOR" = "ADMIN") {
  return prisma.user.create({
    data: { name: `Usuario ${role}`, email: `${sufijo()}@pruebas.local`, password: "x", role },
  });
}

export function sesion(u: { id: string; name: string; role: string }) {
  vi.mocked(auth as unknown as () => Promise<unknown>).mockResolvedValue({
    user: { id: u.id, name: u.name, role: u.role },
  });
}

export async function escalafonCredito(limit: number) {
  const code = sufijo();
  return prisma.creditTier.create({ data: { code, name: `Escalafón ${code}`, limit } });
}

export async function contacto(data: Record<string, unknown> = {}) {
  return prisma.contact.create({
    data: { firstName: "Ana", lastName: `Prueba ${sufijo()}`, type: "CLIENT", ...data },
  });
}

export async function producto(stock: number, data: Record<string, unknown> = {}) {
  return prisma.product.create({
    data: { name: `Lámina ${sufijo()}`, category: "AUTOMOTIVE", stock, listPriceUsd: 100, cost: 40_000, ...data },
  });
}

/** Deja el producto con garantía y `cantidad` rollos sin vender. */
export async function conGarantia(productId: string, cantidad: number) {
  await prisma.warrantyConfig.create({ data: { productId } });
  const lot = await prisma.warrantyLot.create({
    data: { productId, lotNumber: `L-${sufijo()}`, quantity: cantidad },
  });
  for (let i = 1; i <= cantidad; i++) {
    await prisma.warrantyRoll.create({
      data: { lotId: lot.id, productId, fullRollCode: `${lot.lotNumber}-R${i}` },
    });
  }
}

export const linea = (productId: string, quantity = 1) => ({ productId, quantity, unitPrice: PRECIO });

const pedido = (body: unknown, headers: Record<string, string> = {}, method = "POST") =>
  new Request("http://localhost/prueba", {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function responder(res: Response | undefined) {
  if (!res) throw new Error("La ruta no contestó");
  return { status: res.status, body: await res.json() };
}

export const post = {
  venta: async (body: unknown) => responder(await crearVenta(pedido(body))),
  estado: async (id: string, status: string) =>
    responder(await actualizarVenta(pedido({ status }, {}, "PUT"), ctx(id))),
  plan: async (id: string, body: Record<string, unknown> = {}) =>
    responder(
      await crearPlan(
        pedido({ installmentCount: 2, frequency: "MONTHLY", firstDueDate: "2027-02-01", ...body }),
        ctx(id)
      )
    ),
  convertir: async (id: string) => responder(await accionPresupuesto(pedido({ action: "convert" }), ctx(id))),
  movil: async (u: { id: string; name: string; role: string }, body: unknown) => {
    const token = await signMobileToken({ sub: u.id, name: u.name, role: u.role as "ADMIN" });
    return responder(await crearVentaMovil(pedido(body, { Authorization: `Bearer ${token}` })));
  },
};

export async function presupuesto(
  userId: string,
  contactId: string,
  productId: string,
  data: Record<string, unknown> = {}
) {
  return prisma.quote.create({
    data: {
      userId,
      contactId,
      subtotal: PRECIO,
      total: PRECIO,
      exchangeRate: 1000,
      items: { create: [{ productId, quantity: 1, unitPrice: PRECIO, total: PRECIO }] },
      ...data,
    },
  });
}

/** Todo lo que una venta puede haber dejado en la base, para un contacto. */
export async function ventasDe(contactId: string) {
  return prisma.sale.findMany({
    where: { contactId },
    include: {
      items: { include: { costSnapshot: true, warrantyRolls: { include: { installations: true } } } },
      remito: true,
      paymentPlan: { include: { installments: { orderBy: { number: "asc" } } } },
    },
    orderBy: { number: "asc" },
  });
}

export const movimientos = (productId: string) =>
  prisma.stockMovement.findMany({ where: { productId }, orderBy: { stockBefore: "desc" } });

export const stockDe = async (productId: string) =>
  (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;
