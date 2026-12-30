import { vi } from "vitest";

/**
 * Preparación de las pruebas de integración.
 *
 * Primero la guardia de la base: estas pruebas escriben, así que solo aceptan
 * una base local cuyo nombre termine en `_test`. Después, todo lo que sale del
 * proceso (sesión, dólar, avisos, mails, push) queda simulado.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Falta TEST_DATABASE_URL: las pruebas de integración necesitan una base descartable.");
const { hostname, pathname } = new URL(url);
if (!["127.0.0.1", "localhost"].includes(hostname) || !pathname.replace(/^\//, "").endsWith("_test")) {
  throw new Error("TEST_DATABASE_URL tiene que apuntar a 127.0.0.1/localhost y a una base que termine en _test.");
}
process.env.DATABASE_URL = url;
delete process.env.DATABASE_URL_DEMO;
process.env.MOBILE_API_JWT_SECRET = "secreto-solo-de-pruebas";

// Red de seguridad: si algo quedó sin simular, falla en vez de salir a internet.
vi.stubGlobal("fetch", () => {
  throw new Error("Las pruebas de integración no salen a la red");
});

vi.mock("@/lib/auth", () => ({ auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));

vi.mock("@/lib/exchange-rate", () => ({
  getUsdRate: vi.fn(async () => ({ venta: 1000, fecha: "2026-12-01T00:00:00.000Z" })),
  getRecentRates: vi.fn(async () => [1000]),
}));

vi.mock("@/lib/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications")>()),
  notifyAdmins: vi.fn(async () => {}),
  sendNotification: vi.fn(async () => {}),
  logOperatorAction: vi.fn(async () => {}),
}));

vi.mock("@/lib/client-portal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-portal")>()),
  notifyNewPurchase: vi.fn(async () => {}),
}));

vi.mock("@/lib/factura-notify", () => ({ avisarFacturaPendiente: vi.fn(async () => {}) }));

vi.mock("@/lib/push", () => ({
  createNotifications: vi.fn(async () => {}),
  pushToUsers: vi.fn(),
  vapidPublicKey: vi.fn(() => null),
}));

vi.mock("@/lib/mailer", () => ({
  transporter: { sendMail: vi.fn(async () => ({})) },
  FROM: () => "pruebas@localhost",
  isSmtpConfigured: () => false,
}));
