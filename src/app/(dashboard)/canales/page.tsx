"use client";

import { Suspense } from "react";
import { MessageSquare } from "@/components/icons";
import { ChannelsApp } from "@/components/channels/channels-app";

/**
 * /canales
 *
 * El chat del equipo: canales (#ventas, #cobranzas) y mensajes directos. Plan y
 * decisiones en CANALES.md (raíz de POLARIZADOS). Fase 1: solo personas; los
 * agentes entran en la Fase 2.
 */
export default function CanalesPage() {
  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-2 text-2xl font-bold sm:text-3xl">
        <MessageSquare className="size-7" />
        Canales
      </h1>
      {/* useSearchParams (?c=<canal>) exige un Suspense. */}
      <Suspense fallback={null}>
        <ChannelsApp />
      </Suspense>
    </div>
  );
}
