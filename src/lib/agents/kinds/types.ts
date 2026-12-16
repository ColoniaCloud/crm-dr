import type Anthropic from "@anthropic-ai/sdk";
import type { Agent, Prisma } from "@prisma/client";
import type { ZodType } from "zod";
import type { Spend } from "@/lib/agents/models";

/**
 * Lo que tiene que traer cada tipo de agente para enchufarse a la base común
 * (ronda, bitácora, chat, tope de gasto). La base no sabe nada de cobranzas ni
 * de leads: le pide al tipo que trabaje y anota lo que pasó.
 */

export type ChatCard =
  | { type: "action_created"; actionId: string; label: string; subject: string; body: string }
  | { type: "confirm_actions"; op: "approve" | "discard"; actionIds: string[]; items: string[] }
  | { type: "report"; from: string; to: string }
  | { type: "template"; stepKey: string; stepLabel: string; subject: string; body: string }
  | { type: "run" }
  | { type: "pending_link"; count: number }
  /** Cambio de configuración propuesto por el agente: se aplica con un botón (PATCH parcial). */
  | { type: "config_patch"; description: string; patch: Record<string, unknown> }
  /** Tarea guiada propuesta por el Supervisor: se crea con un botón. */
  | { type: "guided_task"; userId: string; userName: string; title: string; notes: string; dueDate: string; priority: "HIGH" | "MEDIUM" | "LOW" }
  /** Mensaje puntual a un empleado propuesto por el Supervisor: se manda con un botón. */
  | { type: "user_message"; userId: string; userName: string; subject: string; body: string }
  /** Cambio en la búsqueda automática de licitaciones propuesto por Tomás: se aplica con un botón. */
  | { type: "tender_config"; description: string; patch: Record<string, unknown> }
  /** Descartar, recuperar o anotar una licitación, propuesto por Tomás. */
  | { type: "tender_mark"; tenderId: string; label: string; description: string; patch: { dismissed?: boolean; notes?: string } }
  /** Rastro de las consultas que hizo el agente. No se dibuja: vuelve en el historial. */
  | { type: "trace"; calls: string[] };

export interface Actor {
  userId: string;
  name: string;
  role: string;
}

export interface ToolContext {
  agentId: string;
  actor: Actor;
  /**
   * Rol más bajo de quienes van a leer la respuesta (un canal: decisión 6 de
   * CANALES.md). Sin valor en el chat propio de `/agents`, donde lee quien pregunta.
   */
  audienceRole?: string;
  /** La conversación de Canales donde le hablan, si es una (para contestar ahí lo que termina después). */
  channelId?: string;
  cards: ChatCard[];
}

/** Lo que devuelve `runTool` cuando la herramienta no es de este tipo. */
export const NOT_HANDLED = Symbol("not-handled");

export interface AgentNotice {
  type: string;
  title: string;
  message: string;
  link: string;
  detail?: string[];
}

export interface KindRunResult {
  status: "SUCCESS" | "PARTIAL";
  stats: Prisma.InputJsonValue;
  summary: string;
  spend: Spend;
  /** Cuántas acciones quedaron esperando aprobación (para la tarjeta del chat). */
  pendingCount: number;
  /** Avisos para los SUPERADMIN al terminar la ronda. */
  notify: AgentNotice[];
}

export interface AgentKindImpl {
  configSchema: ZodType;
  defaultConfig: () => unknown;
  readConfig: (raw: unknown) => unknown;
  /** Si el tipo genera acciones para aprobar (bandeja de Pendientes). */
  hasApprovals: boolean;
  /** Primera frase del system prompt: quién es y qué hace. */
  role: string;
  /** Reglas propias del tipo, además de las comunes. */
  rules: string[];
  tools: Anthropic.Tool[];
  runTool: (name: string, input: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
  /**
   * Herramientas (propias o comunes) que no se pueden usar cuando la respuesta la
   * lee alguien con `audienceRole`. Devuelve el motivo, que el modelo recibe como
   * error, o null si se puede.
   */
  audienceVeto?: (toolName: string, audienceRole: string) => string | null;
  /**
   * El rol más bajo que puede leer el parte de sus rondas y sus avisos en un
   * canal (CANALES.md, Fase 4). Sin esto, solo un canal que leen únicamente
   * SUPERADMIN.
   */
  noticeMinRole?: "OPERATOR" | "ADMIN" | "SUPERADMIN";
  run: (params: { agent: Agent; runId: string; now: Date }) => Promise<KindRunResult>;
  /**
   * Trabajo liviano que corre en cada llamada del cron (cada 15 min) mientras el
   * agente está activo, aparte de la ronda programada. Sin IA: alertas y chequeos.
   */
  tick?: (agent: Agent, now: Date) => Promise<void>;
}
