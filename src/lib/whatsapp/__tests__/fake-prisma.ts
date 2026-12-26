import { Prisma } from "@prisma/client";

/**
 * Prisma de juguete, en memoria, con solo lo que usa el procesador del webhook.
 *
 * No intenta ser Prisma: implementa las pocas consultas que hacemos y, sobre
 * todo, **se comporta como la base en lo que importa para estas pruebas** — una
 * clave única repetida tira P2002, y `updateMany` filtra por las mismas
 * condiciones (`OR`, `in`, `null`) con las que lo escribimos. Cada operación cede
 * el turno antes de ejecutar, para que dos entregas "simultáneas" (Promise.all)
 * se intercalen como lo harían contra una base real.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Comparable = Date | string | number;
type OrderBy = Record<string, "asc" | "desc">;

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Where[]).some((w) => matches(row, w));
    if (key === "AND") return (cond as Where[]).every((w) => matches(row, w));
    const value = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      // Una relación guardada dentro de la fila: `{ contact: { AND: [...] } }`.
      if (value !== null && typeof value === "object" && !(value instanceof Date)) return matches(value as Row, cond as Where);
      const c = cond as Record<string, unknown>;
      const compare = (op: string, ok: (a: Comparable, b: Comparable) => boolean) =>
        !(op in c) || (value != null && ok(value as Comparable, c[op] as Comparable));
      if (Array.isArray(c.in) && !c.in.includes(value)) return false;
      if (Array.isArray(c.notIn) && c.notIn.includes(value)) return false;
      if ("not" in c && value === c.not) return false;
      if ("equals" in c && value !== c.equals) return false;
      if ("contains" in c && !String(value ?? "").toLowerCase().includes(String(c.contains).toLowerCase())) return false;
      return (
        compare("gte", (x, y) => x >= y) &&
        compare("gt", (x, y) => x > y) &&
        compare("lte", (x, y) => x <= y) &&
        compare("lt", (x, y) => x < y)
      );
    }
    if (value instanceof Date && cond instanceof Date) return value.getTime() === cond.getTime();
    return value === cond;
  });
}

function uniqueViolation(target: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(`Unique constraint failed on ${target}`, {
    code: "P2002",
    clientVersion: "test",
    meta: { target: [target] },
  });
}

export class FakeTable {
  rows: Row[] = [];
  private counter = 0;
  constructor(
    private readonly unique: string[] = [],
    private readonly defaults: () => Row = () => ({})
  ) {}

  reset(): void {
    this.rows = [];
    this.counter = 0;
  }

  async findUnique(args: { where: Where; select?: unknown }): Promise<Row | null> {
    await tick();
    return this.rows.find((r) => matches(r, args.where)) ?? null;
  }

  async findUniqueOrThrow(args: { where: Where; select?: unknown }): Promise<Row> {
    const row = await this.findUnique(args);
    if (!row) throw new Error("Registro no encontrado");
    return row;
  }

  async findFirst(args: { where?: Where; orderBy?: OrderBy } = {}): Promise<Row | null> {
    return (await this.findMany({ ...args, take: 1 }))[0] ?? null;
  }

  async findMany(args: { where?: Where; orderBy?: OrderBy; take?: number } = {}): Promise<Row[]> {
    await tick();
    let out = this.rows.filter((r) => matches(r, args.where ?? {}));
    if (args.orderBy) {
      const [[field, dir]] = Object.entries(args.orderBy);
      const sign = dir === "desc" ? -1 : 1;
      out = [...out].sort((a, b) => (a[field]! < b[field]! ? -sign : a[field]! > b[field]! ? sign : 0));
    }
    return args.take ? out.slice(0, args.take) : out;
  }

  async count(args: { where?: Where } = {}): Promise<number> {
    await tick();
    return this.rows.filter((r) => matches(r, args.where ?? {})).length;
  }

  /** Solo lo que usan `template-tags.ts` y `payments.ts`: `_count._all`, `_max` y `_sum`. */
  async groupBy(args: {
    by: string[];
    where?: Where;
    _count?: { _all?: boolean };
    _max?: Record<string, boolean>;
    _sum?: Record<string, boolean>;
  }): Promise<Row[]> {
    await tick();
    const groups = new Map<string, Row[]>();
    for (const r of this.rows.filter((row) => matches(row, args.where ?? {}))) {
      const key = JSON.stringify(args.by.map((f) => r[f] ?? null));
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return [...groups.values()].map((rows) => {
      const out: Row = Object.fromEntries(args.by.map((f) => [f, rows[0][f] ?? null]));
      if (args._count) out._count = { _all: rows.length };
      if (args._sum) {
        out._sum = Object.fromEntries(
          Object.keys(args._sum).map((f) => [f, rows.reduce((total, r) => total + Number(r[f] ?? 0), 0)])
        );
      }
      if (args._max) {
        out._max = Object.fromEntries(
          Object.keys(args._max).map((f) => [
            f,
            rows.map((r) => r[f]).reduce((a, b) => (b != null && (a == null || (b as Date) > (a as Date)) ? b : a), null),
          ])
        );
      }
      return out;
    });
  }

  async create(args: { data: Row }): Promise<Row> {
    await tick();
    for (const key of this.unique) {
      if (this.rows.some((r) => r[key] !== undefined && r[key] === args.data[key])) throw uniqueViolation(key);
    }
    const row: Row = { id: `row_${++this.counter}`, ...this.defaults(), ...args.data };
    this.rows.push(row);
    return row;
  }

  async update(args: { where: Where; data: Row }): Promise<Row> {
    await tick();
    const row = this.rows.find((r) => matches(r, args.where));
    if (!row) throw new Error("Registro no encontrado");
    Object.assign(row, args.data);
    return row;
  }

  async updateMany(args: { where: Where; data: Row }): Promise<{ count: number }> {
    await tick();
    const hit = this.rows.filter((r) => matches(r, args.where));
    for (const r of hit) Object.assign(r, args.data);
    return { count: hit.length };
  }

  async upsert(args: { where: Where; create: Row; update: Row }): Promise<Row> {
    await tick();
    const row = this.rows.find((r) => matches(r, args.where));
    if (row) return Object.assign(row, args.update);
    return this.create({ data: args.create });
  }

  async delete(args: { where: Where }): Promise<Row> {
    await tick();
    const i = this.rows.findIndex((r) => matches(r, args.where));
    if (i < 0) throw new Error("Registro no encontrado");
    return this.rows.splice(i, 1)[0];
  }

  async deleteMany(args: { where?: Where } = {}): Promise<{ count: number }> {
    await tick();
    const keep = this.rows.filter((r) => !matches(r, args.where ?? {}));
    const count = this.rows.length - keep.length;
    this.rows = keep;
    return { count };
  }
}

