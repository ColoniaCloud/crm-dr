import { prisma } from "@/lib/prisma";
import { transporter, FROM } from "@/lib/mailer";
import { BRAND } from "@/lib/brand";
import { esDemo } from "@/lib/demo-context";
import { createNotifications } from "@/lib/push";

/**
 * Tope de lo que se manda adjunto en un aviso. El portal ya recomprime las
 * fotos antes de subirlas, así que esto es el backstop: un adjunto de más
 * rebota el mail entero en el servidor SMTP y el admin se queda sin el aviso.
 * Mejor el aviso sin la foto que ningún aviso.
 */
const MAX_ADJUNTO_BYTES = 4 * 1024 * 1024;

function cabeEnUnMail(base64: string): boolean {
  // 3 bytes reales por cada 4 caracteres de base64.
  return Math.floor((base64.length * 3) / 4) <= MAX_ADJUNTO_BYTES;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeWa(raw: string): string {
  const d = raw.replace(/\D/g, "");
  if (!d) return d;
  if (d.startsWith("54")) return d;
  if (d.startsWith("0")) return "54" + d.slice(1);
  if (d.length <= 10) return "54" + d;
  return d;
}

export interface AssignmentContact {
  name: string;
  phone?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  city?: string | null;
  state?: string | null;
}

/**
 * Builds the rich HTML message for a call or visit assignment.
 * Used both for the in-app notification and the email body.
 */
export function buildAssignmentMessage(params: {
  eventType: "call" | "visit";
  contact: AssignmentContact;
  scheduledAt: string;
  durationMin?: number | null;
  notes?: string | null;
}): string {
  const { eventType, contact, scheduledAt, durationMin, notes } = params;

  const eventLabel = eventType === "call" ? "llamada" : "visita";
  const duration = durationMin ? ` (${durationMin} min)` : "";
  const location = [contact.city, contact.state].filter(Boolean).join(", ");
  const waRaw = contact.whatsapp?.trim() || contact.phone?.trim() || null;
  const waNum = waRaw ? normalizeWa(waRaw) : null;

  const btn =
    "display:inline-block;padding:8px 18px;border-radius:6px;text-decoration:none;" +
    "font-size:13px;font-weight:600;margin:0 6px 6px 0;";

  const phoneBtn = contact.phone
    ? `<a href="tel:${escapeHtml(contact.phone)}" style="${btn}background:#1d4ed8;color:#fff;">📞 Llamar</a>`
    : "";
  const waBtn = waNum
    ? `<a href="https://wa.me/${escapeHtml(waNum)}" style="${btn}background:#16a34a;color:#fff;" target="_blank">💬 WhatsApp</a>`
    : "";
  const emailBtn = contact.email
    ? `<a href="mailto:${escapeHtml(contact.email)}" style="${btn}background:#7c3aed;color:#fff;">✉️ Email</a>`
    : "";

  const hasActions = phoneBtn || waBtn || emailBtn;

  return `
<p style="margin:0 0 14px 0;color:#333;font-size:14px;">
  Se te asignó una <strong>${eventLabel}</strong> para el
  <strong style="color:#111;">${escapeHtml(scheduledAt)}</strong>${escapeHtml(duration)}.
</p>
<div style="background:#f4f4f5;border-radius:8px;padding:14px 16px;margin-bottom:14px;border:1px solid #e4e4e7;">
  <p style="margin:0 0 6px 0;font-weight:700;font-size:15px;color:#111;">${escapeHtml(contact.name)}</p>
  ${location ? `<p style="margin:0 0 4px 0;color:#666;font-size:13px;">📍 ${escapeHtml(location)}</p>` : ""}
  ${contact.phone ? `<p style="margin:0 0 4px 0;color:#555;font-size:13px;">📞 ${escapeHtml(contact.phone)}</p>` : ""}
  ${contact.email ? `<p style="margin:0 0 4px 0;color:#555;font-size:13px;">✉️ ${escapeHtml(contact.email)}</p>` : ""}
  ${contact.whatsapp ? `<p style="margin:0;color:#555;font-size:13px;">💬 ${escapeHtml(contact.whatsapp)}</p>` : ""}
</div>
${hasActions ? `<div style="margin-bottom:${notes ? "14" : "0"}px;">${phoneBtn}${waBtn}${emailBtn}</div>` : ""}
${notes ? `<p style="margin:0;color:#555;font-size:13px;padding:10px 14px;background:#fffbeb;border-radius:6px;border-left:3px solid #f59e0b;">📝 <em>${escapeHtml(notes)}</em></p>` : ""}
  `.trim();
}

export interface NotifyPayload {
  userId: string;
  userEmail: string;
  userName: string;
  type: string;
  title: string;
  message: string;
  link?: string;
  baseUrl?: string;
}

/**
 * Aviso a los administradores del CRM: campanita, y opcionalmente correo.
 *
 * **No corre en una sesión de demostración.** Generar un sub-código de garantía
 * dispara este aviso, así que sin la guardia cada curioso que entre a la demo
 * le llenaría la campanita al equipo. Y no alcanzaría con que las filas
 * cayeran en la base de demo: el aviso de reclamos manda correo de verdad.
 */
export async function notifyAdmins(payload: {
  type: string;
  title: string;
  message: string;
  link?: string;
  /**
   * Además de la campanita, mandar mail a cada admin.
   *
   * **Es opt-in a propósito.** `notifyAdmins` lo usan 17 lugares —cada lead que
   * entra, cada venta, cada llamada agendada— y mandar correo en todos
   * convertiría el aviso en ruido: un sistema que manda mail por todo termina
   * con sus mails en la carpeta de "no leídos para siempre", y el día que pasa
   * algo importante nadie lo ve.
   *
   * Prenderlo solo donde el aviso tiene que salir del CRM porque alguien de
   * afuera está esperando una respuesta. Hoy: los reclamos de garantía.
   */
  email?: boolean;
  /**
   * Archivos que viajan con el correo. Existen para que el aviso se pueda
   * resolver leyéndolo: el comprobante de un pago declarado desde el portal
   * vivía solo en la base, y el operador que abría el mail veía "Comprobante:
   * sí" y ninguna imagen — tenía que entrar al CRM a buscarla.
   *
   * Las imágenes van incrustadas en el cuerpo (`cid:`), así que se ven sin
   * abrir nada, también desde el celular. Lo que no es imagen va como adjunto
   * común.
   */
  adjuntos?: Array<{ filename: string; base64: string; contentType: string }>;
}) {
  // La campanita y los correos son del equipo real. Una sesion de demostracion
  // no tiene por que aparecer ahi.
  if (esDemo()) return;

  try {
    const admins = await prisma.user.findMany({
      where: { role: { in: ["ADMIN", "SUPERADMIN"] }, deletedAt: null },
      select: { id: true, email: true, name: true },
    });
    if (admins.length === 0) return;

    await createNotifications(
      admins.map((admin) => ({
        userId: admin.id,
        type: payload.type,
        title: payload.title,
        message: payload.message,
        link: payload.link ?? null,
      })),
    );

    if (!payload.email || !process.env.SMTP_USER) return;

    const origin = process.env.NEXTAUTH_URL || "";

    // Nodemailer arma el MIME: los adjuntos con `cid` quedan como
    // multipart/related y el <img src="cid:..."> de abajo los resuelve.
    const adjuntos = (payload.adjuntos ?? []).filter((a) => {
      if (cabeEnUnMail(a.base64)) return true;
      console.warn("[notifyAdmins] adjunto descartado por tamaño:", a.filename);
      return false;
    });
    const piezas = adjuntos.map((a, i) => {
      const esImagen = a.contentType.startsWith("image/");
      return {
        filename: a.filename,
        content: a.base64,
        encoding: "base64" as const,
        contentType: a.contentType,
        ...(esImagen ? { cid: `adjunto${i}@crm.kristallfilm.com` } : {}),
      };
    });
    const imagenesEnElCuerpo = piezas
      .filter((p) => "cid" in p)
      .map(
        (p) =>
          `<img src="cid:${(p as { cid: string }).cid}" alt="${escapeHtml(p.filename)}" style="display:block;max-width:100%;border:1px solid #e5e7eb;border-radius:8px;margin:0 0 16px 0;">`
      )
      .join("");

    // Los dos casos en que el archivo existe pero no se puede mostrar acá
    // adentro. Sin esta línea el mail se ve igual que uno sin comprobante, y el
    // operador no tiene forma de saber que hay algo para mirar.
    const nota = (() => {
      if (adjuntos.length < (payload.adjuntos ?? []).length) {
        return "El archivo adjunto era demasiado pesado para el correo. Está en el CRM.";
      }
      const noImagen = piezas.filter((p) => !("cid" in p)).length;
      if (noImagen > 0) {
        return noImagen === 1
          ? "El archivo va adjunto a este correo."
          : "Los archivos van adjuntos a este correo.";
      }
      return "";
    })();
    const notaHtml = nota
      ? `<p style="color:#6b7280;font-size:13px;margin:0 0 20px 0;">${escapeHtml(nota)}</p>`
      : "";
    const boton = payload.link
      ? `<a href="${origin}${escapeHtml(payload.link)}" style="display:inline-block;padding:10px 20px;background:#18181b;color:#fff;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600;">Ver en el CRM</a>`
      : "";

    // En serie y con catch por destinatario: que a uno le rebote el correo no
    // puede dejar a los demás sin aviso, ni tumbar la operación que disparó
    // esto — el reclamo ya está guardado.
    for (const admin of admins) {
      if (!admin.email) continue;
      try {
        await transporter.sendMail({
          from: FROM(),
          to: admin.email,
          subject: payload.title,
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:540px;margin:0 auto;padding:24px;background:#f9fafb;">
              <div style="background:#fff;border-radius:10px;padding:28px;border:1px solid #e5e7eb;">
                <p style="margin:0 0 4px 0;font-size:12px;font-weight:600;letter-spacing:.08em;color:#6b7280;text-transform:uppercase;">${BRAND.name}</p>
                <h2 style="color:#111;margin:0 0 20px 0;font-size:20px;">${escapeHtml(payload.title)}</h2>
                <p style="color:#444;margin:0 0 20px 0;">Hola <strong>${escapeHtml(admin.name ?? "")}</strong>,</p>
                <p style="color:#444;margin:0 0 20px 0;">${escapeHtml(payload.message)}</p>
                ${imagenesEnElCuerpo}
                ${notaHtml}
                ${boton ? `<div style="margin-top:20px;">${boton}</div>` : ""}
              </div>
              <p style="color:#9ca3af;font-size:11px;text-align:center;margin-top:16px;">
                Mensaje automático de ${BRAND.name} · No respondas este correo.
              </p>
            </div>
          `,
          ...(piezas.length ? { attachments: piezas } : {}),
        });
      } catch (err) {
        console.error("[notifyAdmins] no se pudo mandar el mail a", admin.email, err);
      }
    }
  } catch (err) {
    console.error("[notifyAdmins] error:", err);
  }
}

async function ensureAuditTable() {
  await prisma.$executeRaw`
    CREATE TABLE IF NOT EXISTS operator_audit_logs (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      userId VARCHAR(191) NOT NULL,
      action VARCHAR(64) NOT NULL,
      entityType VARCHAR(32) NOT NULL,
      entityId VARCHAR(191) NULL,
      description TEXT NOT NULL,
      link VARCHAR(255) NULL,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_oaudit_userId (userId),
      CONSTRAINT fk_oaudit_user FOREIGN KEY (userId) REFERENCES users(id) ON DELETE RESTRICT
    )
  `;
}

let _paymentAuditTableReady = false;
export async function ensurePaymentAuditTable() {
  if (_paymentAuditTableReady) return;
  await prisma.$executeRaw`
    CREATE TABLE IF NOT EXISTS payment_audit_logs (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      saleId VARCHAR(191) NOT NULL,
      paymentId VARCHAR(191) NULL,
      userId VARCHAR(191) NOT NULL,
      action ENUM('CREATED','EDITED','DELETED') NOT NULL,
      oldValues TEXT NULL,
      newValues TEXT NULL,
      description TEXT NOT NULL,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_pal_saleId (saleId),
      INDEX idx_pal_paymentId (paymentId),
      INDEX idx_pal_userId (userId),
      CONSTRAINT fk_pal_sale FOREIGN KEY (saleId) REFERENCES sales(id) ON DELETE CASCADE,
      CONSTRAINT fk_pal_payment FOREIGN KEY (paymentId) REFERENCES payments(id) ON DELETE SET NULL,
      CONSTRAINT fk_pal_user FOREIGN KEY (userId) REFERENCES users(id)
    )
  `;
  _paymentAuditTableReady = true;
}

export async function logOperatorAction(params: {
  userId: string;
  action: string;
  entityType: string;
  entityId?: string;
  description: string;
  link?: string;
}) {
  try {
    await ensureAuditTable();
    const id = crypto.randomUUID();
    await prisma.$executeRaw`
      INSERT INTO operator_audit_logs (id, userId, action, entityType, entityId, description, link)
      VALUES (${id}, ${params.userId}, ${params.action}, ${params.entityType}, ${params.entityId ?? null}, ${params.description}, ${params.link ?? null})
    `;
  } catch (err) {
    console.error("[logOperatorAction] error:", err);
  }
}

export async function sendNotification(payload: NotifyPayload) {
  const { userId, userEmail, userName, type, title, message, link, baseUrl } = payload;
  const origin = baseUrl || process.env.NEXTAUTH_URL || "";

  // 1. Save in-app notification
  await createNotifications([{ userId, type, title, message, link: link ?? null }]);

  // 2. Send email (fire-and-forget, don't break if it fails)
  if (!process.env.SMTP_USER) return;

  const calendarLink = link?.startsWith("/notifications") ? "/calendar/calls" : link;
  const calendarBtn = calendarLink
    ? `<a href="${origin}${escapeHtml(calendarLink)}" style="display:inline-block;padding:10px 20px;background:#18181b;color:#fff;border-radius:6px;text-decoration:none;font-size:13px;font-weight:600;">Ver en calendario</a>`
    : "";

  try {
    await transporter.sendMail({
      from: FROM(),
      to: userEmail,
      subject: title,
      html: `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:540px;margin:0 auto;padding:24px;background:#f9fafb;">
          <div style="background:#fff;border-radius:10px;padding:28px;border:1px solid #e5e7eb;">
            <p style="margin:0 0 4px 0;font-size:12px;font-weight:600;letter-spacing:.08em;color:#6b7280;text-transform:uppercase;">${BRAND.name}</p>
            <h2 style="color:#111;margin:0 0 20px 0;font-size:20px;">${escapeHtml(title)}</h2>
            <p style="color:#444;margin:0 0 20px 0;">Hola <strong>${escapeHtml(userName)}</strong>,</p>
            <div>${message}</div>
            ${calendarBtn ? `<div style="margin-top:20px;">${calendarBtn}</div>` : ""}
          </div>
          <p style="color:#9ca3af;font-size:11px;text-align:center;margin-top:16px;">
            Mensaje automático de ${BRAND.name} · No respondas este correo.
          </p>
        </div>
      `,
    });
  } catch (err) {
    console.error("[sendNotification] email error:", err);
  }
}
