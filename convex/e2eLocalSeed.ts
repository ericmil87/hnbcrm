/**
 * SO PARA O RAMO `agenda-m/e2e-local` (ferramenta de teste E2E contra backend Convex LOCAL; NUNCA entra na
 * `main` nem e publicado em DEV/PROD). Sementes `internal*` que criam org + membros + modulo `scheduling` +
 * recursos + servico e agendamentos no passado (para o job horario "sem desfecho"). Ver scripts/e2e-local/README.md.
 *
 * Escreve `schedAppointments` direto de proposito (o teste precisa de datas no passado, que a porta recusa);
 * por isso `schedulingPort.test.ts` falha neste ramo se o guard for rodado.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";

const personV = v.object({ userId: v.id("users"), memberId: v.id("teamMembers") });

export const seedOrg = internalMutation({
  args: { name: v.string(), timezone: v.optional(v.string()) },
  returns: v.object({
    organizationId: v.id("organizations"),
    admin: personV,
    edit: personV,
    viewAll: personV,
    viewOwn: personV,
    none: personV,
    roomA: v.id("schedResources"),
    roomB: v.id("schedResources"),
    pro: v.id("schedResources"),
    serviceId: v.id("schedServices"),
    contactId: v.id("contacts"),
    leadId: v.id("leads"),
    conversationId: v.id("conversations"),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: args.name,
      slug: `${args.name.toLowerCase().replace(/\W+/g, "-")}-${Math.random().toString(36).slice(2, 8)}`,
      settings: { timezone: args.timezone ?? "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent", agenda?: "none" | "view_own" | "view_all" | "edit" | "manage") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase().replace(/\W+/g, ".")}@e2e.invalid`, name });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: "human",
        status: "active",
        ...(agenda ? { permissions: { ...DEFAULT_PERMISSIONS[role === "admin" ? "agent" : role], agenda } } : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin E2E", "admin");
    const edit = await mk("Editor E2E", "agent", "edit");
    const viewAll = await mk("Leitor Geral E2E", "agent", "view_all");
    const viewOwn = await mk("Leitor Proprio E2E", "agent", "view_own");
    const none = await mk("Sem Agenda E2E", "agent", "none");

    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente E2E", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead E2E", contactId, boardId, stageId, value: 0, currency: "BRL",
      priority: "low", temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
      createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    });

    // Todos os dias, 06:00-22:00 (minutos do dia local), capacidade 1.
    const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 360, endMin: 1320 }));
    const mkRes = async (name: string, kind: "room" | "person", sortOrder: number) =>
      await ctx.db.insert("schedResources", { organizationId, kind, name, capacity: 1, weekly, sortOrder, active: true, createdAt: now, updatedAt: now });
    const roomA = await mkRes("Sala A", "room", 0);
    const roomB = await mkRes("Sala B", "room", 1);
    const pro = await mkRes("Profissional E2E", "person", 2);
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId,
      name: "Consulta E2E",
      durationMin: 30,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room" }],
      priceCents: 15000,
      sortOrder: 0,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, admin, edit, viewAll, viewOwn, none, roomA, roomB, pro, serviceId, contactId, leadId, conversationId };
  },
});

/** `count` agendamentos no passado, todos no `status` dado, a partir de `startTime` (UTC ms), 1 minuto de intervalo entre eles. */
export const seedPastAppointments = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    serviceId: v.id("schedServices"),
    resourceId: v.id("schedResources"),
    contactId: v.optional(v.id("contacts")),
    status: v.union(v.literal("pending_approval"), v.literal("scheduled"), v.literal("confirmed"), v.literal("checked_in")),
    count: v.number(),
    startTime: v.number(),
    localDate: v.string(),
    durationMin: v.optional(v.number()),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    if (!Number.isInteger(args.count) || args.count < 0 || args.count > 150) throw new Error("count 0..150 (limite de escrita da seed)");
    const now = Date.now();
    const dur = (args.durationMin ?? 30) * 60_000;
    const res = await ctx.db.get(args.resourceId);
    for (let i = 0; i < args.count; i++) {
      const startTime = args.startTime + i * 60_000;
      await ctx.db.insert("schedAppointments", {
        organizationId: args.organizationId,
        serviceId: args.serviceId,
        serviceName: "Consulta E2E",
        kind: "normal",
        startTime,
        endTime: startTime + dur,
        blockStart: startTime,
        blockEnd: startTime + dur,
        localDate: args.localDate,
        status: args.status,
        origin: "staff",
        ...(args.contactId ? { contactId: args.contactId, contactName: "Cliente E2E" } : {}),
        resources: [{ resourceId: args.resourceId, role: "Sala", name: res?.name ?? "Sala", allocated: false }],
        statusChangedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
    return args.count;
  },
});

