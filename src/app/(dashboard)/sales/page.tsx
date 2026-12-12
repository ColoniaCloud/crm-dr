"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { formatDate } from "@/lib/utils";
import { useCurrency } from "@/contexts/currency-context";
import { round2 } from "@/lib/pricing";
import { Plus, Trash2, AlertTriangle, Send, ChevronRight, CreditCard, Tag, PackageCheck, CheckCircle2, Save } from "@/components/icons";
import { ContactSearchSelect, ProductSearchSelect } from "@/components/contact-search-select";
import { buildInstallmentSchedule, PLAN_FREQUENCY_LABEL, type PlanFrequency } from "@/lib/account-calc";
import { calcItemTagDiscount, describeTag, resumenDescuentos, splitDiscount, tagOverPromo } from "@/lib/discount-tag-calc";
import {
  saleProgress, SALE_PROGRESS_LABEL, SALE_PROGRESS_BADGE_CLASS, SALE_PROGRESS_ORDER, type SaleProgress,
} from "@/lib/sale-progress";
import { setSaleFlash } from "@/lib/sale-flash";

/** Lo que el operador eligió hacer al crear la venta. Ver `action` en POST /api/sales. */
type CreateAction = "save" | "confirm" | "deliver";

function defaultFirstDueDate(): string {
  const hoy = new Date();
  const enUnMes = new Date(hoy.getFullYear(), hoy.getMonth() + 1, hoy.getDate());
  return enUnMes.toISOString().slice(0, 10);
}

interface CreditTier { id: string; code: string; name: string; limit: string; }

interface Sale {
  id: string;
  number: number;
  contact: { firstName: string; lastName: string; company: string | null };
  type: string;
  status: string;
  total: string;
  createdAt: string;
  payments: Array<{ amount: string }>;
  remito: { signedAt: string | null } | null;
}

/** `price`: pesos por unidad, IVA incluido, al dólar del día (src/lib/pricing.ts). */
/** `meterPrice`: pesos por metro lineal; null = no se vende por metro. */
interface Product { id: string; name: string; price: number | null; meterPrice?: number | null; listPriceUsd: number | null; promoPriceUsd: number | null; stock: number; }
interface ContactDiscountTag { id: string; code: string; name: string; type: string; value: string; active: boolean; }
/** Una etiqueta tal como la devuelven /api/discount-tags y product-tags (value numerico). */
interface DiscountTagInfo {
  id: string; code: string; name: string; type: string; value: number; active?: boolean;
  /** Con número es un escalafón; null, una etiqueta de antes de los escalafones. */
  level: number | null;
  label?: string | null;
}
interface Contact { id: string; firstName: string; lastName: string; company: string | null; cuit?: string | null; type: string; discountTag?: ContactDiscountTag | null; }

interface CreatedSale { id: string; number: number; sinRollo?: string[]; }

