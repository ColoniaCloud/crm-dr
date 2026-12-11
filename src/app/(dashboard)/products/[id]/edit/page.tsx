"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ArrowLeft } from "@/components/icons";
import { ProductEditForm, type ProductEditable } from "@/components/products/product-edit-form";

/**
 * Edición de un producto en pantalla completa. El formulario vive en
 * components/products/product-edit-form.tsx; la ficha (../page.tsx) solo lo muestra.
 */
export default function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [product, setProduct] = useState<ProductEditable | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/products/${id}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Producto no encontrado");
        return (await res.json()) as ProductEditable;
      })
      .then((data) => { if (!cancelled) setProduct(data); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Error desconocido"); });
    return () => { cancelled = true; };
  }, [id]);

  const back = () => router.push(`/products/${id}`);

  if (error) {
    return (
      <div className="space-y-4">
        <Button variant="outline" asChild className="gap-2">
          <Link href="/products"><ArrowLeft size={16} /> Volver a productos</Link>
        </Button>
        <div className="rounded-md bg-red-50 p-4 text-red-600">{error}</div>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-4">
      <header className="space-y-2">
        <Link
          href={`/products/${id}`}
          className="-ml-1 inline-flex min-h-9 items-center gap-1.5 rounded-md px-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft size={16} /> Volver al producto
        </Link>
        <h1 className="text-balance text-2xl font-bold leading-tight tracking-tight sm:text-3xl">Editar producto</h1>
        <p className="text-sm text-muted-foreground">{product.name}</p>
      </header>

      <ProductEditForm product={product} onSaved={back} onCancel={back} />
    </div>
  );
}
