"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowLeft, BellOff, ExternalLink, Hash, Loader2, Lock, MessageSquare, Settings2, User, Users } from "@/components/icons";
import { canSeeRecordType } from "@/lib/channels/access";
import type { ChannelDetail, ChannelMessageDto, MessagesPage } from "@/lib/channels/types";
import { cn } from "@/lib/utils";
import { api, type TeamUser } from "./api";
import { Composer } from "./composer";
import { MessageItem } from "./message-item";

const POLL_MS = 5000;
const GROUP_MS = 5 * 60 * 1000;

const dayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long" });

/** Quién escribió, para agrupar: una persona o un agente. */
const authorKey = (m: ChannelMessageDto) => m.authorUserId ?? `agent:${m.authorAgentId}`;

/** Junta mensajes por id (lo nuevo pisa a lo viejo) y los ordena por fecha. */
function merge(prev: ChannelMessageDto[], incoming: ChannelMessageDto[]): ChannelMessageDto[] {
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Una conversación: encabezado, mensajes y caja de texto.
 *
 * Al abrir trae los últimos 50; después pregunta cada 5 s (con la pestaña a la
 * vista) qué cambió desde la última respuesta: mensajes nuevos, editados o
 * borrados. Si llega algo y se está mirando el final, lo da por leído.
 */
export function Conversation({
  channelId,
  meId,
  team,
  onBack,
  onChanged,
  onOpenSettings,
  embedded = false,
}: {
  channelId: string;
  meId: string;
  team: TeamUser[];
  onBack: () => void;
  /** Algo cambió que la lista tiene que reflejar (leído, mensaje propio, unirse). */
  onChanged: () => void;
  onOpenSettings: (detail: ChannelDetail) => void;
  /** Abierta desde la ficha del registro (panel lateral): sin "volver" ni link a la ficha. */
  embedded?: boolean;
}) {
  const [detail, setDetail] = useState<ChannelDetail | null>(null);
  const [messages, setMessages] = useState<ChannelMessageDto[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const since = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const isMember = useRef(false);

  const loadDetail = useCallback(async () => {
    const d = await api<ChannelDetail>(`/api/channels/${channelId}`);
    isMember.current = d.isMember;
    setDetail(d);
    return d;
  }, [channelId]);

  const markRead = useCallback(async () => {
    await api(`/api/channels/${channelId}/read`, { method: "POST" }).catch(() => {});
    onChanged();
  }, [channelId, onChanged]);

  // Primera carga: canal y últimos mensajes.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [d, page] = await Promise.all([
          loadDetail(),
          api<MessagesPage>(`/api/channels/${channelId}/messages`),
        ]);
        if (!alive) return;
        setMessages(page.messages);
        setNames(page.names);
        setHasMore(page.hasMore);
        since.current = page.serverTime;
        if (d.isMember) void markRead();
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "No se pudo abrir la conversación");
      }
    })();
    return () => {
      alive = false;
    };
    // markRead cambia con onChanged; solo interesa al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId, loadDetail]);

  const poll = useCallback(async () => {
    if (!since.current) return;
    try {
      const page = await api<MessagesPage>(
        `/api/channels/${channelId}/messages?since=${encodeURIComponent(since.current)}`
      );
      since.current = page.serverTime;
      if (page.messages.length) {
        setMessages((prev) => merge(prev, page.messages));
        setNames((prev) => ({ ...prev, ...page.names }));
        // Lo de otros que llegó o cambió (también la respuesta de un agente que estaba "escribiendo…").
        const fromOthers = page.messages.some((m) => m.authorUserId !== meId);
        if (fromOthers && isMember.current && stickToBottom.current) void markRead();
      }
    } catch {
      // Un corte de red no rompe la pantalla: la próxima vuelta lo vuelve a intentar.
    }
  }, [channelId, meId, markRead]);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [poll]);

  // Al final al abrir y cuando llega algo, salvo que se esté leyendo más arriba.
  useEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const loadOlder = async () => {
    const first = messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    const el = scroller.current;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const page = await api<MessagesPage>(
        `/api/channels/${channelId}/messages?before=${encodeURIComponent(first.createdAt)}`
      );
      stickToBottom.current = false;
      setMessages((prev) => merge(prev, page.messages));
      setNames((prev) => ({ ...prev, ...page.names }));
      setHasMore(page.hasMore);
      // Que lo que se estaba leyendo no salte.
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - fromBottom;
      });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "No se pudieron traer los mensajes anteriores");
    } finally {
      setLoadingOlder(false);
    }
  };

  // Nombres para dibujar menciones recién escritas, hasta que la consulta traiga los del servidor.
  const mentionableNames = Object.fromEntries([...team, ...(detail?.agents ?? [])].map((u) => [u.id, u.name]));

  const send = async (content: string): Promise<boolean> => {
    setActionError(null);
    try {
      const { message: m, replies } = await api<{ message: ChannelMessageDto; replies: ChannelMessageDto[] }>(
        `/api/channels/${channelId}/messages`,
        { method: "POST", json: { content } }
      );
      stickToBottom.current = true;
      // Las respuestas de los agentes llegan en "escribiendo…" y se completan en la consulta periódica.
      setMessages((prev) => merge(prev, [m, ...replies]));
      // Los nombres de las menciones nuevas vienen en la próxima consulta; mientras, del equipo y los agentes.
      setNames((prev) => ({ ...mentionableNames, ...prev }));
      // En un registro, escribir es empezar a seguirlo.
      if (!isMember.current) void loadDetail();
      onChanged();
      return true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "No se pudo enviar");
      return false;
    }
  };

  const edit = async (id: string, content: string): Promise<boolean> => {
    setActionError(null);
    try {
      const m = await api<ChannelMessageDto>(`/api/channels/${channelId}/messages/${id}`, {
        method: "PATCH",
        json: { content },
      });
      setMessages((prev) => merge(prev, [m]));
      setNames((prev) => ({ ...mentionableNames, ...prev }));
      return true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "No se pudo editar");
      return false;
    }
  };

  const remove = async (id: string) => {
    setToDelete(null);
    setActionError(null);
    try {
      await api(`/api/channels/${channelId}/messages/${id}`, { method: "DELETE" });
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, deleted: true, content: "", canEdit: false, canDelete: false } : m)));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "No se pudo borrar");
    }
  };

  const retry = async (id: string) => {
    setActionError(null);
    try {
      const m = await api<ChannelMessageDto>(`/api/channels/${channelId}/messages/${id}/retry`, { method: "POST" });
      setMessages((prev) => merge(prev, [m]));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "No se pudo reintentar");
    }
  };

  const join = async () => {
    setJoining(true);
    setActionError(null);
    try {
      await api(`/api/channels/${channelId}/membership`, { method: "POST" });
      await loadDetail();
      onChanged();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "No te pudiste unir");
    } finally {
      setJoining(false);
    }
  };

  // A quién se puede mencionar: en un canal público, a cualquiera; si no, a los miembros. Nunca a uno mismo.
  // Y a los agentes sumados con los que quien escribe puede chatear (decisión 7), primero.
  const candidates = useMemo(() => {
    if (!detail) return [];
    // En un registro, a cualquiera que pueda ver ese tipo de registro.
    const pool =
      detail.kind === "RECORD"
        ? team.filter((u) => canSeeRecordType(u.role, detail.recordType))
        : detail.kind === "CHANNEL" && !detail.isPrivate
          ? team
          : detail.members;
    const agents: TeamUser[] = detail.agents.filter((a) => a.canMention).map((a) => ({ id: a.id, name: a.name, role: "AGENT" }));
    return [...agents, ...pool.filter((u) => u.id !== meId)];
  }, [detail, team, meId]);

  const isRecord = detail?.kind === "RECORD";
  const Icon = isRecord ? MessageSquare : detail?.kind === "DIRECT" ? User : detail?.isPrivate ? Lock : Hash;
  const archived = detail?.archived ?? false;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className={cn("flex items-center gap-2 border-b px-3 py-2", embedded && "pr-12")}>
        {!embedded && (
          <Button variant="ghost" size="icon" className="md:hidden" onClick={onBack} aria-label="Volver a la lista">
            <ArrowLeft />
          </Button>
        )}
        <Icon className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 truncate font-medium">
            {detail?.title ?? "Cargando…"}
            {detail?.muted && <BellOff className="size-3.5 text-muted-foreground" aria-label="Silenciado" />}
          </p>
          {detail && (
            <p className="truncate text-xs text-muted-foreground">
              {isRecord
                ? `Conversación de la ficha · ${
                    detail.memberCount === 0
                      ? "nadie la sigue todavía"
                      : `${detail.memberCount} ${detail.memberCount === 1 ? "persona la sigue" : "personas la siguen"}`
                  }`
                : detail.description ||
                  (detail.kind === "DIRECT"
                    ? "Mensaje directo"
                    : `${detail.memberCount} ${detail.memberCount === 1 ? "miembro" : "miembros"}`)}
            </p>
          )}
        </div>
        {detail && isRecord && !embedded && detail.recordHref && (
          <Button variant="outline" size="sm" asChild>
            <Link href={detail.recordHref}>
              <ExternalLink />
              <span className="hidden sm:inline">Ver ficha</span>
              <span className="sr-only sm:hidden">Ver la ficha</span>
            </Link>
          </Button>
        )}
        {detail && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenSettings(detail)}
            aria-label={
              detail.kind === "CHANNEL" ? "Miembros y opciones del canal" : isRecord ? "Quiénes la siguen y opciones" : "Miembros y opciones"
            }
          >
            {detail.kind === "CHANNEL" ? <Settings2 /> : <Users />}
            <span className="hidden sm:inline">{detail.kind === "CHANNEL" ? "Canal" : "Opciones"}</span>
          </Button>
        )}
      </header>

      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto px-1 py-3 sm:px-2"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {error && <p className="py-10 text-center text-sm text-destructive">{error}</p>}
        {!error && !detail && (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" /> Cargando…
          </p>
        )}
        {hasMore && (
          <div className="flex justify-center pb-2">
            <Button variant="ghost" size="sm" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder && <Loader2 className="animate-spin" />}
              Ver mensajes anteriores
            </Button>
          </div>
        )}
        {detail && messages.length === 0 && (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            {isRecord ? (
              <p>
                Todavía no hay mensajes sobre <span className="font-medium text-foreground">{detail.title}</span>. Lo que
                escribas queda en la ficha: mencioná con @ a alguien del equipo o a un agente.
              </p>
            ) : detail.kind === "DIRECT" ? (
              <p>Empezá la conversación con {detail.title}.</p>
            ) : (
              <p>
                Este es el comienzo de <span className="font-medium text-foreground">#{detail.title}</span>.
                {detail.description && <> {detail.description}</>}
              </p>
            )}
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt);
          const grouped =
            !newDay &&
            !!prev &&
            !prev.deleted &&
            authorKey(prev) === authorKey(m) &&
            new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < GROUP_MS;
          return (
            <div key={m.id}>
              {newDay && (
                <p className="my-3 flex items-center gap-3 text-xs capitalize text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                  {dayLabel(m.createdAt)}
                </p>
              )}
              <MessageItem
                message={m}
                grouped={grouped}
                names={names}
                meId={meId}
                candidates={candidates}
                onEdit={edit}
                onDelete={setToDelete}
                onRetry={retry}
                onCardChanged={() => void poll()}
              />
            </div>
          );
        })}
      </div>

      <footer className="space-y-2 border-t p-3">
        {actionError && <p className="text-sm text-destructive">{actionError}</p>}
        {archived ? (
          <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            Este canal está archivado: se puede leer, pero no escribir.
          </p>
        ) : detail && !detail.isMember && !isRecord ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2">
            <p className="text-sm text-muted-foreground">Estás viendo #{detail.title}. Uníte para escribir.</p>
            <Button size="sm" onClick={() => void join()} disabled={joining}>
              {joining && <Loader2 className="animate-spin" />}
              Unirme
            </Button>
          </div>
        ) : (
          <Composer
            key={channelId}
            candidates={candidates}
            disabled={!detail || archived}
            placeholder={
              detail
                ? isRecord
                  ? `Escribí sobre ${detail.title} · @ para mencionar a alguien o a un agente`
                  : detail.kind === "DIRECT"
                  ? `Escribile a ${detail.title}`
                  : `Escribí en #${detail.title} · @ para mencionar${detail.agents.some((a) => a.canMention) ? " a alguien o a un agente" : ""}`
                : "Cargando…"
            }
            onSubmit={send}
          />
        )}
        {isRecord && !detail?.isMember && !archived && (
          <p className="text-xs text-muted-foreground">Al escribir, empezás a seguir esta conversación y te avisa lo nuevo.</p>
        )}
      </footer>

      <Dialog open={toDelete !== null} onOpenChange={(o) => !o && setToDelete(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>¿Borrar el mensaje?</DialogTitle>
            <DialogDescription>En la conversación va a quedar «Mensaje eliminado».</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToDelete(null)}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={() => toDelete && void remove(toDelete)}>
              Borrar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
