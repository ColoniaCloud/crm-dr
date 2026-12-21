import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { logOperatorAction, notifyAdmins, escapeHtml } from "@/lib/notifications";
import { createLogger } from "@/lib/logger";
import { templateFilterWhere } from "@/lib/whatsapp/template-tags";
import { contactSearchConditions } from "@/lib/contact-search";
import { createdAtOrder, parsePageParams } from "@/lib/list-params";
const log = createLogger("api/leads");

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  try {

    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search");
    const city = searchParams.get("city");
    const state = searchParams.get("state");
    const { page, limit, skip } = parsePageParams(searchParams);

    const where: Prisma.ContactWhereInput = { type: "LEAD" as const };

    // Cada palabra tiene que aparecer en algún campo (ver lib/contact-search.ts).
    const searchConditions = contactSearchConditions(search);
    if (searchConditions.length > 0) where.AND = searchConditions;
    if (city) where.city = { contains: city };
    if (state) where.state = state;
    const neighborhoodFilter = searchParams.get("neighborhood");
    if (neighborhoodFilter) where.neighborhood = { contains: neighborhoodFilter };

    // Nuevos filtros
    const contacted = searchParams.get("contacted");
    if (contacted !== null) where.contacted = contacted === "true";

    const sector = searchParams.get("sector");
    if (sector) where.sector = sector;

    const tagId = searchParams.get("tagId");
    if (tagId) {
      where.tags = {
        some: {
          tag: { id: tagId }
        }
      };
    }

    // Por plantilla de WhatsApp recibida (o no recibida). Ver lib/whatsapp/template-tags.ts.
    const waTemplate = searchParams.get("waTemplate");
    if (waTemplate) {
      const mode = searchParams.get("waTemplateMode") === "not_sent" ? "not_sent" : "sent";
      Object.assign(where, await templateFilterWhere(waTemplate, mode));
    }

    const hasAddress = searchParams.get("hasAddress");
    if (hasAddress === "1") where.address = { not: null };

    const myLeads = searchParams.get("myLeads");
    if (myLeads === "1" && session?.user?.id) {
      where.assignedToId = session.user.id;
    }

    // Ordenamiento por fecha
    // Con el id de desempate: sin él, las fichas de una misma importación se repiten o faltan entre páginas.
    const orderBy = createdAtOrder(searchParams.get("sortDate"));

    const minimal = searchParams.get("minimal") === "true";
    if (minimal) {
      const leads = await prisma.contact.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          company: true,
          cuit: true,
          type: true,
          // El formulario de venta muestra el descuento de la etiqueta mientras
          // se arma el carrito, y toma los contactos de este listado.
          discountTag: { select: { id: true, code: true, name: true, type: true, value: true, active: true } },
        },
        orderBy,
        skip,
        take: limit,
      });
      return NextResponse.json({ leads });
    }

    const [leads, total, distinctStates] = await Promise.all([
      prisma.contact.findMany({
        where,
        include: {
          assignedTo: {
            select: { id: true, name: true, email: true },
          },
          tags: {
            include: { tag: true },
          },
        },
        orderBy,
        skip,
        take: limit,
      }),
      prisma.contact.count({ where }),
      prisma.contact.findMany({
        where: { type: "LEAD" as const, state: { not: null } },
        select: { state: true },
        distinct: ["state"],
        orderBy: { state: "asc" },
      }),
    ]);

    // Fetch cities for the selected state, and neighborhoods for selected state+city
    const distinctCities = state
      ? await prisma.contact.findMany({
          where: { type: "LEAD" as const, state, city: { not: null } },
          select: { city: true },
          distinct: ["city"],
          orderBy: { city: "asc" },
        })
      : [];

    const distinctNeighborhoods = state && city
      ? await prisma.contact.findMany({
          where: { type: "LEAD" as const, state, city: { contains: city }, neighborhood: { not: null } },
          select: { neighborhood: true },
          distinct: ["neighborhood"],
          orderBy: { neighborhood: "asc" },
        })
      : [];

    return NextResponse.json({
      leads,
      total,
      page,
      totalPages: limit ? Math.ceil(total / limit) : 1,
      states: distinctStates.map((s) => s.state).filter(Boolean),
      cities: distinctCities.map((c) => c.city).filter(Boolean),
      neighborhoods: distinctNeighborhoods.map((n) => n.neighborhood).filter(Boolean),
    });
  } catch (error) {
    log.error({ err: error }, "Error fetching leads");
    return NextResponse.json(
      { error: "Error fetching leads" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }
    const body = await request.json();
    // Estos campos los define el sistema; que vengan en el body no los pisa.
    delete body.id;
    delete body.leadNumber;
    delete body.createdAt;
    delete body.updatedAt;

    const lead = await prisma.contact.create({
      data: {
        ...body,
        type: "LEAD" as const,
      },
      include: {
        assignedTo: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    if (session?.user?.id) {
      const contactName = lead.company || `${lead.firstName} ${lead.lastName}`.trim();
      const operatorName = session.user.name || "Operador";

      await logOperatorAction({
        userId: session.user.id,
        action: "LEAD_CREATED",
        entityType: "LEAD",
        entityId: lead.id,
        description: `Agregó el lead "${contactName}"`,
        link: "/leads",
      });

      if (session.user.role === "OPERATOR") {
        await notifyAdmins({
          type: "LEAD_CREATED",
          title: "Nuevo lead agregado",
          message: `<strong>${escapeHtml(operatorName)}</strong> agregó el lead <strong>${escapeHtml(contactName)}</strong>.`,
          link: "/leads",
        });
      }
    }

    return NextResponse.json(lead, { status: 201 });
  } catch (error) {
    log.error({ err: error }, "Error creating lead");
    return NextResponse.json(
      { error: "Error creating lead" },
      { status: 500 }
    );
  }
}
