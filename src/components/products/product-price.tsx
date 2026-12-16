import { activePromoUsd, formatArs, formatUsd } from "@/lib/pricing";

/** El precio de un producto en un listado: dólares (IVA incluido) y abajo los pesos de hoy. */
export function ProductPrice({
  product,
}: {
  product: { price: number | null; listPriceUsd: number | null; promoPriceUsd: number | null };
}) {
  if (product.listPriceUsd === null) return <span className="font-normal text-muted-foreground">Sin precio</span>;
  const promo = activePromoUsd(product);
  return (
    <span className="inline-flex flex-col tabular-nums">
      <span>
        {formatUsd(promo ?? product.listPriceUsd)}
        {promo !== null && (
          <span className="ml-1.5 text-xs font-normal text-muted-foreground line-through">{formatUsd(product.listPriceUsd)}</span>
        )}
      </span>
      {product.price !== null && <span className="text-xs font-normal text-muted-foreground">{formatArs(product.price)}</span>}
    </span>
  );
}
