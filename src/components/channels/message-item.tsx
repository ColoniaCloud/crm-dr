"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MoreHorizontal, Pencil, Trash2 } from "@/components/icons";
import { cn } from "@/lib/utils";
import { decodeMentions, parseContent } from "@/lib/channels/mentions";
import type { ChannelMessageDto } from "@/lib/channels/types";
import { initials, type TeamUser } from "./api";
import { Composer } from "./composer";

const time = (iso: string) => new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });

/**
 * Un mensaje. Si sigue a otro de la misma persona de hace menos de 5 minutos va
 * "pegado" (sin avatar ni nombre), como en cualquier chat de equipo.
 */
export function MessageItem({
  message: m,
  grouped,
  names,
  meId,
  candidates,
  onEdit,
  onDelete,
}: {
  message: ChannelMessageDto;
  grouped: boolean;
  names: Record<string, string>;
  meId: string;
  candidates: TeamUser[];
  onEdit: (id: string, content: string) => Promise<boolean>;
  onDelete: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const hasActions = !m.deleted && (m.canEdit || m.canDelete);

  return (
    <div className={cn("group relative flex gap-3 rounded-md px-2 hover:bg-muted/40", grouped ? "py-0.5" : "mt-2 py-1")}>
      <div className="w-8 shrink-0">
        {!grouped && (
          <span className="flex size-8 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
            {initials(m.authorName)}
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {!grouped && (
          <p className="flex items-baseline gap-2">
            <span className="text-sm font-semibold">{m.authorName}</span>
            <span className="text-[11px] text-muted-foreground">{time(m.createdAt)}</span>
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
        ) : (
          <p className="whitespace-pre-wrap break-words text-sm">
            <Content content={m.content} names={names} meId={meId} />
            {m.edited && <span className="ml-1 text-[11px] text-muted-foreground">(editado)</span>}
          </p>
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

function Content({ content, names, meId }: { content: string; names: Record<string, string>; meId: string }) {
  return (
    <>
      {parseContent(content).map((p, i) => {
        if (p.kind === "text") return <span key={i}>{p.text}</span>;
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
