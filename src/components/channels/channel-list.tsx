"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BellOff, ChevronRight, Hash, Lock, MessageSquare, Plus, Search, User } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { ChannelSummary } from "@/lib/channels/types";
import { fold, when } from "./api";

/**
 * La columna izquierda: canales donde uno está, mensajes directos, las
 * conversaciones de fichas que sigue ("Registros") y abajo los canales públicos
 * a los que todavía no se unió ("Explorar").
 */
export function ChannelList({
  channels,
  loading,
  error,
  selected,
  canCreate,
  onSelect,
  onNewChannel,
  onNewDirect,
}: {
  channels: ChannelSummary[];
  loading: boolean;
  error: string | null;
  selected: string | null;
  canCreate: boolean;
  onSelect: (id: string) => void;
  onNewChannel: () => void;
  onNewDirect: () => void;
}) {
  const [query, setQuery] = useState("");
  const [exploreOpen, setExploreOpen] = useState(false);
  const q = fold(query.trim());
  const match = (c: ChannelSummary) => !q || fold(c.title).includes(q);

  const mine = channels.filter((c) => c.kind === "CHANNEL" && c.isMember && match(c));
  const directs = channels.filter((c) => c.kind === "DIRECT" && match(c));
  const records = channels.filter((c) => c.kind === "RECORD" && match(c));
  const explore = channels.filter((c) => c.kind === "CHANNEL" && !c.isMember && match(c));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar canal o persona"
            className="pl-8"
            aria-label="Buscar canales y mensajes directos"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        {loading && channels.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Cargando…</p>}
        {error && <p className="p-6 text-center text-sm text-destructive">{error}</p>}

        <Section
          title="Canales"
          action={canCreate ? { label: "Nuevo canal", onClick: onNewChannel } : undefined}
          empty={
            !loading && !q
              ? canCreate
                ? "Todavía no estás en ningún canal. Creá uno o uníte a uno de Explorar."
                : "Todavía no estás en ningún canal. Uníte a uno de Explorar."
              : undefined
          }
        >
          {mine.map((c) => (
            <Row key={c.id} channel={c} selected={selected === c.id} onSelect={onSelect} />
          ))}
        </Section>

        <Section
          title="Mensajes directos"
          action={{ label: "Nuevo mensaje directo", onClick: onNewDirect }}
          empty={!loading && !q ? "Escribile a alguien del equipo con el +." : undefined}
        >
          {directs.map((c) => (
            <Row key={c.id} channel={c} selected={selected === c.id} onSelect={onSelect} />
          ))}
        </Section>

        {records.length > 0 && (
          <Section title="Registros">
            {records.map((c) => (
              <Row key={c.id} channel={c} selected={selected === c.id} onSelect={onSelect} />
            ))}
          </Section>
        )}

        {explore.length > 0 && (
          <div className="mt-2 px-2">
            <button
              type="button"
              onClick={() => setExploreOpen((v) => !v)}
              aria-expanded={exploreOpen || Boolean(q)}
              className="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:bg-muted/60"
            >
              <ChevronRight className={cn("size-3.5 transition-transform", (exploreOpen || q) && "rotate-90")} />
              Explorar ({explore.length})
            </button>
            {(exploreOpen || q) && (
              <ul>
                {explore.map((c) => (
                  <Row key={c.id} channel={c} selected={selected === c.id} onSelect={onSelect} />
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Section({
  title,
  action,
  empty,
  children,
}: {
  title: string;
  action?: { label: string; onClick: () => void };
  empty?: string;
  children: React.ReactNode[];
}) {
  return (
    <div className="mb-2 px-2">
      <div className="flex items-center justify-between px-2 py-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</span>
        {action && (
          <Button variant="ghost" size="icon" className="size-8" onClick={action.onClick} aria-label={action.label} title={action.label}>
            <Plus className="size-4" />
          </Button>
        )}
      </div>
      {children.length > 0 ? (
        <ul>{children}</ul>
      ) : (
        empty && <p className="px-2 py-1 text-xs text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}

function Row({
  channel: c,
  selected,
  onSelect,
}: {
  channel: ChannelSummary;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const unread = c.unread > 0 && !c.muted;
  const Icon = c.kind === "RECORD" ? MessageSquare : c.kind === "DIRECT" ? User : c.isPrivate ? Lock : Hash;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(c.id)}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted/60",
          selected && "bg-muted",
          !c.isMember && "text-muted-foreground"
        )}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 flex-1 truncate", unread || c.mentions ? "font-semibold" : "font-normal")}>
          {c.title}
        </span>
        {c.muted && <BellOff className="size-3.5 shrink-0 text-muted-foreground" aria-label="Silenciado" />}
        {c.mentions > 0 ? (
          <span
            className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground"
            aria-label={`${c.mentions} ${c.mentions === 1 ? "mención" : "menciones"} sin leer`}
          >
            @{c.mentions > 9 ? "9+" : c.mentions}
          </span>
        ) : unread ? (
          <span
            className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted-foreground/15 px-1.5 text-[11px] font-semibold"
            aria-label={`${c.unread} sin leer`}
          >
            {c.unread > 99 ? "99+" : c.unread}
          </span>
        ) : (
          c.lastMessageAt && <span className="shrink-0 text-[11px] text-muted-foreground">{when(c.lastMessageAt)}</span>
        )}
      </button>
    </li>
  );
}
