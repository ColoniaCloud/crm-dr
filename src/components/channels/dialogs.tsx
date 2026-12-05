"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Bot, Loader2, Plus, Search, X } from "@/components/icons";
import { normalizeChannelName } from "@/lib/channels/access";
import type { ChannelDetail } from "@/lib/channels/types";
import { cn } from "@/lib/utils";
import { api, fold, initials, type TeamUser } from "./api";

const ROLE_LABEL: Record<string, string> = { SUPERADMIN: "Superadmin", ADMIN: "Admin", OPERATOR: "Operador" };

/** Lista de personas con casillas y buscador. */
function PeoplePicker({
  people,
  selected,
  onToggle,
}: {
  people: TeamUser[];
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const q = fold(query.trim());
  const shown = people.filter((u) => !q || fold(u.name).includes(q));
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar persona" className="pl-8" aria-label="Buscar persona" />
      </div>
      <ul className="max-h-56 overflow-y-auto rounded-md border">
        {shown.map((u) => (
          <li key={u.id}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/60">
              <Checkbox checked={selected.includes(u.id)} onCheckedChange={() => onToggle(u.id)} />
              <span className="min-w-0 flex-1 truncate text-sm">{u.name}</span>
              <span className="text-xs text-muted-foreground">{ROLE_LABEL[u.role] ?? u.role}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="p-4 text-center text-sm text-muted-foreground">Nadie con ese nombre.</li>}
      </ul>
    </div>
  );
}

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** El padre le pone `key` con el estado abierto: cada vez que se abre arranca vacío. */
export function NewChannelDialog({
  open,
  onOpenChange,
  team,
  meId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  team: TeamUser[];
  meId: string;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [members, setMembers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slug = normalizeChannelName(name);

  const create = async () => {
    setSaving(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>("/api/channels", {
        method: "POST",
        json: { kind: "CHANNEL", name, description, isPrivate, memberIds: members },
      });
      onOpenChange(false);
      onCreated(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo crear");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Nuevo canal</DialogTitle>
          <DialogDescription>Un lugar para un tema o un equipo: #ventas, #cobranzas, #garantías.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="ch-name">Nombre</Label>
            <Input id="ch-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="ventas" maxLength={60} />
            {name && <p className="text-xs text-muted-foreground">Va a quedar como #{slug || "…"}</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="ch-desc">Descripción (opcional)</Label>
            <Textarea id="ch-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={300} />
          </div>
          <label className="flex cursor-pointer items-start gap-3">
            <Checkbox checked={isPrivate} onCheckedChange={(v) => setIsPrivate(v === true)} className="mt-0.5" />
            <span className="text-sm">
              <span className="font-medium">Privado</span>
              <span className="block text-xs text-muted-foreground">
                Solo lo ven y lo encuentran sus miembros. Si no, cualquiera del equipo se puede unir.
              </span>
            </span>
          </label>
          <div className="space-y-1">
            <Label>Miembros {isPrivate ? "" : "(opcional: los demás se pueden unir solos)"}</Label>
            <PeoplePicker
              people={team.filter((u) => u.id !== meId)}
              selected={members}
              onToggle={(id) => setMembers((m) => toggle(m, id))}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button onClick={() => void create()} disabled={slug.length < 2 || saving}>
            {saving && <Loader2 className="animate-spin" />}
            Crear canal
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Igual que el de canal nuevo: `key` desde el padre para arrancar vacío. */
export function NewDirectDialog({
  open,
  onOpenChange,
  team,
  meId,
  onOpened,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  team: TeamUser[];
  meId: string;
  onOpened: (id: string) => void;
}) {
  const [people, setPeople] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setSaving(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>("/api/channels", { method: "POST", json: { kind: "DIRECT", userIds: people } });
      onOpenChange(false);
      onOpened(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo abrir");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Mensaje directo</DialogTitle>
          <DialogDescription>Elegí una o varias personas (hasta 8). Si ya hay una conversación con ellas, se abre esa.</DialogDescription>
        </DialogHeader>
        <PeoplePicker
          people={team.filter((u) => u.id !== meId)}
          selected={people}
          onToggle={(id) => setPeople((p) => toggle(p, id))}
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button onClick={() => void start()} disabled={people.length === 0 || people.length > 8 || saving}>
            {saving && <Loader2 className="animate-spin" />}
            Abrir conversación
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Opciones de una conversación: silenciar, salir, agentes sumados, y para quien
 * la administra, nombre, descripción, miembros y archivar.
 */
export function ChannelSettingsDialog({
  detail,
  onOpenChange,
  team,
  meId,
  onChanged,
  onLeft,
}: {
  detail: ChannelDetail | null;
  onOpenChange: (v: boolean) => void;
  team: TeamUser[];
  meId: string;
  onChanged: () => void;
  onLeft: () => void;
}) {
  // El padre le pone `key` por canal: el estado arranca de cero cada vez que se abre.
  const [current, setCurrent] = useState<ChannelDetail | null>(detail);
  const [name, setName] = useState(detail?.title ?? "");
  const [description, setDescription] = useState(detail?.description ?? "");
  const [adding, setAdding] = useState<string[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!current) return null;
  const isChannel = current.kind === "CHANNEL";
  const isRecord = current.kind === "RECORD";

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar");
    } finally {
      setBusy(false);
    }
  };

  const patch = (json: Record<string, unknown>) =>
    run(async () => {
      setCurrent(await api<ChannelDetail>(`/api/channels/${current.id}`, { method: "PATCH", json }));
    });

  const memberIds = new Set(current.members.map((m) => m.id));
  const canTouchAgents = !current.archived && (current.isMember || current.canManage);

  const agentsCall = (method: "POST" | "DELETE", agentId: string) =>
    run(async () => {
      setCurrent(await api<ChannelDetail>(`/api/channels/${current.id}/agents`, { method, json: { agentId } }));
    });
  const dirty = isChannel && (normalizeChannelName(name) !== current.title || (description || null) !== (current.description || null));

  return (
    <Dialog open={detail !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isChannel ? `#${current.title}` : current.title}</DialogTitle>
          <DialogDescription>
            {isChannel ? (current.isPrivate ? "Canal privado" : "Canal público") : isRecord ? "Conversación de la ficha" : "Mensaje directo"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {isChannel && current.canManage && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="cs-name">Nombre</Label>
                <Input id="cs-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cs-desc">Descripción</Label>
                <Textarea id="cs-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={300} />
              </div>
              {dirty && (
                <Button size="sm" disabled={busy || normalizeChannelName(name).length < 2} onClick={() => void patch({ name, description })}>
                  Guardar cambios
                </Button>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{isRecord ? `La siguen (${current.members.length})` : `Miembros (${current.members.length})`}</Label>
              {isChannel && current.canManage && !showAdd && (
                <Button size="sm" variant="outline" onClick={() => setShowAdd(true)}>
                  Sumar gente
                </Button>
              )}
            </div>
            {showAdd && (
              <div className="space-y-2 rounded-md border p-2">
                <PeoplePicker
                  people={team.filter((u) => !memberIds.has(u.id))}
                  selected={adding}
                  onToggle={(id) => setAdding((a) => toggle(a, id))}
                />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>
                    Cancelar
                  </Button>
                  <Button
                    size="sm"
                    disabled={!adding.length || busy}
                    onClick={() =>
                      void patch({ addMemberIds: adding }).then(() => {
                        setAdding([]);
                        setShowAdd(false);
                      })
                    }
                  >
                    Sumar {adding.length || ""}
                  </Button>
                </div>
              </div>
            )}
            {isRecord && (
              <p className="text-xs text-muted-foreground">
                La lee cualquiera que pueda ver la ficha. Quien escribe o es mencionado la empieza a seguir: le aparece en
                Canales y le cuenta lo nuevo.
              </p>
            )}
            {current.members.length === 0 && <p className="text-sm text-muted-foreground">Nadie la sigue todavía.</p>}
            <ul className={cn("divide-y rounded-md border", current.members.length === 0 && "hidden")}>
              {current.members.map((m) => (
                <li key={m.id} className="flex min-h-11 items-center gap-3 px-3 py-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                    {initials(m.name)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {m.name}
                    {m.id === meId && <span className="text-muted-foreground"> (vos)</span>}
                  </span>
                  <span className="text-xs text-muted-foreground">{ROLE_LABEL[m.role] ?? m.role}</span>
                  {isChannel && current.canManage && m.id !== meId && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      aria-label={`Quitar a ${m.name}`}
                      disabled={busy}
                      onClick={() => void patch({ removeMemberIds: [m.id] })}
                    >
                      <X className="size-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {(current.agents.length > 0 || (canTouchAgents && current.addableAgents.length > 0)) && (
            <div className="space-y-2">
              <Label>Agentes ({current.agents.length})</Label>
              <p className="text-xs text-muted-foreground">
                Contestan cuando los mencionás con @. Responden con lo que puede ver el rol más bajo de quienes leen esta
                conversación
                {isChannel && !current.isPrivate ? " (en un canal público, todo el equipo)" : isRecord ? " (acá, quienes pueden ver la ficha)" : ""}.
              </p>
              {current.agents.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {current.agents.map((a) => (
                    <li key={a.id} className="flex min-h-11 items-center gap-3 px-3 py-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-icon-chip">
                        <Bot className="size-4 text-primary" />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {a.name}
                        {!a.canMention && <span className="text-muted-foreground"> (no lo podés mencionar)</span>}
                        {a.postsHere && <span className="block text-xs text-muted-foreground">Publica acá el parte de sus rondas</span>}
                      </span>
                      <span className="text-xs text-muted-foreground">{a.kindLabel}</span>
                      {canTouchAgents && a.canRemove && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={`Quitar al agente ${a.name}`}
                          disabled={busy}
                          onClick={() => void agentsCall("DELETE", a.id)}
                        >
                          <X className="size-4" />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canTouchAgents && current.addableAgents.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {current.addableAgents.map((a) => (
                    <Button key={a.id} size="sm" variant="outline" disabled={busy} onClick={() => void agentsCall("POST", a.id)}>
                      <Plus /> Sumar a {a.name}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}

          {current.isMember && (
            <div className="flex flex-wrap gap-2 border-t pt-4">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(`/api/channels/${current.id}/membership`, { method: "PATCH", json: { muted: !current.muted } });
                    setCurrent({ ...current, muted: !current.muted });
                  })
                }
              >
                {current.muted ? "Dejar de silenciar" : "Silenciar"}
              </Button>
              {isChannel && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/channels/${current.id}/membership`, { method: "DELETE" });
                      onOpenChange(false);
                      onLeft();
                    })
                  }
                >
                  Salir del canal
                </Button>
              )}
              {isRecord && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/channels/${current.id}/membership`, { method: "DELETE" });
                      setCurrent(await api<ChannelDetail>(`/api/channels/${current.id}`));
                    })
                  }
                >
                  Dejar de seguir
                </Button>
              )}
              {isChannel && current.canManage && (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive"
                  disabled={busy}
                  onClick={() => void patch({ archived: !current.archived })}
                >
                  {current.archived ? "Desarchivar" : "Archivar canal"}
                </Button>
              )}
            </div>
          )}
          {isRecord && !current.isMember && !current.archived && (
            <div className="border-t pt-4">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(`/api/channels/${current.id}/membership`, { method: "POST" });
                    setCurrent(await api<ChannelDetail>(`/api/channels/${current.id}`));
                  })
                }
              >
                Seguir esta conversación
              </Button>
            </div>
          )}
          {current.muted && (
            <p className="text-xs text-muted-foreground">
              Silenciado: no suma a los no leídos del menú. Las menciones te siguen llegando.
            </p>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
