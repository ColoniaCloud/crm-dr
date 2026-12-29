"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Download, FileText } from "@/components/icons";
// Los PDF y esta lista los genera catalogo-tecnico/publicar.py (carpeta raíz de
// POLARIZADOS): no se editan a mano.
import LINEAS from "@/lib/materiales.json";

function DownloadLink({ tipo, slug, nombre }: { tipo: "catalogo" | "fichas"; slug: string; nombre: string }) {
  const etiqueta = tipo === "catalogo" ? "Catálogo" : "Ficha técnica";
  const archivo = `${tipo === "catalogo" ? "Catalogo" : "Ficha-tecnica"}-Kristall-${nombre.replace(/ /g, "-")}.pdf`;
  return (
    <Button variant="outline" size="sm" className="gap-1.5 max-sm:h-11" asChild>
      <a href={`/materiales/${tipo}/${slug}.pdf`} download={archivo} aria-label={`Descargar ${etiqueta.toLowerCase()}: ${nombre}`}>
        <Download size={14} />
        {etiqueta}
      </a>
    </Button>
  );
}

function Row({ slug, nombre, titulo = nombre }: { slug: string; nombre: string; titulo?: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span className="text-sm font-medium">{titulo}</span>
      <span className="flex gap-2">
        <DownloadLink tipo="catalogo" slug={slug} nombre={nombre} />
        <DownloadLink tipo="fichas" slug={slug} nombre={nombre} />
      </span>
    </li>
  );
}

/** Descarga del catálogo y las fichas técnicas en PDF, completos o por línea. */
export function ProductMaterials() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="gap-2">
          <FileText size={16} />
          <span className="hidden sm:inline">Catálogo y fichas</span>
          <span className="sr-only sm:hidden">Catálogo y fichas</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Catálogo y fichas técnicas</DialogTitle>
          <DialogDescription>PDF sin precios, para enviar a clientes.</DialogDescription>
        </DialogHeader>
        <ul className="border-y">
          <Row slug="completo" nombre="Completo" titulo="Todas las líneas" />
        </ul>
        {["Automotriz", "Arquitectura"].map((capitulo) => (
          <section key={capitulo}>
            <h3 className="text-xs font-medium text-muted-foreground">{capitulo}</h3>
            <ul className="divide-y">
              {LINEAS.filter((l) => l.capitulo === capitulo).map((l) => (
                <Row key={l.slug} slug={l.slug} nombre={l.nombre} />
              ))}
            </ul>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}
