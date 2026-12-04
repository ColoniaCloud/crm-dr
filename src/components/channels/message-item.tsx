"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Bot, Loader2, MoreHorizontal, Pencil, RefreshCw, Trash2 } from "@/components/icons";
import { CardView } from "@/components/agents/agent-chat";
import type { ChatCard } from "@/components/agents/types";
import { cn } from "@/lib/utils";
import { decodeMentions, parseContent } from "@/lib/channels/mentions";
import type { ChannelMessageDto } from "@/lib/channels/types";
import { initials, type TeamUser } from "./api";
import { Composer } from "./composer";

const time = (iso: string) => new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });

/**
 * Un mensaje. Si sigue a otro de la misma persona de hace menos de 5 minutos va
 * "pegado" (sin avatar ni nombre), como en cualquier chat de equipo.
 *
 * Los de un agente llevan la marca "agente", pasan por "escribiendo…" mientras
 * se preparan, muestran sus tarjetas con botón y, si fallaron, "Reintentar".
 */
export function MessageItem({
  message: m,
  grouped,
  names,
  meId,
  candidates,
  onEdit,
  onDelete,
  onRetry,
  onCardChanged,
}: {
  message: ChannelMessageDto;
  grouped: boolean;
  names: Record<string, string>;
  meId: string;
  candidates: TeamUser[];
  onEdit: (id: string, content: string) => Promise<boolean>;
  onDelete: (id: string) => void;
  onRetry: (id: string) => Promise<void>;
  onCardChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const hasActions = !m.deleted && (m.canEdit || m.canDelete);
  const agentId = m.authorAgentId;

  return (
    <div className={cn("group relative flex gap-3 rounded-md px-2 hover:bg-muted/40", grouped ? "py-0.5" : "mt-2 py-1")}>
      <div className="w-8 shrink-0">
        {!grouped &&
          (agentId ? (
            <span className="flex size-8 items-center justify-center rounded-lg bg-icon-chip" aria-hidden>
              <Bot className="size-4 text-primary" />
            </span>
          ) : (
            <span className="flex size-8 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
              {initials(m.authorName)}
            </span>
          ))}
      </div>

      <div className="min-w-0 flex-1">
        {!grouped && (
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-semibold">{m.authorName}</span>
            {agentId && (
              <span className="rounded bg-primary/10 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-primary">
                agente
              </span>
            )}
            <span className="text-[11px] text-muted-foreground">{time(m.createdAt)}</span>
            {m.costUsd !== null && m.costUsd > 0 && (
              <span className="text-[11px] text-muted-foreground" title="Lo que costó esta respuesta (lo ve quien configura el agente)">
                · US$ {m.costUsd.toFixed(4)}
              </span>
            )}
          </p>
        )}

        {editing ? (
          <div className="py-1">
            <Composer
              candidates={candidates}
              placeholder="Editar mensaje"
              initial={decodeMentions(m.content, names)}
              autoFocus
              onCancel={() => setEditing(false)}
              onSubmit={async (content) => {
                const ok = await onEdit(m.id, content);
                if (ok) setEditing(false);
                return ok;
              }}
            />
            <p className="mt-1 text-[11px] text-muted-foreground">Enter guarda · Escape cancela</p>
          </div>
        ) : m.deleted ? (
          <p className="text-sm italic text-muted-foreground">Mensaje eliminado</p>
        ) : m.status === "PENDING" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" /> {m.authorName} está escribiendo…
          </p>
        ) : m.status === "FAILED" ? (
          <div className="space-y-1.5">
            <p className="text-sm text-destructive">No pude responder{m.error ? `: ${m.error}` : "."}</p>
            {m.canRetry && (
              <Button
                size="sm"
                variant="outline"
                disabled={retrying}
                onClick={async () => {
                  setRetrying(true);
                  await onRetry(m.id);
                  setRetrying(false);
                }}
              >
                {retrying ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                Reintentar
              </Button>
            )}
          </div>
        ) : (
          <p className="whitespace-pre-wrap break-words text-sm">
            <Content content={m.content} names={names} meId={meId} bold={Boolean(agentId)} />
            {m.edited && <span className="ml-1 text-[11px] text-muted-foreground">(editado)</span>}
          </p>
        )}

        {agentId && m.status === "DONE" && m.cards.length > 0 && (
          <div className="mt-2 max-w-xl space-y-2">
            {m.cards.map((card, i) => (
              <CardView
                key={i}
                card={card as unknown as ChatCard}
                agent={{ id: agentId, permissions: m.agentPermissions ?? { approve: false, configure: false, chat: false } }}
                onChanged={onCardChanged}
              />
            ))}
          </div>
        )}
      </div>

      {grouped && !editing && (
        <span className="absolute left-2 top-1 hidden w-8 text-center text-[10px] text-muted-foreground group-hover:block">
          {time(m.createdAt)}
        </span>
      )}

      {hasActions && !editing && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 data-[state=open]:opacity-100"
              aria-label="Acciones del mensaje"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {m.canEdit && (
              <DropdownMenuItem onSelect={() => setEditing(true)}>
                <Pencil /> Editar
              </DropdownMenuItem>
            )}
            {m.canDelete && (
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onDelete(m.id)}>
                <Trash2 /> Borrar
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** `**así**` en negrita: lo usan los agentes, igual que en su chat propio. */
function Bold({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
        p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>
      )}
    </>
  );
}

function Content({
  content,
  names,
  meId,
  bold,
}: {
  content: string;
  names: Record<string, string>;
  meId: string;
  bold?: boolean;
}) {
  return (
    <>
      {parseContent(content).map((p, i) => {
        if (p.kind === "text") return bold ? <Bold key={i} text={p.text} /> : <span key={i}>{p.text}</span>;
        if (p.kind === "mention") {
          const me = p.userId === meId;
          return (
            <span
              key={i}
              className={cn(
                "rounded px-0.5 font-medium",
                me ? "bg-amber-200/70 text-foreground dark:bg-amber-500/30" : "bg-primary/10 text-primary"
              )}
            >
              @{names[p.userId] ?? "alguien"}
            </span>
          );
        }
        // <a> y no <Link>: los de registros pasan por una ruta de API que redirige.
        const external = /^https?:/.test(p.href);
        return (
          <a
            key={i}
            href={p.href}
            {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
            className="text-primary underline underline-offset-2"
          >
            {p.text}
          </a>
        );
      })}
    </>
  );
}