export default function SalesPageWrapper() {
  return (
    <Suspense fallback={<div className="flex h-64 items-center justify-center"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" /></div>}>
      <SalesPage />
    </Suspense>
  );
}

function SalesPage() {
  const { format: formatCurrency } = useCurrency();
  const { data: session } = useSession();
  const searchParams = useSearchParams();
  const router = useRouter();
  const preselectedContactId = searchParams.get("contactId") || "";
  const preselectedProductId = searchParams.get("productId") || "";
  const preselectedUnitId = searchParams.get("unitId") || "";
  const preselectedUnitCode = searchParams.get("code") || "";
  const userRole = (session?.user?.role as string) || "OPERATOR";
  const isAdminUser = userRole === "ADMIN" || userRole === "SUPERADMIN";
  const [sales, setSales] = useState<Sale[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(!!preselectedContactId || !!preselectedProductId);
  const [form, setForm] = useState({
    contactId: preselectedContactId, type: "REGULAR",
    items: [
      preselectedProductId
        ? { productId: preselectedProductId, quantity: 1, unitPrice: 0, productUnitId: preselectedUnitId || undefined }
        : { productId: "", quantity: 1, unitPrice: 0 },
    ] as Array<{
      productId: string;
      quantity: number;
      unitPrice: number;
      productUnitId?: string;
      /**
       * La etiqueta de descuento de esta línea. `undefined` = lo decide el acuerdo
       * pactado del contacto (el caso normal); un id o `null` = el operador la
       * cambió a mano y el servidor lo registra como override.
       */
      discountTagId?: string | null;
      /**
       * Venta por metro: metros de cada corte, el rollo abierto del que salen y
       * las garantías de cada corte. `quantity` pasa a ser la cantidad de cortes
       * y `unitPrice` el precio de un corte.
       */
      meters?: number;
      sourceRollId?: string;
      warrantiesPerCut?: number;
    }>,
    discount: 0, notes: "", requiresFactura: false,
    buildPlan: false,
    installmentCount: "3",
    frequency: "MONTHLY" as PlanFrequency,
    firstDueDate: defaultFirstDueDate(),
  });
  /**
   * `productId → etiqueta pactada` para el contacto elegido, resuelto por el
   * servidor (`/api/clients/[id]/product-tags`).
   *
   * Se pide y no se deduce: la precedencia tiene una regla que no es obvia —un
   * contacto con acuerdos por producto deja de usar su etiqueta general para
   * todo— y si la pantalla la reimplementara, mostraría un descuento y el
   * servidor guardaría otro.
   */
  const [productTags, setProductTags] = useState<Record<string, DiscountTagInfo | null>>({});
  /** Rollos abiertos por producto, para las líneas por metro. */
  const [openRolls, setOpenRolls] = useState<Record<string, { id: string; fullRollCode: string; quedanM: number }[]>>({});
  const [tagsLoading, setTagsLoading] = useState(false);
  /** Los escalafones activos, para el dropdown de cada linea. */
  const [allTags, setAllTags] = useState<DiscountTagInfo[]>([]);
  const [creating, setCreating] = useState(false);
  /**
   * La acción con la que se intentó crear la venta. La necesita el reintento
   * después de asignar un escalafón: tiene que repetir lo que el operador eligió,
   * no caer en "guardar".
   */
  const [lastAction, setLastAction] = useState<CreateAction>("save");
  /** Faltó stock al confirmar: el mensaje del servidor, y se ofrece guardarla pendiente. */
  const [stockPrompt, setStockPrompt] = useState<string | null>(null);
  const [progressFilter, setProgressFilter] = useState<SaleProgress | "ALL">("ALL");

  // Escalafón de crédito faltante al crear una venta a consignación
  const [creditTierPrompt, setCreditTierPrompt] = useState(false);
  const [creditTiers, setCreditTiers] = useState<CreditTier[]>([]);
  const [selectedTierId, setSelectedTierId] = useState("");
  const [tierSaving, setTierSaving] = useState(false);
  const [tierError, setTierError] = useState("");

  useEffect(() => { fetchAll(); }, []);

  // Al cambiar de contacto cambian TODOS los precios de la venta, así que se
  // vuelven a pedir sus etiquetas y se limpia cualquier override que hubiera
  // quedado del contacto anterior — un override pensado para un cliente no tiene
  // por qué valer para otro.
  useEffect(() => {
    if (!form.contactId) {
      setProductTags({});
      return;
    }
    let vigente = true;
    setTagsLoading(true);
    fetch(`/api/clients/${form.contactId}/product-tags`)
      .then((r) => (r.ok ? r.json() : { tags: {} }))
      .then((d) => {
        if (!vigente) return;
        setProductTags(d.tags ?? {});
        setForm((f) => ({
          ...f,
          items: f.items.map((item) => {
            const limpio = { ...item };
            delete limpio.discountTagId;
            return limpio;
          }),
        }));
      })
      .catch(() => vigente && setProductTags({}))
      .finally(() => vigente && setTagsLoading(false));
    return () => {
      vigente = false;
    };
  }, [form.contactId]);

  // Backfill the preloaded rollo's price once products finish loading
  useEffect(() => {
    if (!preselectedProductId || products.length === 0) return;
    const p = products.find((p) => p.id === preselectedProductId);
    if (!p) return;
    setForm((f) => ({
      ...f,
      items: f.items.map((item, idx) =>
        idx === 0 && item.productUnitId === preselectedUnitId
          ? { ...item, unitPrice: p.price ?? 0 }
          : item
      ),
    }));
  }, [products, preselectedProductId, preselectedUnitId]);

  async function fetchTags() {
    try {
      const res = await fetch("/api/discount-tags");
      const d = res.ok ? await res.json() : [];
      setAllTags(
        (Array.isArray(d) ? d : [])
          .filter((t: DiscountTagInfo) => t.active !== false && t.level !== null)
          .map((t: DiscountTagInfo) => ({ ...t, value: Number(t.value) }))
      );
    } catch {
      setAllTags([]);
    }
  }

  async function fetchAll() {
    setLoading(true);
    setError("");
    try {
      const [salesRes, prodRes, leadsRes, clientsRes, resellersRes] = await Promise.all([
        fetch("/api/sales"),
        fetch("/api/products"),
        fetch("/api/leads?limit=all&minimal=true"),
        fetch("/api/clients?limit=all&minimal=true"),
        // Los revendedores tambien compran: sin esto no aparecian en el selector
        // y el boton "Crear venta" de su ficha llevaba a un formulario donde no
        // se los podia elegir. Van en su propia ruta y no mezclados en
        // /api/clients a proposito — ese listado es la seccion Clientes del CRM.
        fetch("/api/resellers?limit=all&minimal=true"),
      ]);
      // Las etiquetas del dropdown por linea. Fuera del Promise.all de arriba a
      // proposito: que no haya etiquetas cargadas no tiene que romper la pantalla
      // de ventas — el dropdown queda con "Sin descuento" y nada mas.
      fetchTags();
      if (salesRes.ok) setSales(await salesRes.json().then((d: Sale[]) => Array.isArray(d) ? d : []));
      else throw new Error(`No se pudieron cargar las ventas (Error ${salesRes.status})`);

      if (prodRes.ok) setProducts(await prodRes.json().then((d: Product[]) => Array.isArray(d) ? d : []));
      else setProducts([]);

      const leadsData = leadsRes.ok ? await leadsRes.json() : null;
      const clientsData = clientsRes.ok ? await clientsRes.json() : null;
      const leads = leadsData && Array.isArray(leadsData.leads) ? leadsData.leads : [];
      const clients = clientsData && Array.isArray(clientsData.clients) ? clientsData.clients : [];
      const resellersData = resellersRes.ok ? await resellersRes.json() : null;
      const resellers =
        resellersData && Array.isArray(resellersData.resellers) ? resellersData.resellers : [];
      setContacts([...leads, ...clients, ...resellers]);
    } catch (err) {
      console.error("[sales] fetchAll", err);
      setSales([]);
      setProducts([]);
      setContacts([]);
      setError(err instanceof Error ? err.message : "No se pudieron cargar los datos de ventas");
    }
    finally { setLoading(false); }
  }

  /**
   * La etiqueta que efectivamente lleva cada línea: el override si el operador
   * eligió uno, y si no la pactada para ese producto.
   *
   * `discountTagId: null` es distinto de `undefined` — es "Sin descuento" elegido
   * a mano, pisando una etiqueta que sí correspondía. Es la misma distinción que
   * hace `resolveSaleDiscount` del lado del servidor.
   */
  const lineTags = useMemo(
    () =>
      form.items.map((item) => {
        // Por metro no se aplican escalafones (lo mismo hace el servidor).
        if (item.discountTagId === null || item.meters) return null;
        const tag =
          item.discountTagId === undefined
            ? productTags[item.productId]
            : allTags.find((t) => t.id === item.discountTagId);
        if (!tag) return null;
        // Al precio promocional el escalafón no se acumula (lo mismo que hace el
        // servidor). Si el precio se retocó a mano, ya no es el promocional.
        const product = products.find((x) => x.id === item.productId);
        return product && product.price === item.unitPrice ? tagOverPromo(tag, product) : tag;
      }),
    [form.items, productTags, allTags, products]
  );

  /**
   * La aritmetica del formulario, en un solo lugar.
   *
   * El descuento lo decide el servidor al crear la venta (resolveSaleDiscount);
   * esto lo recalcula con la misma funcion (calcItemTagDiscount / splitDiscount)
   * para que el vendedor vea el total real antes de confirmar y no se entere
   * despues. Si los dos dieran distinto, el que manda es el servidor.
   *
   * Por linea y no sobre el subtotal: una venta puede llevar 16,66% en un item y
   * nada en otro, y el desglose de abajo lo muestra item por item.
   */
  const totals = useMemo(() => {
    const perLine = form.items.map((item, i) =>
      calcItemTagDiscount({ total: item.quantity * item.unitPrice, tag: lineTags[i] })
    );
    const subtotal = form.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
    const tagTotal = perLine.reduce((s, l) => s + l.tagDiscount, 0);
    const split = splitDiscount(tagTotal, form.discount, subtotal);
    // Igual que el servidor: el precio ya incluye el IVA, no se suma nada.
    return { subtotal, perLine, ...split, total: round2(subtotal - split.discount) };
  }, [form.items, form.discount, lineTags]);

  /** El escalafón que el cliente elegido tiene en su ficha. */
  const tierDelCliente = Object.values(productTags).find((t) => t?.level != null) ?? null;

  const visibleSales = useMemo(
    () =>
      progressFilter === "ALL"
        ? sales
        : sales.filter((s) => saleProgress(s.status, s.remito) === progressFilter),
    [sales, progressFilter]
  );

  const installmentPreview = useMemo(() => {
    if (form.type !== "CONSIGNMENT" || !form.buildPlan || !form.firstDueDate) return [];
    const n = parseInt(form.installmentCount, 10);
    if (!n || n < 2 || n > 60) return [];
    const fecha = new Date(`${form.firstDueDate}T12:00:00`);
    if (Number.isNaN(fecha.getTime()) || totals.total <= 0) return [];
    return buildInstallmentSchedule({ total: totals.total, installmentCount: n, frequency: form.frequency, firstDueDate: fecha });
  }, [form.type, form.buildPlan, form.installmentCount, form.frequency, form.firstDueDate, totals.total]);

  function updateItem(idx: number, field: string, value: string | number) {
    const items = [...form.items];
    (items[idx] as Record<string, string | number>)[field] = value;
    if (field === "productId") {
      const p = products.find((p) => p.id === value);
      if (p) items[idx].unitPrice = p.price ?? 0;
      // Changing the product means this row no longer represents the
      // specific rollo it was preloaded with.
      delete items[idx].productUnitId;
      // Y el override tampoco sobrevive: se eligió para otro producto. Sin esto,
      // cambiar el producto de una línea le dejaba puesta una etiqueta que no
      // tenía nada que ver con lo pactado para el producto nuevo.
      delete items[idx].discountTagId;
      delete items[idx].meters;
      delete items[idx].sourceRollId;
      delete items[idx].warrantiesPerCut;
    }
    if (field === "meters") {
      const p = products.find((p) => p.id === items[idx].productId);
      items[idx].unitPrice = (p?.meterPrice ?? 0) * Number(value);
    }
    setForm({ ...form, items });
  }

  /** Pasa una línea a «por metro» (o la vuelve a rollo entero). */
  async function setPorMetro(idx: number, porMetro: boolean) {
    const item = form.items[idx];
    const p = products.find((p) => p.id === item.productId);
    // Se arma la línea de nuevo, sin los campos de la otra modalidad.
    const { meters: _m, sourceRollId: _r, warrantiesPerCut: _w, productUnitId: _u, discountTagId: _d, ...base } = item;
    void _m; void _r; void _w; void _u; void _d;
    let nueva: typeof item;
    if (!porMetro || !p?.meterPrice) {
      nueva = { ...base, unitPrice: p?.price ?? 0 };
    } else {
      let rollos = openRolls[item.productId];
      if (!rollos) {
        const res = await fetch(`/api/products/${item.productId}/open-rolls`);
        rollos = res.ok ? (await res.json()).abiertos : [];
        setOpenRolls((o) => ({ ...o, [item.productId]: rollos! }));
      }
      nueva = { ...base, meters: 1, sourceRollId: rollos[0]?.id ?? "", warrantiesPerCut: 1, unitPrice: p.meterPrice };
    }
    setForm((f) => ({ ...f, items: f.items.map((it, i) => (i === idx ? nueva : it)) }));
  }


  async function handleCreate(action: CreateAction) {
    if (creating) return;
    setCreating(true);
    setLastAction(action);
    setError("");
    try {
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: form.contactId,
          type: form.type,
          items: form.items,
          discount: form.discount,
          notes: form.notes,
          requiresFactura: form.requiresFactura,
          action,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.code === "NO_CREDIT_TIER") {
          if (creditTiers.length === 0) {
            const tr = await fetch("/api/credit-tiers");
            if (tr.ok) setCreditTiers(await tr.json());
          }
          setTierError("");
          setCreditTierPrompt(true);
          return;
        }
        // La venta NO se creó (la transacción se revirtió entera). Se ofrece
        // guardarla pendiente, que es justamente para lo que existe PENDING.
        if (data?.code === "INSUFFICIENT_STOCK") {
          setStockPrompt(data.error || "No hay stock suficiente para confirmar la venta.");
          return;
        }
        throw new Error(data?.error || "Error al crear venta");
      }
      const created: CreatedSale = await res.json();
      const avisos: string[] = [];

      // Consignación + "Armar plan de cuotas" tildado: la venta ya existe,
      // ahora se arma el plan en el mismo paso reusando el endpoint que ya
      // usa la tarjeta de plan de cuotas del detalle de venta.
      if (form.type === "CONSIGNMENT" && form.buildPlan) {
        const n = parseInt(form.installmentCount, 10);
        if (n >= 2 && n <= 60 && form.firstDueDate) {
          const planRes = await fetch(`/api/sales/${created.id}/payment-plan`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              installmentCount: n,
              frequency: form.frequency,
              firstDueDate: new Date(`${form.firstDueDate}T12:00:00`).toISOString(),
            }),
          });
          if (!planRes.ok) {
            const planData = await planRes.json().catch(() => ({}));
            avisos.push(
              `No se pudo armar el plan de cuotas: ${planData.error || "error desconocido"}. Podés armarlo desde la tarjeta de plan de cuotas.`
            );
          }
        }
      }
      if (created.sinRollo && created.sinRollo.length > 0) {
        avisos.push(
          `Estos productos quedaron sin rollo de garantía: ${created.sinRollo.join(", ")}. ` +
            "El cliente no los va a ver en su Stock hasta que se cargue un rollo."
        );
      }

      // No a la lista: a donde sigue el circuito. Confirmada, a la pantalla del
      // remito (firmar acá o mandar el link); pendiente, a la ficha, donde se
      // confirma cuando haya stock. Los avisos viajan con ella.
      setSaleFlash(created.id, avisos);
      router.push(action === "save" ? `/sales/${created.id}` : `/sales/${created.id}/remito`);
    } catch (err) {
      console.error("[sales] create", err);
      setError(err instanceof Error ? err.message : "Error al crear venta");
    } finally {
      setCreating(false);
    }
  }

  // El cliente elegido para la venta a consignación no tenía escalafón —
  // se asigna acá mismo y se reintenta crear la venta sin perder lo cargado.
  async function assignTierAndRetry() {
    if (!selectedTierId) return;
    setTierSaving(true);
    setTierError("");
    try {
      const res = await fetch(`/api/clients/${form.contactId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creditTierId: selectedTierId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "No se pudo asignar el escalafón");
      }
      setCreditTierPrompt(false);
      setSelectedTierId("");
      await handleCreate(lastAction);
    } catch (err) {
      setTierError(err instanceof Error ? err.message : "No se pudo asignar el escalafón");
    } finally {
      setTierSaving(false);
    }
  }

  // --- Operator: Notificar Venta form ---
  const [notifyForm, setNotifyForm] = useState({ contactName: "", description: "", amount: "" });
  const [notifySent, setNotifySent] = useState(false);

  async function handleNotifySale() {
    try {
      setError("");
      const res = await fetch("/api/sales/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactName: notifyForm.contactName,
          description: notifyForm.description,
          amount: notifyForm.amount ? parseFloat(notifyForm.amount) : undefined,
        }),
      });
      if (!res.ok) throw new Error("Error al enviar notificación");
      setNotifySent(true);
      setNotifyForm({ contactName: "", description: "", amount: "" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error");
    }
  }

  if (!isAdminUser) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">Notificar Venta</h1>
        <p className="text-sm text-muted-foreground">Completá el formulario para notificar una posible venta a los administradores.</p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {notifySent && <p className="text-sm text-green-600">¡Notificación enviada correctamente!</p>}
        <Card>
          <CardContent className="pt-6 space-y-4">
            <div>
              <Label>Nombre del Cliente</Label>
              <Input value={notifyForm.contactName} onChange={(e) => setNotifyForm({ ...notifyForm, contactName: e.target.value })} placeholder="Nombre del cliente o empresa" />
            </div>
            <div>
              <Label>Descripción de la venta</Label>
              <Textarea value={notifyForm.description} onChange={(e) => setNotifyForm({ ...notifyForm, description: e.target.value })} placeholder="Qué productos, cantidades, detalles..." />
            </div>
            <div>
              <Label>Monto aproximado (opcional)</Label>
              <Input type="number" value={notifyForm.amount} onChange={(e) => setNotifyForm({ ...notifyForm, amount: e.target.value })} placeholder="0" />
            </div>
            <Button onClick={handleNotifySale} disabled={!notifyForm.contactName || !notifyForm.description}>
              <Send className="h-4 w-4 mr-2" />Enviar Notificación
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 relative">
      {/* Loading overlay when navigating from client profile */}
      {preselectedContactId && loading && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm rounded-lg">
          <div className="flex flex-col items-center gap-3">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary" />
            <p className="text-sm text-muted-foreground">Cargando datos del cliente...</p>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between">
        <h1 className="text-2xl sm:text-3xl font-bold">Ventas</h1>
        <Button onClick={() => setShowForm(!showForm)}><Plus className="h-4 w-4 mr-2" />Nueva Venta</Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {showForm && (
        <Card>
          <CardHeader><CardTitle>Crear Venta</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label>Contacto</Label>
                <ContactSearchSelect
                  contacts={contacts}
                  value={form.contactId}
                  onValueChange={(v) => setForm({ ...form, contactId: v })}
                  placeholder="Seleccionar"
                />
              </div>
              <div>
                <Label>Tipo</Label>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="REGULAR">Regular</SelectItem>
                    <SelectItem value="CONSIGNMENT">Consignación</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {form.type === "CONSIGNMENT" && (
              <div className="rounded-md border p-3 space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="buildPlanSale"
                    checked={form.buildPlan}
                    onChange={(e) => setForm({ ...form, buildPlan: e.target.checked })}
                    className="h-4 w-4"
                  />
                  <Label htmlFor="buildPlanSale">Armar plan de cuotas para esta venta</Label>
                </div>
                {form.buildPlan && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="saleCuotas">Cantidad de cuotas</Label>
                        <Input
                          id="saleCuotas"
                          type="number"
                          min={2}
                          max={60}
                          value={form.installmentCount}
                          onChange={(e) => setForm({ ...form, installmentCount: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="saleFrecuencia">Frecuencia</Label>
                        <Select
                          value={form.frequency}
                          onValueChange={(v) => setForm({ ...form, frequency: v as PlanFrequency })}
                        >
                          <SelectTrigger id="saleFrecuencia"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="MONTHLY">{PLAN_FREQUENCY_LABEL.MONTHLY}</SelectItem>
                            <SelectItem value="BIWEEKLY">{PLAN_FREQUENCY_LABEL.BIWEEKLY}</SelectItem>
                            <SelectItem value="WEEKLY">{PLAN_FREQUENCY_LABEL.WEEKLY}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div>
                      <Label htmlFor="salePrimerVto">Primer vencimiento</Label>
                      <Input
                        id="salePrimerVto"
                        type="date"
                        value={form.firstDueDate}
                        onChange={(e) => setForm({ ...form, firstDueDate: e.target.value })}
                      />
                    </div>
                    {installmentPreview.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {installmentPreview.length} cuotas de {formatCurrency(installmentPreview[0].amount)} aprox. cada una
                        {" "}(la última ajusta el redondeo), primera el {formatDate(installmentPreview[0].dueDate.toISOString())}.
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            <div>
              <Label>Productos</Label>
              {tierDelCliente && (
                <p className="mt-1 flex items-center gap-1 text-sm font-medium text-primary">
                  <Tag className="h-3.5 w-3.5" />
                  {describeTag(tierDelCliente)}: se aplica solo a cada producto.
                </p>
              )}
              {form.items.map((item, idx) => (
                <div key={idx} className="mt-2">
                  {item.productUnitId && (
                    <p className="text-xs text-primary font-medium mb-1">
                      Rollo: {idx === 0 && preselectedUnitCode ? preselectedUnitCode : item.productUnitId}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <ProductSearchSelect
                      products={products}
                      value={item.productId}
                      onValueChange={(v) => updateItem(idx, "productId", v)}
                      placeholder="Seleccionar"
                      showPrice={false}
                      className="flex-1"
                    />
                    <Input type="number" className="w-20" aria-label={item.meters ? "Cantidad de cortes" : "Cantidad"} value={item.quantity} disabled={!!item.productUnitId} onChange={(e) => updateItem(idx, "quantity", Math.max(1, parseInt(e.target.value) || 1))} min={1} />
                    <Input type="number" className="w-28" value={item.unitPrice} onChange={(e) => updateItem(idx, "unitPrice", parseFloat(e.target.value) || 0)} />
                    <span className="flex items-center w-28 text-sm">{formatCurrency(item.quantity * item.unitPrice)}</span>
                    {form.items.length > 1 && <Button variant="ghost" size="icon" aria-label="Eliminar item" onClick={() => setForm({ ...form, items: form.items.filter((_, i) => i !== idx) })}><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                  {(() => {
                    const p = products.find((x) => x.id === item.productId);
                    if (!p?.meterPrice || item.productUnitId) return null;
                    const rollos = openRolls[item.productId] ?? [];
                    const rollo = rollos.find((r) => r.id === item.sourceRollId);
                    const pedidos = (item.meters ?? 0) * item.quantity;
                    return (
                      <div className="mt-1 flex flex-wrap items-center gap-2 pl-1 text-xs">
                        <label className="flex items-center gap-1.5">
                          <input type="checkbox" className="h-4 w-4" checked={!!item.meters} onChange={(e) => setPorMetro(idx, e.target.checked)} />
                          Por metro ({formatCurrency(p.meterPrice)} el metro)
                        </label>
                        {item.meters !== undefined && (
                          rollos.length === 0 ? (
                            <span className="text-destructive">No hay rollos abiertos: abrí uno en la ficha del producto.</span>
                          ) : (
                            <>
                              <select
                                aria-label="Rollo del que se corta"
                                className="h-7 rounded-md border border-border bg-background px-2"
                                value={item.sourceRollId ?? ""}
                                onChange={(e) => updateItem(idx, "sourceRollId", e.target.value)}
                              >
                                {rollos.map((r) => (
                                  <option key={r.id} value={r.id}>{r.fullRollCode} · quedan {r.quedanM} m</option>
                                ))}
                              </select>
                              <label className="flex items-center gap-1">
                                <Input type="number" min={1} step={1} className="h-7 w-16" aria-label="Metros por corte" value={item.meters}
                                  onChange={(e) => updateItem(idx, "meters", Math.max(1, parseInt(e.target.value) || 1))} />
                                m por corte
                              </label>
                              <label className="flex items-center gap-1">
                                <Input type="number" min={1} max={50} step={1} className="h-7 w-14" aria-label="Garantías por corte" value={item.warrantiesPerCut ?? 1}
                                  onChange={(e) => updateItem(idx, "warrantiesPerCut", Math.max(1, parseInt(e.target.value) || 1))} />
                                garantía(s) por corte
                              </label>
                              {rollo && pedidos > rollo.quedanM && (
                                <span className="text-destructive">Pedís {pedidos} m y al rollo le quedan {rollo.quedanM} m.</span>
                              )}
                            </>
                          )
                        )}
                      </div>
                    );
                  })()}
                  {/* El descuento de esta linea.
                      Viene PRECARGADO con lo pactado para este producto y este
                      cliente: el operador no tiene que acordarse del acuerdo, y
                      olvidarlo (el cliente paga de mas) o aplicarlo donde no
                      corresponde (margen regalado) deja de ser posible por descuido.
                      Cambiarlo sigue estando permitido —es ADMIN+ quien llega a este
                      formulario— y queda anotado en el registro de actividad. */}
                  <div className={`mt-1 flex items-center gap-2 pl-1 ${item.meters ? "hidden" : ""}`}>
                    <Tag className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <select
                      aria-label={`Descuento del item ${idx + 1}`}
                      className="h-7 rounded-md border border-border bg-background px-2 text-xs"
                      disabled={!form.contactId || tagsLoading}
                      value={
                        item.discountTagId === undefined
                          ? (productTags[item.productId]?.id ?? "")
                          : (item.discountTagId ?? "")
                      }
                      onChange={(e) => {
                        const value = e.target.value;
                        const items = [...form.items];
                        // Elegir exactamente lo pactado no es un override: se vuelve
                        // a `undefined` para que el servidor no lo registre como tal.
                        const pactada = productTags[item.productId]?.id ?? "";
                        if (value === pactada) delete items[idx].discountTagId;
                        else items[idx].discountTagId = value === "" ? null : value;
                        setForm({ ...form, items });
                      }}
                    >
                      <option value="">Sin descuento</option>
                      {/* Un acuerdo viejo por producto puede no ser un escalafón. */}
                      {[productTags[item.productId], ...allTags]
                        .filter((t, i, todas) => t && todas.findIndex((x) => x?.id === t.id) === i)
                        .map((t) => (
                          <option key={t!.id} value={t!.id}>{describeTag(t!)}</option>
                        ))}
                    </select>
                    {totals.perLine[idx]?.tagDiscount > 0 && (
                      <span className="text-xs font-medium text-primary">
                        −{formatCurrency(totals.perLine[idx].tagDiscount)}
                      </span>
                    )}
                    {/* Con promoción, el descuento no es el porcentaje pelado: se explica. */}
                    {lineTags[idx]?.label && (
                      <span className="text-xs text-muted-foreground">{lineTags[idx]!.label}</span>
                    )}
                    {item.discountTagId !== undefined && (
                      <span className="text-xs text-amber-600">
                        cambiado a mano (lo pactado:{" "}
                        {productTags[item.productId]
                          ? describeTag(productTags[item.productId]!)
                          : "sin descuento"}
                        )
                      </span>
                    )}
                  </div>
                </div>
              ))}
              <Button variant="outline" size="sm" className="mt-2" onClick={() => setForm({ ...form, items: [...form.items, { productId: "", quantity: 1, unitPrice: 0 }] })}><Plus className="h-4 w-4 mr-1" />Item</Button>
            </div>
            <div className="flex gap-4 items-end">
              <div>
                <Label htmlFor="saleDescuento">Descuento a mano</Label>
                <Input id="saleDescuento" type="number" value={form.discount} onChange={(e) => setForm({ ...form, discount: parseFloat(e.target.value) || 0 })} className="w-32" />
              </div>
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">Subtotal: {formatCurrency(totals.subtotal)}</p>
                {totals.tagDiscount > 0 && (
                  <p className="text-sm font-medium text-primary flex items-center gap-1">
                    <Tag className="h-3.5 w-3.5" />
                    {resumenDescuentos(totals.perLine)}: −{formatCurrency(totals.tagDiscount)}
                  </p>
                )}
                {totals.manualDiscount > 0 && (
                  <p className="text-sm text-muted-foreground">Descuento a mano: −{formatCurrency(totals.manualDiscount)}</p>
                )}
                <p className="text-lg font-bold">Total: {formatCurrency(totals.total)}</p>
                {form.discount > 0 && totals.manualDiscount < form.discount && (
                  <p className="text-xs text-destructive">
                    El descuento a mano se recortó a {formatCurrency(totals.manualDiscount)}: junto con los
                    descuentos por ítem dejaba la venta en cero o en negativo.
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="requiresFacturaSale"
                checked={form.requiresFactura}
                onChange={(e) => setForm({ ...form, requiresFactura: e.target.checked })}
                className="h-4 w-4"
              />
              <Label htmlFor="requiresFacturaSale">Requiere facturación</Label>
            </div>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted p-3 text-sm text-muted-foreground">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {form.requiresFactura
                ? "El total no cambia: los precios ya incluyen el IVA. Al confirmar la venta le llega el aviso a quien factura."
                : "Precios de lista en pesos al dólar Banco Nación de hoy, con el IVA incluido."}
            </div>
            {/* Qué pasa con la venta además de crearla. Todo se resuelve en el
                mismo request (ver `action` en POST /api/sales). */}
            <div className="space-y-2 border-t pt-4">
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => handleCreate("deliver")} disabled={creating || !form.contactId}>
                  <PackageCheck className="h-4 w-4 mr-2" />Confirmar y entregar
                </Button>
                <Button variant="outline" onClick={() => handleCreate("confirm")} disabled={creating || !form.contactId}>
                  <CheckCircle2 className="h-4 w-4 mr-2" />Confirmar sin entregar
                </Button>
                <Button variant="ghost" onClick={() => handleCreate("save")} disabled={creating || !form.contactId}>
                  <Save className="h-4 w-4 mr-2" />Guardar pendiente
                </Button>
                <Button variant="ghost" className="ml-auto" onClick={() => setShowForm(false)} disabled={creating}>Cancelar</Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Confirmar descuenta el stock y asigna los rollos de garantía. Pendiente no mueve stock: sirve para
                una venta sin stock todavía, que se confirma después desde su ficha.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-6">
          <div className="mb-4 flex items-center gap-2">
            <Label htmlFor="saleProgressFilter" className="text-sm text-muted-foreground">Venta</Label>
            <Select value={progressFilter} onValueChange={(v) => setProgressFilter(v as SaleProgress | "ALL")}>
              <SelectTrigger id="saleProgressFilter" className="w-56"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todas</SelectItem>
                {SALE_PROGRESS_ORDER.map((p) => (
                  <SelectItem key={p} value={p}>{SALE_PROGRESS_LABEL[p]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {loading ? <p>Cargando...</p> : (
            <>
            {/* ── Vista móvil ── */}
            <div className="md:hidden space-y-2">
              {visibleSales.length === 0 && <p className="text-center text-muted-foreground py-8 text-sm">No hay ventas</p>}
              {visibleSales.map((sale) => {
                const progress = saleProgress(sale.status, sale.remito);
                const paid = sale.payments?.reduce((s, p) => s + parseFloat(p.amount), 0) || 0;
                const total = parseFloat(sale.total);
                return (
                  <div key={sale.id} className="flex items-center gap-3 rounded-lg border px-3 py-2.5 cursor-pointer hover:bg-muted/50" onClick={() => router.push(`/sales/${sale.id}`)}>
                    <div className="flex-1 min-w-0 space-y-0.5">
                      <p className="font-medium text-sm truncate">
                        <span className="font-mono text-[10px] text-muted-foreground mr-1.5">#{sale.number}</span>
                        {sale.contact?.company || `${sale.contact?.firstName ?? ""} ${sale.contact?.lastName ?? ""}`.trim()}
                      </p>
                      <div className="flex items-center gap-2 text-xs">
                        <Badge variant={sale.type === "CONSIGNMENT" ? "outline" : "default"} className="text-[10px] px-1.5 py-0">{sale.type === "CONSIGNMENT" ? "Consignación" : "Regular"}</Badge>
                        <Badge className={`${SALE_PROGRESS_BADGE_CLASS[progress]} text-[10px] px-1.5 py-0`}>{SALE_PROGRESS_LABEL[progress]}</Badge>
                        <Badge variant={paid >= total ? "default" : "destructive"} className="text-[10px] px-1.5 py-0">{paid >= total ? "Pagado" : "Sin cobrar"}</Badge>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{formatCurrency(sale.total)}</span>
                        <span>{formatDate(sale.createdAt)}</span>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                  </div>
                );
              })}
            </div>

            {/* ── Vista desktop ── */}
            <div className="hidden md:block">
            <Table>
              <TableHeader><TableRow>
                <TableHead>#</TableHead><TableHead>Cliente</TableHead><TableHead>Tipo</TableHead><TableHead>Total</TableHead><TableHead>Pagado</TableHead><TableHead>Venta</TableHead><TableHead>Cobro</TableHead><TableHead>Fecha</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {visibleSales.map((sale) => {
                  const progress = saleProgress(sale.status, sale.remito);
                  const paid = sale.payments?.reduce((s, p) => s + parseFloat(p.amount), 0) || 0;
                  const total = parseFloat(sale.total);
                  return (
                    <TableRow key={sale.id} className="cursor-pointer hover:bg-muted/50" onClick={() => router.push(`/sales/${sale.id}`)}>
                      <TableCell>#{sale.number}</TableCell>
                      <TableCell>{sale.contact?.company || `${sale.contact?.firstName ?? ""} ${sale.contact?.lastName ?? ""}`.trim()}</TableCell>
                      <TableCell><Badge variant={sale.type === "CONSIGNMENT" ? "outline" : "default"}>{sale.type === "CONSIGNMENT" ? "Consignación" : "Regular"}</Badge></TableCell>
                      <TableCell>{formatCurrency(sale.total)}</TableCell>
                      <TableCell>{formatCurrency(paid)}</TableCell>
                      <TableCell><Badge className={SALE_PROGRESS_BADGE_CLASS[progress]}>{SALE_PROGRESS_LABEL[progress]}</Badge></TableCell>
                      <TableCell><Badge variant={paid >= total ? "default" : "destructive"}>{paid >= total ? "Pagado" : "Sin cobrar"}</Badge></TableCell>
                      <TableCell>{formatDate(sale.createdAt)}</TableCell>
                    </TableRow>
                  );
                })}
                {visibleSales.length === 0 && <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground">No hay ventas</TableCell></TableRow>}
              </TableBody>
            </Table>
            </div>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={stockPrompt !== null} onOpenChange={(o) => !o && setStockPrompt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><AlertTriangle className="h-5 w-5" />No se pudo confirmar</DialogTitle>
            <DialogDescription>
              {stockPrompt} La venta no se creó. ¿La guardo como pendiente? Queda registrada sin mover stock, y se
              confirma desde su ficha cuando entre la mercadería.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStockPrompt(null)}>Volver al formulario</Button>
            <Button
              onClick={() => { setStockPrompt(null); handleCreate("save"); }}
              disabled={creating}
            >
              <Save className="h-4 w-4 mr-2" />Guardar pendiente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={creditTierPrompt} onOpenChange={(o) => !o && setCreditTierPrompt(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><CreditCard className="h-5 w-5" />Falta un escalafón de crédito</DialogTitle>
            <DialogDescription>
              Este cliente todavía no tiene un escalafón asignado — hace falta uno para vender a consignación. Elegilo acá y seguimos con la venta.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Select value={selectedTierId} onValueChange={setSelectedTierId}>
              <SelectTrigger><SelectValue placeholder="Elegir escalafón" /></SelectTrigger>
              <SelectContent>
                {creditTiers.map((t) => (
                  <SelectItem key={t.id} value={t.id}>{t.code} — {t.name} (hasta {formatCurrency(Number(t.limit))})</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {tierError && <p className="text-sm text-destructive">{tierError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreditTierPrompt(false)}>Cancelar</Button>
            <Button onClick={assignTierAndRetry} disabled={tierSaving || !selectedTierId}>
              {tierSaving ? "Guardando..." : "Asignar y continuar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
