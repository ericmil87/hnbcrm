/**
 * SO PARA O RAMO `agenda-m/e2e-local` (ferramenta de teste E2E contra backend Convex LOCAL; NUNCA entra na
 * `main` nem e publicado em DEV/PROD). Sementes `internal*` que criam org + membros + modulo `scheduling` +
 * recursos + servico e agendamentos no passado (para o job horario "sem desfecho"). Ver scripts/e2e-local/README.md.
 *
 * Escreve `schedAppointments` direto de proposito (o teste precisa de datas no passado, que a porta recusa);
 * por isso `schedulingPort.test.ts` falha neste ramo se o guard for rodado.
 */
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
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
  // `since` (ms): so as linhas criadas desde la. Sem ele a janela das 2000 mais novas desliza e contagens por diferenca ficam negativas.
  args: { since: v.optional(v.number()) },
  returns: v.array(v.object({ name: v.string(), state: v.string(), count: v.number() })),
  handler: async (ctx, args) => {
    const rows = (await ctx.db.system.query("_scheduled_functions").order("desc").take(2000)).filter((r) => args.since === undefined || r._creationTime >= args.since);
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

// ---- Rodada 2 (cenarios H-L): equipe de profissionais, carteira, IA, leitura crua de notificacoes/auditoria. ----

/**
 * Estende uma org do `seedOrg` com o necessario para os cenarios H-L: membro de IA, profissionais ligados a recurso-pessoa
 * (Ana, Beto, Pat), um editor restrito pela carteira (E) e o dono do outro numero (X), 2 canais WhatsApp, 2 clientes (cE da
 * carteira da E, cX da carteira do X), recurso sem login, Sala Dupla (capacidade 2) e 2 servicos. `memberScope` liga a carteira.
 */
export const seedAgenda = internalMutation({
  args: { organizationId: v.id("organizations"), memberScope: v.boolean() },
  returns: v.object({
    aiMemberId: v.id("teamMembers"),
    ana: personV,
    beto: personV,
    pat: personV,
    editorE: personV,
    ownerX: personV,
    rAna: v.id("schedResources"),
    rBeto: v.id("schedResources"),
    rPat: v.id("schedResources"),
    rFree: v.id("schedResources"),
    rDupla: v.id("schedResources"),
    svcPro: v.id("schedServices"),
    svcDupla: v.id("schedServices"),
    clientE: v.object({ contactId: v.id("contacts"), leadId: v.id("leads"), conversationId: v.id("conversations") }),
    clientX: v.object({ contactId: v.id("contacts"), leadId: v.id("leads"), conversationId: v.id("conversations") }),
    stageId: v.id("stages"),
    boardId: v.id("boards"),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const organizationId = args.organizationId;
    const org = await ctx.db.get(organizationId);
    if (!org) throw new Error("org inexistente");
    if (args.memberScope) await ctx.db.patch(organizationId, { settings: { ...org.settings, modules: { ...org.settings.modules, memberScope: true } } });
    const mk = async (name: string, agenda: "view_own" | "edit") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase().replace(/\W+/g, ".")}@e2e.invalid`, name });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "agent", type: "human", status: "active",
        permissions: { ...DEFAULT_PERMISSIONS.agent, agenda }, createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const ana = await mk("Dra. Ana", "edit");
    const beto = await mk("Dr. Beto", "edit");
    const pat = await mk("Dra. Pat", "view_own");
    const editorE = await mk("Editora E", "edit");
    const ownerX = await mk("Dono do X", "edit");
    const aiMemberId = await ctx.db.insert("teamMembers", { organizationId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    const board = await ctx.db.query("boards").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();
    if (!board) throw new Error("rode seedOrg antes");
    const stage = await ctx.db.query("stages").withIndex("by_board", (q) => q.eq("boardId", board._id)).first();
    if (!stage) throw new Error("rode seedOrg antes");
    const channel = (displayName: string, owner: Id<"teamMembers">) =>
      ctx.db.insert("channelConfigs", { organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active", ownerMemberIds: [owner], createdAt: now, updatedAt: now });
    const chE = await channel("Numero da E", editorE.memberId);
    const chX = await channel("Numero do X", ownerX.memberId);
    const client = async (firstName: string, channelConfigId: Id<"channelConfigs">) => {
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName, tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `Lead ${firstName}`, contactId, channelConfigId, boardId: board._id, stageId: stage._id, value: 0, currency: "BRL",
        priority: "low", temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", { organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", messageCount: 0, createdAt: now, updatedAt: now });
      return { contactId, leadId, conversationId };
    };
    const clientE = await client("SegredoDaE", chE);
    const clientX = await client("SegredoDoX", chX);
    const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 360, endMin: 1320 }));
    const res = (name: string, kind: "person" | "room", capacity: number, sortOrder: number, teamMemberId?: Id<"teamMembers">) =>
      ctx.db.insert("schedResources", { organizationId, kind, name, capacity, weekly, sortOrder, active: true, ...(teamMemberId ? { teamMemberId } : {}), createdAt: now, updatedAt: now });
    const rAna = await res("Dra. Ana", "person", 1, 10, ana.memberId);
    const rBeto = await res("Dr. Beto", "person", 1, 11, beto.memberId);
    const rPat = await res("Dra. Pat", "person", 1, 12, pat.memberId);
    const rFree = await res("Profissional sem login", "person", 1, 13);
    const rDupla = await res("Sala Dupla", "room", 2, 14);
    const svc = (name: string, requirements: Array<{ role: string; kind: "person" | "room"; resourceIds: Id<"schedResources">[] }>) =>
      ctx.db.insert("schedServices", { organizationId, name, durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, requirements, priceCents: 9000, sortOrder: 5, active: true, createdAt: now, updatedAt: now });
    const svcPro = await svc("Corte", [{ role: "Profissional", kind: "person", resourceIds: [rAna, rBeto, rPat, rFree] }]);
    const svcDupla = await svc("Massagem casal", [{ role: "Sala", kind: "room", resourceIds: [rDupla] }]);
    return { aiMemberId, ana, beto, pat, editorE, ownerX, rAna, rBeto, rPat, rFree, rDupla, svcPro, svcDupla, clientE, clientX, stageId: stage._id, boardId: board._id };
  },
});

/** Notificacoes cruas da org (ate 500, mais novas primeiro): type, memberId, title, body, data, conversationId. */
export const rawNotifications = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.array(v.any()),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).order("desc").take(500);
    return rows.map((n) => ({ _id: n._id, type: n.type, memberId: n.memberId, title: n.title, body: n.body, data: n.data, conversationId: n.conversationId, readAt: n.readAt, createdAt: n.createdAt }));
  },
});

/** Apaga as notificacoes da org (ate 500), para isolar o que cada passo gera. */
export const clearNotifications = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).take(500);
    for (const n of rows) await ctx.db.delete(n._id);
    return rows.length;
  },
});

/** Documento cru de `schedAppointments` (para checar campos que a UI nao expoe: needsAttention, aiAutoBooked, cancelReason...). */
export const rawAppointment = internalQuery({
  args: { id: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("schedAppointments", args.id);
    return id ? await ctx.db.get(id) : null;
  },
});

/** Alocacoes de um agendamento (cru). */
export const rawAllocations = internalQuery({
  args: { appointmentId: v.id("schedAppointments") },
  returns: v.array(v.any()),
  handler: async (ctx, args) => await ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", args.appointmentId)).take(50),
});

/** Auditoria de um agendamento (cru, mais novas primeiro). */
export const rawAudits = internalQuery({
  args: { entityId: v.string() },
  returns: v.array(v.any()),
  handler: async (ctx, args) =>
    await ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", args.entityId)).order("desc").take(50),
});

/** Todos os agendamentos da org (crus, ate 300). */
export const rawAppointments = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.array(v.any()),
  handler: async (ctx, args) => await ctx.db.query("schedAppointments").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).take(300),
});

/** Conflito aberto cru para um agendamento (o seed insere direto: nao ha porta publica que crie conflito sem fechar sala). */
export const seedConflict = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), resourceId: v.id("schedResources"), localDate: v.string() },
  returns: v.id("schedConflicts"),
  handler: async (ctx, args) =>
    await ctx.db.insert("schedConflicts", { organizationId: args.organizationId, appointmentId: args.appointmentId, kind: "resource_closed", status: "open", resourceId: args.resourceId, localDate: args.localDate, createdAt: Date.now() }),
});

/** Grava `schedSettings` direto (aceite da IA ja dado) para cenarios que nao testam o aceite. */
export const seedAiSettings = internalMutation({
  args: { organizationId: v.id("organizations"), ackBy: v.id("teamMembers"), maxAiBookingsPerOrgPerDay: v.optional(v.number()), holdHours: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const doc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).first();
    const ai = { book: "auto" as const, autoAck: { by: args.ackBy, at: now }, firstVisitNeedsApproval: false, ...(args.maxAiBookingsPerOrgPerDay !== undefined ? { maxAiBookingsPerOrgPerDay: args.maxAiBookingsPerOrgPerDay } : {}) };
    if (doc) await ctx.db.patch(doc._id, { ai: { ...doc.ai, ...ai }, updatedAt: now });
    else await ctx.db.insert("schedSettings", { organizationId: args.organizationId, ai, updatedAt: now });
    return null;
  },
});

/** Liga a IA da org (aiConfig.enabled + aceite LGPD) para as tools do Atendente (`schedulingAi:*`) passarem pelo gate. Sem modelo. */
export const seedAiOn = internalMutation({
  args: { organizationId: v.id("organizations"), adminMemberId: v.id("teamMembers"), aiMemberId: v.id("teamMembers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("org inexistente");
    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: { ...org.settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: args.adminMemberId } } },
    });
    await ctx.db.patch(args.aiMemberId, { agentProfile: { kind: "attendant", mode: "autopilot", disclosureMode: "on_demand" } });
    return null;
  },
});

/** `count` clientes novos (contato + lead + conversa, sem canal): para a IA marcar varios contatos diferentes. */
export const seedClients = internalMutation({
  args: { organizationId: v.id("organizations"), count: v.number(), prefix: v.string() },
  returns: v.array(v.object({ contactId: v.id("contacts"), leadId: v.id("leads"), conversationId: v.id("conversations") })),
  handler: async (ctx, args) => {
    const now = Date.now();
    const board = await ctx.db.query("boards").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).first();
    if (!board) throw new Error("rode seedOrg antes");
    const stage = await ctx.db.query("stages").withIndex("by_board", (q) => q.eq("boardId", board._id)).first();
    if (!stage) throw new Error("rode seedOrg antes");
    const out = [];
    for (let i = 0; i < Math.min(args.count, 20); i++) {
      const contactId = await ctx.db.insert("contacts", { organizationId: args.organizationId, firstName: `${args.prefix}${i}`, tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId: args.organizationId, title: `Lead ${args.prefix}${i}`, contactId, boardId: board._id, stageId: stage._id, value: 0, currency: "BRL",
        priority: "low", temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", { organizationId: args.organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now });
      out.push({ contactId, leadId, conversationId });
    }
    return out;
  },
});

/** Simula "a resposta com as ofertas SAIU e o cliente respondeu": `shownAt` = agora-5s nas ofertas ainda nao mostradas, `lastInboundAt` = agora-1s. */
export const seedOffersShownAndAnswered = internalMutation({
  args: { conversationId: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const st = await ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", args.conversationId)).first();
    if (st) await ctx.db.patch(st._id, { offers: st.offers.map((o) => (o.shownAt === undefined ? { ...o, shownAt: now - 5000 } : o)) });
    await ctx.db.patch(args.conversationId, { lastInboundAt: now - 1000 });
    return null;
  },
});
