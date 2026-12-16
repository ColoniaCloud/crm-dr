"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Plus } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ProductEditForm } from "@/components/products/product-edit-form";

/**
 * Alta de producto. Usa el mismo formulario que la edición
 * (components/products/product-edit-form.tsx): lo que se carga acá y lo que se
 * edita después tiene siempre la misma forma. Al crear, ofrece abrir la ficha,
 * cargar otro producto o volver a la lista.
 */
export default function NewProductPage() {
  const router = useRouter();
  const [created, setCreated] = useState<{ id: string } | null>(null);
  // Cambiar la key remonta el formulario: «Crear otro» arranca de cero.
  const [formKey, setFormKey] = useState(0);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-3">
        <Link
          href="/products"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft size={16} /> Volver a productos
        </Link>
        <h1 className="text-3xl font-bold">Nuevo producto</h1>
      </div>

      {created ? (
        <div className="alert-success space-y-4" role="status">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={20} />
            <span className="font-medium">¡Producto creado!</span>
          </div>
          <p className="text-sm">¿Qué querés hacer ahora?</p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              type="button"
              className="h-11 gap-2"
              onClick={() => { setCreated(null); setFormKey((k) => k + 1); }}
            >
              <Plus size={16} /> Crear otro producto
            </Button>
            <Button type="button" variant="outline" className="h-11" onClick={() => router.push(`/products/${created.id}`)}>
              Ver el producto
            </Button>
            <Button type="button" variant="outline" className="h-11" onClick={() => router.push("/products")}>
              Volver a productos
            </Button>
          </div>
        </div>
      ) : (
        <ProductEditForm
          key={formKey}
          product={null}
          onSaved={(saved) => setCreated(saved)}
          onCancel={() => router.push("/products")}
        />
      )}
    </div>
  );
}
