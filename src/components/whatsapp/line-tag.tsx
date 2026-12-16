import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Un color por línea para reconocer de cuál es una plantilla de un vistazo:
 * rosa para WPP Nati y amarillo para WPP Carlos. Una línea nueva sin color acá
 * se ve neutra hasta que se le asigne uno.
 */
const COLORS: Record<string, string> = {
  nati: "border-pink-500/40 bg-pink-500/15 text-pink-700 dark:text-pink-300",
  carlos: "border-yellow-500/40 bg-yellow-500/15 text-yellow-700 dark:text-yellow-300",
};

export function LineTag({ lineKey, label, className }: { lineKey: string; label: string; className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn("shrink-0", COLORS[lineKey] ?? "border-border bg-muted text-muted-foreground", className)}
    >
      {label}
    </Badge>
  );
}
