"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Loader2, MessageSquare } from "@/components/icons";
import type { RecordType } from "@/lib/channels/access";
import type { ChannelDetail } from "@/lib/channels/types";
import { cn } from "@/lib/utils";
import { api, useTeam } from "./api";
import { CHANNELS_CHANGED_EVENT } from "./channels-app";
import { Conversation } from "./conversation";
import { ChannelSettingsDialog } from "./dialogs";

type Status = { id: string | null; messages: number; unread: number; following: boolean };

const STATUS_POLL_MS = 30_000;

/**
 * El botón "Conversación" de una ficha (venta, contacto o reclamo; Fase 3 de
 * CANALES.md) y el panel lateral que abre. Muestra cuántos mensajes hay, o los
 * no leídos si uno la sigue. La conversación se crea al abrirla por primera vez;
 * quien escribe, o a quien mencionan, la empieza a seguir.
 */
export function RecordConversationButton({
  recordType,
  recordId,
  className,
}: {
  recordType: RecordType;
  recordId: string;
  className?: string;
}) {
  const { data: session } = useSession();
  const meId = session?.user?.id ?? "";
  const team = useTeam();
  const [status, setStatus] = useState<Status | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<ChannelDetail | null>(null);
  const [convKey, setConvKey] = useState(0);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await api<Status>(`/api/channels/record?type=${recordType}&id=${encodeURIComponent(recordId)}`));
    } catch {
      // Sin estado se muestra el botón igual; al abrir se ve el error si lo hay.
    }
  }, [recordType, recordId]);

  useEffect(() => {
    void loadStatus();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void loadStatus();
    }, STATUS_POLL_MS);
    return () => clearInterval(id);
  }, [loadStatus]);

  const changed = useCallback(() => {
    window.dispatchEvent(new Event(CHANNELS_CHANGED_EVENT));
  }, []);

  const openPanel = async () => {
    setError(null);
    setOpening(true);
    try {
      const { id } = await api<{ id: string }>("/api/channels/record", {
        method: "POST",
        json: { type: recordType, id: recordId },
      });
      setChannelId(id);
      setOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo abrir la conversación");
    } finally {
      setOpening(false);
    }
  };

  const unread = status?.following ? status.unread : 0;
  const count = status?.messages ?? 0;

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={cn("gap-1.5", className)}
        onClick={() => void openPanel()}
        disabled={opening}
        aria-label={
          unread > 0
            ? `Conversación, ${unread} sin leer`
            : count > 0
              ? `Conversación, ${count} ${count === 1 ? "mensaje" : "mensajes"}`
              : "Conversación"
        }
      >
        {opening ? <Loader2 className="animate-spin" /> : <MessageSquare />}
        Conversación
        {unread > 0 ? (
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : (
          count > 0 && <span className="text-xs text-muted-foreground">{count}</span>
        )}
      </Button>
      {error && <span className="text-xs text-destructive">{error}</span>}

      <Sheet
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) void loadStatus();
        }}
      >
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          <SheetTitle className="sr-only">Conversación de la ficha</SheetTitle>
          <SheetDescription className="sr-only">
            Mensajes del equipo sobre este registro. Mencioná con @ a alguien o a un agente.
          </SheetDescription>
          {channelId && meId && (
            <div className="min-h-0 flex-1">
              <Conversation
                key={`${channelId}-${convKey}`}
                channelId={channelId}
                meId={meId}
                team={team}
                embedded
                onBack={() => setOpen(false)}
                onChanged={changed}
                onOpenSettings={setSettings}
              />
            </div>
          )}
        </SheetContent>
      </Sheet>

      <ChannelSettingsDialog
        key={settings?.id ?? "record-settings"}
        detail={settings}
        onOpenChange={(o) => {
          if (!o) {
            setSettings(null);
            setConvKey((k) => k + 1);
          }
        }}
        team={team}
        meId={meId}
        onChanged={changed}
        onLeft={() => setOpen(false)}
      />
    </>
  );
}
