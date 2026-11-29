/** Tipos de oportunidad. Archivo aparte (sin dependencias) para que lo use también la pantalla. */
export const CATEGORIES = ["SEGURIDAD", "CONTROL_SOLAR", "ESMERILADO", "VEHICULAR", "OBRA", "OTRO"] as const;
export type TenderCategory = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<TenderCategory, string> = {
  SEGURIDAD: "Seguridad / antivandálica",
  CONTROL_SOLAR: "Control solar",
  ESMERILADO: "Esmerilado / decorativo",
  VEHICULAR: "Polarizado vehicular",
  OBRA: "Renglón dentro de una obra",
  OTRO: "Otro",
};
