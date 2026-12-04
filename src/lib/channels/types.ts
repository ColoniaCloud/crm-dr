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
}

export interface ChannelMemberDto {
  id: string;
  name: string;
  role: string;
}

export interface ChannelDetail extends ChannelSummary {
  members: ChannelMemberDto[];
  /** Puede renombrar, cambiar la descripción, sumar o quitar gente y archivar. */
  canManage: boolean;
  createdById: string;
  /** Archivado: se puede leer, no escribir. */
  archived: boolean;
}

export interface ChannelMessageDto {
  id: string;
  authorUserId: string | null;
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
