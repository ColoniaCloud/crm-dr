import { Building2, Car, Layers } from "@/components/icons";

const CATEGORY_ICON: Record<string, { label: string; Icon: typeof Car; tone: string }> = {
  ARCHITECTURAL: { label: "Arquitectónica", Icon: Building2, tone: "bg-violet-500/15 text-violet-600 dark:text-violet-300" },
  AUTOMOTIVE: { label: "Automotriz", Icon: Car, tone: "bg-sky-500/15 text-sky-600 dark:text-sky-300" },
  PPF: { label: "PPF", Icon: Layers, tone: "bg-amber-500/15 text-amber-600 dark:text-amber-300" },
};

/** La categoría del producto como ícono: edificio violeta (arquitectura), auto celeste (automotriz). */
export function CategoryIcon({ category, className = "" }: { category: string; className?: string }) {
  const cfg = CATEGORY_ICON[category];
  const label = cfg?.label ?? category;
  const Icon = cfg?.Icon ?? Layers;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex h-8 w-8 items-center justify-center rounded-lg ${cfg?.tone ?? "bg-muted text-muted-foreground"} ${className}`}
    >
      <Icon size={17} aria-hidden />
    </span>
  );
}
