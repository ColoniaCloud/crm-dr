import { NextResponse } from "next/server";
import { getUsdRate } from "@/lib/exchange-rate";

export const dynamic = "force-dynamic";

/** Dólar oficial del BNA (venta): lo usa el CRM para mostrar los precios en pesos. */
export async function GET() {
  const rate = await getUsdRate();
  if (!rate) return NextResponse.json({ error: "No se pudo obtener la cotización" }, { status: 503 });
  return NextResponse.json(rate);
}
