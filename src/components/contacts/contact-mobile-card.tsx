"use client";

import Link from "next/link";
import { CalendarDays, ChevronRight, Mail, Phone } from "@/components/icons";
import { Checkbox } from "@/components/ui/checkbox";
import { WhatsAppTrigger } from "@/components/whatsapp/contact/whatsapp-contact";
import type { WaCountry } from "@/lib/whatsapp/phone";
import { cn } from "@/lib/utils";

/**
 * La tarjeta de un contacto en las listas del celular (Clientes, Leads).
 *
 * Pensada para el uso en la calle, con una mano: toda la tarjeta abre la ficha, y
 * las acciones de todos los días —llamar, escribir, agendar la visita— son botones
 * de 44px abajo, al alcance del pulgar. Antes eran íconos de 14px y un botón de
 * 32px en la esquina, y se erraban seguido.
 *
 * La tarjeta entera es un link "estirado" (absolute inset-0) por debajo del
 * contenido, así los botones y links de adentro no quedan anidados en otro link.
 */
export function ContactMobileCard({
  href,
  onOpen,
  code,
  title,
  subtitle,
  children,
  phone,
  whatsapp,
  onEmail,
  visitHref,
  selection,
}: {
  /** La ficha. Si la lista no tiene ficha (Instaladores), `onOpen` en su lugar. */
  href?: string;
  onOpen?: () => void;
  /** C-0001, L-0001… */
  code: string;
  title: string;
  subtitle?: string | null;
  /** Badges, ciudad, montos: lo que cada lista quiera mostrar debajo del nombre. */
  children?: React.ReactNode;
  phone?: string | null;
  whatsapp?: { number: string; name: string; contactId: string; country?: WaCountry } | null;
  onEmail?: (() => void) | null;
  /** La ficha con el diálogo de visita ya abierto. */
  visitHref?: string;
  /** El tilde del envío masivo de WhatsApp (Leads, Clientes). Sin esto, no aparece. */
  selection?: { checked: boolean; onToggle: (e: React.MouseEvent) => void; label: string };
}) {
  return (
    <div className="relative rounded-lg border bg-card transition-colors active:bg-muted/60">
      {href ? (
        <Link href={href} className="absolute inset-0 z-0 rounded-lg" aria-label={`Ver ${title}`} />
      ) : onOpen ? (
        <button type="button" onClick={onOpen} className="absolute inset-0 z-0 rounded-lg" aria-label={`Ver ${title}`} />
      ) : null}

      <div className="pointer-events-none relative z-10 flex items-start gap-2 px-3 pt-2.5 pb-2">
        {selection && (
          <Checkbox checked={selection.checked} onClick={selection.onToggle} aria-label={selection.label} className="mt-1" />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-sm font-medium">
            <span className="mr-1.5 font-mono text-xs text-muted-foreground">{code}</span>
            {title}
          </p>
          {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          {children && (
            <div className="space-y-1 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">{children}</div>
          )}
        </div>
        {(href || onOpen) && <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
      </div>

      <div className="relative z-10 grid auto-cols-fr grid-flow-col border-t">
        {phone && (
          <a href={`tel:${phone}`} className={actionClass} aria-label={`Llamar a ${title}`} title={phone}>
            <Phone className="h-4 w-4" />
            Llamar
          </a>
        )}
        {whatsapp && (
          <WhatsAppTrigger
            contactId={whatsapp.contactId}
            number={whatsapp.number}
            name={whatsapp.name}
            country={whatsapp.country}
            className={actionClass}
            title={`WhatsApp a ${title}`}
          >
            <WhatsAppGlyph />
            WhatsApp
          </WhatsAppTrigger>
        )}
        {onEmail && (
          <button type="button" onClick={onEmail} className={actionClass} aria-label={`Email a ${title}`}>
            <Mail className="h-4 w-4" />
            Email
          </button>
        )}
        {visitHref && (
          <Link href={visitHref} className={actionClass} aria-label={`Agendar visita a ${title}`}>
            <CalendarDays className="h-4 w-4" />
            Visita
          </Link>
        )}
      </div>
    </div>
  );
}

const actionClass = cn(
  "flex min-h-11 items-center justify-center gap-1.5 px-1 text-xs font-medium text-foreground [&_svg]:shrink-0",
  "transition-colors active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  "[&:not(:first-child)]:border-l",
);

function WhatsAppGlyph() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="text-whatsapp">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347zm-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884zm8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
    </svg>
  );
}
