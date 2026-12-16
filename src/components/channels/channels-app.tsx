"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { MessageSquare } from "@/components/icons";
import { cn } from "@/lib/utils";
import { canCreateChannels } from "@/lib/channels/access";
import type { ChannelDetail, ChannelSummary } from "@/lib/channels/types";
import { api, useTeam } from "./api";
import { ChannelList } from "./channel-list";
import { Conversation } from "./conversation";
import { ChannelSettingsDialog, NewChannelDialog, NewDirectDialog } from "./dialogs";

const LIST_POLL_MS = 15_000;

/** Aviso al menú lateral para que actualice el contador de no leídos. */
export const CHANNELS_CHANGED_EVENT = "channels-changed";

/**
 * /canales: la lista a la izquierda y la conversación a la derecha. En el celular
 * una cosa por vez, como la bandeja de WhatsApp. La conversación abierta va en la
 * URL (?c=<id>) para que los avisos de la campana lleven directo a ella.
 */
export function ChannelsApp() {
  const { data: session } = useSession();
  const meId = session?.user?.id ?? "";
  const role = (session?.user?.role as string) ?? "OPERATOR";
  const router = useRouter();
  const pathname = usePathname();
  const selected = useSearchParams().get("c");
  const team = useTeam();

  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [newDirectOpen, setNewDirectOpen] = useState(false);
  const [settings, setSettings] = useState<ChannelDetail | null>(null);
  // Cambia para que la conversación abierta vuelva a cargar su encabezado (tras editar el canal).
  const [convKey, setConvKey] = useState(0);

  const select = useCallback(
    (id: string | null) => router.replace(id ? `${pathname}?c=${id}` : pathname, { scroll: false }),
    [router, pathname]
  );

  const loadList = useCallback(async () => {
    try {
      const data = await api<{ channels: ChannelSummary[] }>("/api/channels");
      setChannels(data.channels);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar los canales");
    } finally {
      setLoading(false);
    }
  }, []);

  const changed = useCallback(() => {
    void loadList();
    window.dispatchEvent(new Event(CHANNELS_CHANGED_EVENT));
  }, [loadList]);

  useEffect(() => {
    void loadList();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void loadList();
    }, LIST_POLL_MS);
    return () => clearInterval(id);
  }, [loadList]);

  return (
    <>
      <div className="grid h-[calc(100dvh-12.5rem-env(safe-area-inset-bottom))] min-h-[24rem] overflow-hidden rounded-lg border bg-card md:h-[calc(100dvh-10rem)] md:grid-cols-[17rem_minmax(0,1fr)]">
        <div className={cn("min-h-0 border-r", selected && "hidden md:block")}>
          <ChannelList
            channels={channels}
            loading={loading}
            error={error}
            selected={selected}
            canCreate={canCreateChannels(role)}
            onSelect={select}
            onNewChannel={() => setNewChannelOpen(true)}
            onNewDirect={() => setNewDirectOpen(true)}
          />
        </div>

        <div className={cn("min-h-0 min-w-0", !selected && "hidden md:block")}>
          {selected && meId ? (
            <Conversation
              key={`${selected}-${convKey}`}
              channelId={selected}
              meId={meId}
              team={team}
              onBack={() => select(null)}
              onChanged={changed}
              onOpenSettings={setSettings}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
              <MessageSquare className="size-10" />
              <p className="text-sm">Elegí un canal o un mensaje directo</p>
            </div>
          )}
        </div>
      </div>

      <NewChannelDialog
        key={newChannelOpen ? "new-channel-open" : "new-channel"}
        open={newChannelOpen}
        onOpenChange={setNewChannelOpen}
        team={team}
        meId={meId}
        onCreated={(id) => {
          changed();
          select(id);
        }}
      />
      <NewDirectDialog
        key={newDirectOpen ? "new-direct-open" : "new-direct"}
        open={newDirectOpen}
        onOpenChange={setNewDirectOpen}
        team={team}
        meId={meId}
        onOpened={(id) => {
          changed();
          select(id);
        }}
      />
      <ChannelSettingsDialog
        key={settings?.id ?? "settings"}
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
        onLeft={() => {
          changed();
          select(null);
        }}
      />
    </>
  );
}
