import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/api-auth";
import { validateBody } from "@/lib/api-validation";
import { logOperatorAction } from "@/lib/notifications";
import { getOperatorDiscountMaxPct, setOperatorDiscountMaxPct } from "@/lib/discount-settings";

const schema = z.object({ pct: z.number().min(0).max(100) });

export async function GET() {
  const gate = await requireRole(["SUPERADMIN"]);
  if (!gate.success) return gate.response;
  return NextResponse.json({ pct: await getOperatorDiscountMaxPct() });
}

export async function PUT(request: Request) {
  const gate = await requireRole(["SUPERADMIN"]);
  if (!gate.success) return gate.response;

  const validation = validateBody(schema, await request.json().catch(() => null));
  if (!validation.success) return validation.response;
  const { pct } = validation.data;

  await setOperatorDiscountMaxPct(pct);
  await logOperatorAction({
    userId: gate.session.user.id,
    action: "UPDATE_OPERATOR_DISCOUNT_LIMIT",
    entityType: "DISCOUNT_TAG",
    description: `Fijó en ${pct}% el descuento a mano máximo de los operadores en el POS`,
    link: "/settings",
  });
  return NextResponse.json({ pct });
}
