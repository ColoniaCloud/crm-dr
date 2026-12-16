/**
 * Lo que la API de Canales le devuelve a la pantalla. Fechas como ISO.
 */

export type ChannelKindDto = "CHANNEL" | "DIRECT" | "RECORD";

export interface ChannelSummary {
  id: string;
  kind: ChannelKindDto;
  /** Para un canal, "ventas"; para un directo, los nombres de los demás. */
  title: string;
  description: string | null;
  isPrivate: boolean;
  isMember: boolean;
  muted: boolean;
  unread: number;
  mentions: number;
  memberCount: number;
  lastMessageAt: string | null;
  /** Solo en la conversación de un registro: "SALE" | "CONTACT" | "WARRANTY_CLAIM". */
  recordType: string | null;
}

export interface ChannelMemberDto {
  id: string;
  name: string;
  role: string;
}

/** Un agente en (o para) una conversación, visto por quien mira. */
export interface ChannelAgentDto {
  id: string;
  name: string;
  kindLabel: string;
  /** Quien mira puede chatear con él, así que lo puede mencionar. */
  canMention: boolean;
  /** Quien mira lo configura: lo puede sumar o quitar. */
  canRemove: boolean;
  /** Publica acá el parte de sus rondas (Fase 4). */
  postsHere: boolean;
}

export interface ChannelDetail extends ChannelSummary {
  members: ChannelMemberDto[];
  /** Puede renombrar, cambiar la descripción, sumar o quitar gente y archivar. */
  canManage: boolean;
  createdById: string;
  /** Archivado: se puede leer, no escribir. */
  archived: boolean;
  /** La ficha del registro, si es la conversación de uno (Fase 3). */
  recordHref: string | null;
  /** Agentes sumados: se los menciona con @ (Fase 2). En un registro, todos los que quien mira puede mencionar. */
  agents: ChannelAgentDto[];
  /** Agentes que quien mira podría sumar (los que configura y pueden estar acá). */
  addableAgents: ChannelAgentDto[];
}

/** Tarjeta de un agente (la misma forma que `ChatCard` de los agentes, sin el rastro). */
export type AgentCardDto = { type: string } & Record<string, unknown>;

export interface ChannelMessageDto {
  id: string;
  authorUserId: string | null;
  /** Lo escribió un agente (Fase 2). */
  authorAgentId: string | null;
  /** DONE; PENDING = el agente está escribiendo; FAILED = no pudo, con `error`. */
  status: "DONE" | "PENDING" | "FAILED";
  error: string | null;
  /** Tarjetas del agente con botón. */
  cards: AgentCardDto[];
  /** Qué puede hacer quien mira con las tarjetas de este agente. */
  agentPermissions: { approve: boolean; configure: boolean; chat: boolean } | null;
  /** Lo que costó la respuesta, solo para quien configura el agente. */
  costUsd: number | null;
  /** Una respuesta fallida (o colgada) que quien mira puede volver a pedir. */
  canRetry: boolean;
  authorName: string;
  /** Vacío si el mensaje está borrado. Menciones como <@id>. */
  content: string;
  deleted: boolean;
  edited: boolean;
  /** Quien mira lo puede editar ahora (es suyo y no pasaron 15 minutos). */
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
}

export interface MessagesPage {
  messages: ChannelMessageDto[];
  /** Nombres de quienes aparecen mencionados, para dibujar las menciones. */
  names: Record<string, string>;
  /** Hay mensajes más viejos que los que vinieron. */
  hasMore: boolean;
  /** Hora del servidor: la próxima consulta pide lo cambiado desde acá. */
  serverTime: string;
}

export interface UnreadTotals {
  unread: number;
  mentions: number;
}
