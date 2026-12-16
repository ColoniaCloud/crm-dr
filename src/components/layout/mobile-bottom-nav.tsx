"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  ArrowLeft,
  Building2,
  CalendarDays,
  FileText,
  LayoutDashboard,
  Loader2,
  MoreHorizontal,
  Phone,
  Plus,
  Search,
  UserPlus,
  Users,
} from "@/components/icons";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useSidebar } from "@/components/ui/sidebar";
import { useDebouncedValue } from "@/components/filters/list-filters";
import { irConAccion } from "@/hooks/use-accion";
import { cn } from "@/lib/utils";

/**
 * La barra de abajo del celular. Lo de todos los días queda al alcance del pulgar:
 * Inicio, Clientes, el + para cargar algo, la Agenda, y "Más" abre el menú completo
 * (el mismo de la hamburguesa). Solo en móvil: en escritorio sigue el menú lateral.
 */
export function MobileBottomNav() {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const [createOpen, setCreateOpen] = useState(false);

  const tabs = [
    { label: "Inicio", href: "/", icon: LayoutDashboard, active: pathname === "/" },
    { label: "Clientes", href: "/clients", icon: Users, active: pathname.startsWith("/clients") },
    null, // el +
    { label: "Agenda", href: "/calendar/visits", icon: CalendarDays, active: pathname.startsWith("/calendar") },
  ];

  return (
    <>
      <nav
        aria-label="Navegación principal"
        className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur-sm pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] md:hidden"
      >
        <div className="grid h-16 grid-cols-5">
          {tabs.map((tab) =>
            tab ? (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={tab.active ? "page" : undefined}
                className={cn(tabClass, tab.active ? "text-primary" : "text-muted-foreground")}
              >
                <tab.icon className="h-5 w-5" />
                {tab.label}
              </Link>
            ) : (
              <div key="crear" className="flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  aria-label="Cargar nuevo"
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <Plus className="h-6 w-6" />
                </button>
              </div>
            ),
          )}
          <button
            type="button"
            onClick={() => setOpenMobile(true)}
            className={cn(tabClass, "text-muted-foreground")}
          >
            <MoreHorizontal className="h-5 w-5" />
            Más
          </button>
        </div>
      </nav>

      <QuickCreateSheet open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}

const tabClass =
  "flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors active:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type ContactHit = { id: string; type: "LEAD" | "CLIENT" | "INSTALLER" | "RESELLER"; name: string; sub: string };
type Paso = { kind: "menu" } | { kind: "contacto"; accion: "visita" | "llamada" };

/** La hoja del +: qué cargar. Visita y llamada se cargan sobre un contacto, así que primero se elige cuál. */
function QuickCreateSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const { data: session } = useSession();
  const role = session?.user?.role ?? "OPERATOR";
  const isAdmin = role === "ADMIN" || role === "SUPERADMIN";
  const [paso, setPaso] = useState<Paso>({ kind: "menu" });

  useEffect(() => {
    if (!open) setPaso({ kind: "menu" });
  }, [open]);

  const ir = (path: string, accion: string) => {
    onOpenChange(false);
    irConAccion(router, pathname, path, accion);
  };

  const opciones = [
    { label: "Visita", sub: "Agendar a un lead o cliente", icon: CalendarDays, onClick: () => setPaso({ kind: "contacto", accion: "visita" }) },
    { label: "Llamada", sub: "Registrar una llamada", icon: Phone, onClick: () => setPaso({ kind: "contacto", accion: "llamada" }) },
    { label: "Lead", sub: "Un prospecto nuevo", icon: UserPlus, onClick: () => ir("/leads", "nuevo") },
    { label: "Cliente", sub: "Alta de cliente", icon: Building2, onClick: () => ir("/clients", "nuevo") },
    ...(isAdmin
      ? [{ label: "Presupuesto", sub: "Armar un presupuesto", icon: FileText, onClick: () => ir("/quotes", "nuevo") }]
      : []),
  ];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="bottom-[var(--keyboard-inset,0px)] max-h-[calc(85dvh-var(--keyboard-inset,0px))] overflow-y-auto rounded-t-2xl px-4 pt-5 pb-[calc(1rem+env(safe-area-inset-bottom))]"
      >
        {paso.kind === "menu" ? (
          <>
            <SheetHeader className="text-left">
              <SheetTitle>Cargar nuevo</SheetTitle>
              <SheetDescription className="sr-only">Elegí qué querés cargar.</SheetDescription>
            </SheetHeader>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {opciones.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  onClick={o.onClick}
                  className="flex min-h-16 items-center gap-3 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <o.icon className="h-5 w-5 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{o.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">{o.sub}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <ElegirContacto
            accion={paso.accion}
            onBack={() => setPaso({ kind: "menu" })}
            onPick={(hit) => ir(`/${hit.type === "LEAD" ? "leads" : "clients"}/${hit.id}`, paso.accion)}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ElegirContacto({
  accion,
  onBack,
  onPick,
}: {
  accion: "visita" | "llamada";
  onBack: () => void;
  onPick: (hit: ContactHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [loading, setLoading] = useState(false);
  const debounced = useDebouncedValue(query, 250);

  useEffect(() => {
    const q = debounced.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { results: [] }))
      // Visitas y llamadas viven en la ficha de leads y clientes.
      .then((d: { results?: ContactHit[] }) => setHits((d.results ?? []).filter((h) => h.type === "LEAD" || h.type === "CLIENT")))
      .catch(() => {})
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [debounced]);

  return (
    <>
      <SheetHeader className="flex-row items-center gap-2 space-y-0 text-left">
        <button
          type="button"
          onClick={onBack}
          aria-label="Volver"
          className="-ml-2 flex h-11 w-11 items-center justify-center rounded-md active:bg-muted"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <SheetTitle>{accion === "visita" ? "Visita: ¿a quién?" : "Llamada: ¿a quién?"}</SheetTitle>
        <SheetDescription className="sr-only">Buscá el lead o cliente.</SheetDescription>
      </SheetHeader>
      <div className="relative mt-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          autoFocus
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Nombre, empresa o teléfono"
          className="h-11 w-full rounded-md border border-input bg-background pl-9 pr-9 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {loading && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
      </div>
      <ul className="mt-2 min-h-40 divide-y">
        {hits.map((h) => (
          <li key={h.id}>
            <button
              type="button"
              onClick={() => onPick(h)}
              className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left active:bg-muted"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{h.name}</span>
                {h.sub && <span className="block truncate text-xs text-muted-foreground">{h.sub}</span>}
              </span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                {h.type === "LEAD" ? "Lead" : "Cliente"}
              </span>
            </button>
          </li>
        ))}
        {!loading && debounced.trim().length >= 2 && hits.length === 0 && (
          <li className="py-6 text-center text-sm text-muted-foreground">Ningún lead ni cliente con ese nombre.</li>
        )}
      </ul>
    </>
  );
}