/**
 * Emula la única consulta cruda que hacemos (buscar fichas por los últimos
 * dígitos del teléfono, ver `findContactsByPhone`): el único valor enlazado es
 * el sufijo, y su largo es el de la comparación.
 */
async function queryRaw(sql: { values?: unknown[] }): Promise<{ id: string }[]> {
  await tick();
  // El bloqueo de una venta (`lockSale`): acá no hay filas que bloquear.
  if (!sql.values) return [];
  const suffix = String(sql.values[0]);
  const endsWith = (v: unknown) => {
    const digits = String(v ?? "").replace(/\D/g, "");
    return digits.length >= suffix.length && digits.endsWith(suffix);
  };
  return fakePrisma.contact.rows
    .filter((r) => endsWith(r.whatsapp) || endsWith(r.phone) || endsWith(r.phoneE164))
    .slice(0, 5)
    .map((r) => ({ id: String(r.id) }));
}

export const fakePrisma = {
  $queryRaw: queryRaw,
  $executeRaw: async () => 0,
  /** Sin vuelta atrás: alcanza para mirar qué se escribió. */
  $transaction: async (run: (tx: unknown) => Promise<unknown>): Promise<unknown> => run(fakePrisma),
  whatsAppCloudMessage: new FakeTable(["wamid"], () => ({
    status: null,
    statusUpdatedAt: null,
    errors: null,
    contactId: null,
    sentById: null,
    templateName: null,
    createdAt: new Date(),
  })),
  whatsAppCloudContact: new FakeTable(["waId"], () => ({
    name: null,
    profile: null,
    contactId: null,
    firstSeen: new Date(),
    lastSeen: new Date(),
  })),
  contact: new FakeTable([], () => ({ deletedAt: null })),
  whatsAppAssistantMessage: new FakeTable(["wamid"], () => ({
    replyWamid: null,
    repliedAt: null,
    replyError: null,
    createdAt: new Date(),
  })),
  // Asistente de visitas (src/lib/visit-assistant).
  whatsAppAssistantSession: new FakeTable(["id"]),
  whatsAppAssistantNotice: new FakeTable(["key", "wamid"], () => ({
    status: "PENDING",
    attempts: 1,
    sentAt: null,
    answeredAt: null,
    error: null,
  })),
  visit: new FakeTable([], () => ({ completed: false, completedDate: null, notes: null, result: null, createdAt: new Date(0) })),
  leadActivity: new FakeTable(),
  user: new FakeTable(["email"], () => ({ deletedAt: null })),
  setting: new FakeTable(["key"]),
  // Asistente del CRM (src/lib/crm-assistant).
  product: new FakeTable(["sku"], () => ({ active: true, sku: null, stock: 0 })),
  stockMovement: new FakeTable(),
  sale: new FakeTable(["number"], () => ({ status: "PENDING", createdAt: new Date(0) })),
  payment: new FakeTable(),
  paymentPlan: new FakeTable(),
  paymentAllocation: new FakeTable(),
  saleReturn: new FakeTable(),
  quote: new FakeTable([], () => ({ number: 101, status: "DRAFT" })),
  call: new FakeTable(),
  crmTask: new FakeTable([], () => ({ done: false, createdAt: new Date(0) })),
  crmTaskTag: new FakeTable(),
  warrantyClaim: new FakeTable([], () => ({ status: "OPEN", resolutionNotes: null, createdAt: new Date(0), updatedAt: new Date(0) })),
};

export function resetFakePrisma(): void {
  for (const table of Object.values(fakePrisma)) if (table instanceof FakeTable) table.reset();
}
