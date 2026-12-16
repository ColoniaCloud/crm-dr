import { Badge } from "@/components/ui/badge";
import { webStatus } from "@/lib/web-publish";

type WebStatusInput = Parameters<typeof webStatus>[0];

/**
 * «Publicado» (verde) / «No publicado» (amarillo): si el producto se ve hoy en
 * kristallfilm.com. El tooltip nativo dice por qué no, cuando no está.
 */
export function WebStatusBadge({ product, className = "" }: { product: WebStatusInput; className?: string }) {
  const status = webStatus(product);
  const published = status.state === "published";
  return (
    <Badge
      variant="outline"
      title={published ? "Se ve en kristallfilm.com" : status.state === "unpublished" ? status.reason : undefined}
      className={`whitespace-nowrap border-0 font-medium ${
        published
          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
      } ${className}`}
    >
      {published ? "Publicado" : "No publicado"}
    </Badge>
  );
}
