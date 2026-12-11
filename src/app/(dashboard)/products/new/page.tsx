"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "@/components/icons";
import { ProductEditForm } from "@/components/products/product-edit-form";

/**
 * Alta de producto. Usa el mismo formulario que la edición
 * (components/products/product-edit-form.tsx): lo que se carga acá y lo que se
 * edita después tiene siempre la misma forma. Al crear, abre la ficha nueva.
 */
export default function NewProductPage() {
  const router = useRouter();
  const back = () => router.push("/products");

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

      <ProductEditForm
        product={null}
        onSaved={({ id }) => router.push(`/products/${id}`)}
        onCancel={back}
      />
    </div>
  );
}