/** Resumo para conferir o job: por status, quantos tem `outcomePendingSince` / `needsAttention`; avisos e carimbo diario. */
export const inspectOrg = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    byStatus: v.array(v.object({ status: v.string(), total: v.number(), marked: v.number(), attention: v.number(), capped: v.boolean() })),
    noticeStamp: v.union(v.string(), v.null()),
    notifications: v.array(v.object({ type: v.string(), count: v.number() })),
  }),
  handler: async (ctx, args) => {
    const statuses = ["pending_approval", "scheduled", "confirmed", "checked_in", "cancelled"] as const;
    const byStatus = [];
    for (const status of statuses) {
      const rows = await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", args.organizationId).eq("status", status))
        .take(1001);
      byStatus.push({
        status,
        total: Math.min(rows.length, 1000),
        marked: rows.filter((r) => r.outcomePendingSince !== undefined).length,
        attention: rows.filter((r) => r.needsAttention !== undefined).length,
        capped: rows.length > 1000,
      });
    }
    const stamp = await ctx.db
      .query("schedJobState")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const counts = new Map<string, number>();
    const notifs = await ctx.db
      .query("notifications")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(500);
    for (const n of notifs) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
    return {
      byStatus,
      noticeStamp: stamp?.lastOutcomeNoticeDate ?? null,
      notifications: [...counts].map(([type, count]) => ({ type, count })),
    };
  },
});

/** Zera os agendamentos da org (para repetir cenarios sem recriar a org). Ate 500 por chamada. */
export const clearAppointments = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("schedAppointments").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).take(500);
    for (const r of rows) {
      const allocs = await ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", r._id)).take(10);
      for (const a of allocs) await ctx.db.delete(a._id);
      await ctx.db.delete(r._id);
    }
    return rows.length;
  },
});

/** Estado das funcoes agendadas (fila do scheduler): `failed` > 0 = alguma funcao lancou. Ate 2000 mais recentes. */
export const schedulerStats = internalQuery({
  args: {},
  returns: v.array(v.object({ name: v.string(), state: v.string(), count: v.number() })),
  handler: async (ctx) => {
    const rows = await ctx.db.system.query("_scheduled_functions").order("desc").take(2000);
    const counts = new Map<string, number>();
    for (const r of rows) {
      // continuacoes do job (args[0].run presente) contadas a parte
      const first = (r.args as Array<{ run?: unknown } | undefined>)[0];
      const key = `${r.name}${first?.run !== undefined ? "#continuation" : ""}|${r.state.kind}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([key, count]) => {
      const [name, state] = key.split("|");
      return { name, state, count };
    });
  },
});

// ---- Controles NEGATIVOS do runner (scenarios/Z-controle-negativo.mjs): o runtime real tem de recusar. ----

/** Duas paginacoes na mesma funcao: o runtime recusa ("multiple paginated queries"); o convex-test nao. */
export const negDoublePaginate = internalQuery({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.db.query("organizations").paginate({ numItems: 1, cursor: null });
    await ctx.db.query("users").paginate({ numItems: 1, cursor: null });
    return null;
  },
});

/** Devolve campo a mais do que o `returns` declara: o runtime recusa (ReturnsValidationError); o convex-test nao. */
export const negExtraReturnField = internalQuery({
  args: {},
  returns: v.object({ ok: v.boolean() }),
  handler: async () => ({ ok: true, extra: "campo nao declarado" }) as unknown as { ok: boolean },
});
