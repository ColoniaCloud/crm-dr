import type { NewTemplateInput } from "@/lib/whatsapp/template-rules";

/**
 * Las plantillas de los avisos del asistente de visitas, tal como hay que
 * crearlas en Meta (cuenta de WPP Nati, que es el número del asistente). Hacen
 * falta porque Meta solo deja escribir libre dentro de las 24 h del último
 * mensaje de quien los recibe.
 *
 * Si se cambia una variable acá, hay que cambiarla también en Meta. Las
 * variables van en una sola línea: Meta rechaza los saltos dentro de ellas.
 */
const base = { language: "es_AR", category: "UTILITY" } as const;

export const VISIT_TEMPLATES = {
  /** {{1}} nombre · {{2}} día · {{3}} visitas */
  agenda: {
    ...base,
    name: "kristall_visitas_del_dia",
    body: "Buen día, {{1}}. Estas son tus visitas de hoy, {{2}}, según el calendario: {{3}}. El detalle de cada una está en el CRM.",
    examples: ["Carlos", "jueves 31 de diciembre", "10:00 Vidriería Sur, Lanús; 15:30 Juan Pérez, Quilmes"],
  },
  /** {{1}} nombre · {{2}} día */
  agendaEmpty: {
    ...base,
    name: "kristall_dia_sin_visitas",
    body: "Buen día, {{1}}. Hoy, {{2}}, no tenés visitas agendadas en el CRM. Para agendar una, respondé este mensaje con el cliente, el día y la hora.",
    examples: ["Carlos", "jueves 31 de diciembre"],
  },
  /** {{1}} hora · {{2}} cliente · {{3}} dirección · {{4}} teléfono */
  before: {
    ...base,
    name: "kristall_visita_proxima",
    body: "Recordatorio de tu próxima visita: a las {{1}} con {{2}}. La dirección es {{3}} y el teléfono de contacto es {{4}}. El detalle está en el calendario del CRM.",
    examples: ["10:00", "Vidriería Sur", "Av. Mitre 1200, Lanús", "11 5555-0000"],
  },
  /** {{1}} cliente · {{2}} día y hora */
  after: {
    ...base,
    name: "kristall_visita_resultado",
    body: "¿Cómo te fue en la visita con {{1}} del {{2}}? Respondé este mensaje y lo guardo como nota en su ficha del CRM.",
    examples: ["Vidriería Sur", "jueves 31 de diciembre a las 10:00"],
  },
} satisfies Record<string, NewTemplateInput>;

export type VisitTemplateKey = keyof typeof VISIT_TEMPLATES;
