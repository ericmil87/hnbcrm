/**
 * SO PARA O RAMO `agenda-m/e2e-local` (ferramenta de teste E2E local; nunca na `main`). Segunda leva: avisos ao cliente,
 * lembrete e IA remarca/cancela. Mundo com canal simulado, carteira por responsavel e (opcional) atendente IA.
 * Ver scripts/e2e-local/README.md. Escreve `schedAppointments` direto de proposito (so o seed `seedAppointment`).
 */
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";

const personV = v.object({ userId: v.id("users"), memberId: v.id("teamMembers") });
const customerV = v.object({ contactId: v.id("contacts"), leadId: v.id("leads"), conversationId: v.id("conversations") });

/**
 * Org com: canal WhatsApp simulado (`provider` bridge = conector por QR code, ou meta = API oficial; org em `demoMode`, entao o
 * dispatcher entrega LOCALMENTE e nada sai para a rede), carteira por responsavel (`memberScope`), 2 clientes (Ana na carteira
 * do membro `carteira`; Bia na de `edit`), recursos, servicos "Corte" (R$ 99, sala) e "Consulta" (pessoa), e opcionalmente o
 * atendente IA em autopilot (LGPD aceita; com `ai` os leads ficam com a IA, senao `changeHold` barra as tools: "lead de humano"). Nenhuma chave de provedor de IA existe no backend local.
 */
export const seedWorld = internalMutation({
  args: {
    name: v.string(),
    provider: v.optional(v.union(v.literal("bridge"), v.literal("meta"))),
    ai: v.optional(v.boolean()),
    /** Patch de `schedSettings.ai` (ex.: `{"reschedule":"auto"}`) como JSON, para nao replicar o validator. */
    aiSettingsJson: v.optional(v.string()),
  },
  returns: v.object({
    organizationId: v.id("organizations"),
    admin: personV,
    edit: personV,
    carteira: personV,
    viewOwn: personV,
    aiId: v.union(v.id("teamMembers"), v.null()),
    configId: v.id("channelConfigs"),
    ana: customerV,
    bia: customerV,
    roomA: v.id("schedResources"),
    roomB: v.id("schedResources"),
    pro: v.id("schedResources"),
    serviceId: v.id("schedServices"),
    consultaId: v.id("schedServices"),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: args.name,
      slug: `${args.name.toLowerCase().replace(/\W+/g, "-")}-${Math.random().toString(36).slice(2, 8)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        demoMode: true,
        modules: { scheduling: true, memberScope: true },
        ...(args.ai ? { aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 } } : {}),
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent", agenda: "view_own" | "edit" | "manage" | undefined) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase().replace(/\W+/g, ".")}@e2e.invalid`, name });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        ...(agenda ? { permissions: { ...DEFAULT_PERMISSIONS[role === "admin" ? "agent" : role], agenda } } : {}),
        createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin E2E", "admin", undefined);
    const edit = await mk("Gerente E2E", "manager", "edit"); // manager = ve a org inteira mesmo com carteira
    const carteira = await mk("Restrito E2E", "agent", "edit"); // agent + memberScope = restrito
    const viewOwn = await mk("Leitor Proprio E2E", "agent", "view_own");
    let aiId: Id<"teamMembers"> | null = null;
    if (args.ai) {
      aiId = await ctx.db.insert("teamMembers", {
        organizationId, name: "Guia (IA)", role: "ai", type: "ai", status: "active",
        agentProfile: { kind: "attendant", mode: "autopilot", disclosureMode: "on_demand" }, createdAt: now, updatedAt: now,
      });
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, {
        settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: admin.memberId } } },
      });
    }
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: args.provider ?? "bridge", displayName: "WhatsApp Loja",
      ...(args.provider === "meta" ? { phoneNumberId: "555000111" } : { bridgeSessionState: "connected" as const }),
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const mkCustomer = async (name: string, phone: string, assignedTo: Id<"teamMembers">) => {
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: name, phone, tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: `${name} WhatsApp`, contactId, boardId, stageId, assignedTo: aiId ?? assignedTo, value: 0, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", lastInboundAt: now - 3_600_000,
        messageCount: 0, createdAt: now, updatedAt: now,
      });
      return { contactId, leadId, conversationId };
    };
    const ana = await mkCustomer("Ana", "5511988887777", carteira.memberId);
    const bia = await mkCustomer("Bia", "5511977776666", edit.memberId);

    const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 360, endMin: 1320 }));
    const mkRes = async (name: string, kind: "room" | "person", sortOrder: number) =>
      await ctx.db.insert("schedResources", { organizationId, kind, name, capacity: 1, weekly, sortOrder, active: true, createdAt: now, updatedAt: now });
    const roomA = await mkRes("Sala Secreta A", "room", 0);
    const roomB = await mkRes("Sala Secreta B", "room", 1);
    const pro = await mkRes("Dra. Helena", "person", 2);
    const mkSvc = (name: string, requirements: Doc<"schedServices">["requirements"], sortOrder: number) =>
      ctx.db.insert("schedServices", {
        organizationId, name, durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, priceCents: 9900, requirements, sortOrder, active: true, createdAt: now, updatedAt: now,
      });
    const serviceId = await mkSvc("Corte", [{ role: "Sala", kind: "room" }], 0);
    const consultaId = await mkSvc("Consulta", [{ role: "Profissional", kind: "person" }], 1);
    const aiPatch = args.aiSettingsJson ? (JSON.parse(args.aiSettingsJson) as Record<string, unknown>) : {};
    await ctx.db.insert("schedSettings", { organizationId, ai: { claimJudge: false, ...aiPatch }, updatedAt: now });
    return { organizationId, admin, edit, carteira, viewOwn, aiId, configId, ana, bia, roomA, roomB, pro, serviceId, consultaId };
  },
});

/** Ajustes pontuais de cenario (todos opcionais): provedor do canal, conversa (grupo, ultima mensagem do cliente), relacao do contato. */
export const tweak = internalMutation({
  args: {
    configId: v.optional(v.id("channelConfigs")),
    provider: v.optional(v.union(v.literal("bridge"), v.literal("meta"))),
    conversationId: v.optional(v.id("conversations")),
    kind: v.optional(v.union(v.literal("direct"), v.literal("group"))),
    lastInboundHoursAgo: v.optional(v.number()),
    /** UTC ms absoluto (cenarios com relogio simulado no futuro). */
    lastInboundAt: v.optional(v.number()),
    contactId: v.optional(v.id("contacts")),
    relation: v.optional(v.union(v.literal("personal"), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    if (args.configId && args.provider) {
      await ctx.db.patch(
        args.configId,
        args.provider === "meta" ? { provider: "meta", phoneNumberId: "555000111", bridgeSessionState: undefined } : { provider: "bridge", bridgeSessionState: "connected" },
      );
    }
    if (args.conversationId) {
      await ctx.db.patch(args.conversationId, {
        ...(args.kind ? { kind: args.kind } : {}),
        ...(args.lastInboundHoursAgo !== undefined ? { lastInboundAt: now - args.lastInboundHoursAgo * 3_600_000 } : {}),
        ...(args.lastInboundAt !== undefined ? { lastInboundAt: args.lastInboundAt } : {}),
      });
    }
    if (args.contactId && args.relation !== undefined) await ctx.db.patch(args.contactId, { relation: args.relation ?? undefined });
    return null;
  },
});

/** Um agendamento direto (sem a porta): para o lembrete, que precisa de `createdAt`/`startTime` controlados. Sem alocacao. */
export const seedAppointment = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    serviceId: v.id("schedServices"),
    resourceId: v.id("schedResources"),
    contactId: v.id("contacts"),
    leadId: v.id("leads"),
    conversationId: v.id("conversations"),
    status: v.union(v.literal("scheduled"), v.literal("confirmed"), v.literal("pending_approval")),
    startTime: v.number(),
    createdAt: v.optional(v.number()),
  },
  returns: v.id("schedAppointments"),
  handler: async (ctx, args) => {
    const now = Date.now();
    const end = args.startTime + 3_600_000;
    return await ctx.db.insert("schedAppointments", {
      organizationId: args.organizationId, serviceId: args.serviceId, serviceName: "Corte", kind: "normal",
      startTime: args.startTime, endTime: end, blockStart: args.startTime, blockEnd: end,
      localDate: new Date(args.startTime - 3 * 3_600_000).toISOString().slice(0, 10),
      status: args.status, origin: "staff", contactId: args.contactId, leadId: args.leadId, conversationId: args.conversationId,
      contactName: "Cliente E2E", resources: [{ resourceId: args.resourceId, role: "Sala", name: "Sala Secreta A", allocated: false }],
      statusChangedAt: now, createdAt: args.createdAt ?? now, updatedAt: now,
    });
  },
});

/** Avisos, lembretes e mensagens de agenda da org (so o que o teste confere; nunca telefone). */
export const inspectComms = internalQuery({
  args: { organizationId: v.id("organizations"), conversationIds: v.array(v.id("conversations")) },
  returns: v.object({
    notices: v.array(v.object({ status: v.string(), event: v.string(), reason: v.optional(v.string()), appointmentId: v.id("schedAppointments") })),
    reminders: v.array(v.object({ kind: v.string(), status: v.string(), reason: v.optional(v.string()), appointmentId: v.id("schedAppointments"), createdAt: v.number() })),
    messages: v.array(v.object({ event: v.string(), content: v.string(), createdAt: v.number(), appointmentId: v.optional(v.string()), conversationId: v.id("conversations"), senderType: v.string() })),
    outboundOther: v.number(),
  }),
  handler: async (ctx, args) => {
    const notices = await ctx.db.query("schedCustomerNotices").withIndex("by_organization_and_created", (q) => q.eq("organizationId", args.organizationId)).take(500);
    const reminders = await ctx.db.query("schedReminders").withIndex("by_organization_and_created", (q) => q.eq("organizationId", args.organizationId)).take(500);
    const messages: Array<{ event: string; content: string; createdAt: number; appointmentId?: string; conversationId: Id<"conversations">; senderType: string }> = [];
    let outboundOther = 0;
    for (const conversationId of args.conversationIds) {
      const rows = await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId)).take(300);
      for (const m of rows) {
        const n = (m.metadata as { schedNotice?: { event?: string; appointmentId?: string } } | undefined)?.schedNotice;
        if (n) messages.push({ event: n.event ?? "?", content: m.content, createdAt: m.createdAt, ...(n.appointmentId ? { appointmentId: n.appointmentId } : {}), conversationId, senderType: m.senderType });
        else if (m.direction === "outbound") outboundOther++;
      }
    }
    return {
      notices: notices.map((n) => ({ status: n.status, event: n.event, ...(n.reason ? { reason: n.reason } : {}), appointmentId: n.appointmentId })),
      reminders: reminders.map((r) => ({ kind: r.kind, status: r.status, ...(r.reason ? { reason: r.reason } : {}), appointmentId: r.appointmentId, createdAt: r.createdAt })),
      messages,
      outboundOther,
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Rodada de ACERTOS (cenarios T..)
// ---------------------------------------------------------------------------------------------------------------------

/** Membro humano extra com agenda e inbox explicitos (ex.: gerente da agenda SEM acesso ao inbox). */
export const seedMember = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    role: v.union(v.literal("admin"), v.literal("manager"), v.literal("agent")),
    agenda: v.union(v.literal("view_own"), v.literal("view_all"), v.literal("edit"), v.literal("manage")),
    inbox: v.union(v.literal("none"), v.literal("view_own"), v.literal("view_all"), v.literal("reply"), v.literal("full")),
  },
  returns: personV,
  handler: async (ctx, args) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: `${args.name.toLowerCase().replace(/\W+/g, ".")}.${Math.random().toString(36).slice(2, 6)}@e2e.invalid`, name: args.name });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId: args.organizationId, userId, name: args.name, role: args.role, type: "human", status: "active",
      permissions: { ...DEFAULT_PERMISSIONS[args.role === "admin" ? "agent" : args.role], agenda: args.agenda, inbox: args.inbox },
      createdAt: now, updatedAt: now,
    });
    return { userId, memberId };
  },
});

/** Sessao + refresh token do Convex Auth para um membro (o front real faz um refresh forcado ao abrir; so o JWT nao basta). */
export const seedAuthSession = internalMutation({
  args: { userId: v.id("users") },
  returns: v.object({ sessionId: v.string(), refreshToken: v.string() }),
  handler: async (ctx, args) => {
    const exp = Date.now() + 7 * 86_400_000;
    const sessionId = await ctx.db.insert("authSessions", { userId: args.userId, expirationTime: exp });
    const refreshTokenId = await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: exp });
    return { sessionId, refreshToken: `${refreshTokenId}|${sessionId}` };
  },
});

/** Simula o canal recusando DEPOIS do insert: `deliveryStatus: "failed"` nas mensagens de agenda (aviso/lembrete) da conversa. */
export const failAgendaMessages = internalMutation({
  args: { organizationId: v.id("organizations"), conversationId: v.id("conversations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", args.conversationId)).take(300);
    let n = 0;
    for (const m of rows) {
      if (m.organizationId !== args.organizationId || m.direction !== "outbound") continue;
      if (!(m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice) continue;
      await ctx.db.patch(m._id, { deliveryStatus: "failed" });
      n++;
    }
    return n;
  },
});

/** O lembrete COM pedido de confirmacao ja enviado (mensagem de saida marcada, 1 h atras): a base da confirmacao de presenca por resposta. */
export const seedPresencePrompt = internalMutation({
  args: { organizationId: v.id("organizations"), conversationId: v.id("conversations"), appointmentId: v.id("schedAppointments") },
  returns: v.id("messages"),
  handler: async (ctx, args) => {
    const conv = await ctx.db.get(args.conversationId);
    const appt = await ctx.db.get(args.appointmentId);
    if (!conv || !appt || conv.organizationId !== args.organizationId || appt.organizationId !== args.organizationId) throw new Error("fora da org");
    return await ctx.db.insert("messages", {
      organizationId: args.organizationId, conversationId: args.conversationId, leadId: conv.leadId,
      direction: "outbound", senderType: "human", content: "Olá! Lembrete do seu horário de Corte. Para confirmar presença, responda SIM.",
      contentType: "text", isInternal: false, deliveryStatus: "sent",
      metadata: { schedNotice: { event: "reminder_hours_before", appointmentId: args.appointmentId, presencePrompt: true, startTime: appt.startTime } },
      createdAt: Date.now() - 3_600_000,
    });
  },
});

/** Liga um recurso-pessoa a um membro (o profissional ve os horarios dele mesmo fora da carteira de clientes). */
export const linkProfessional = internalMutation({
  args: { resourceId: v.id("schedResources"), memberId: v.id("teamMembers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(args.resourceId, { teamMemberId: args.memberId });
    return null;
  },
});

/** Outra sala (grupo de 3 precisa de 3 salas para o servico "Corte"). */
export const seedRoom = internalMutation({
  args: { organizationId: v.id("organizations"), name: v.string() },
  returns: v.id("schedResources"),
  handler: async (ctx, args) => {
    const now = Date.now();
    const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 360, endMin: 1320 }));
    return await ctx.db.insert("schedResources", { organizationId: args.organizationId, kind: "room", name: args.name, capacity: 1, weekly, sortOrder: 9, active: true, createdAt: now, updatedAt: now });
  },
});

/** A conversa como o inbox a ordena e mostra (so os campos da ordenacao e da previa). */
export const convSnapshot = internalQuery({
  args: { conversationId: v.id("conversations") },
  returns: v.object({
    lastMessageAt: v.union(v.number(), v.null()),
    lastMessagePreview: v.union(v.string(), v.null()),
    lastMessageDirection: v.union(v.string(), v.null()),
    messageCount: v.number(),
    outboundAgenda: v.number(),
    lastInboundMessageId: v.union(v.id("messages"), v.null()),
  }),
  handler: async (ctx, args) => {
    const c = await ctx.db.get(args.conversationId);
    if (!c) throw new Error("conversa nao existe");
    const rows = await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", args.conversationId)).order("desc").take(100);
    return {
      lastMessageAt: c.lastMessageAt ?? null,
      lastMessagePreview: c.lastMessagePreview ?? null,
      lastMessageDirection: c.lastMessageDirection ?? null,
      messageCount: c.messageCount,
      outboundAgenda: rows.filter((m) => m.direction === "outbound" && (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice).length,
      lastInboundMessageId: rows.find((m) => m.direction === "inbound")?._id ?? null,
    };
  },
});

/** `count` pedidos `pending_approval` (direto, sem alocacao) em dias distintos, inseridos do MAIS LONGE para o mais perto. */
export const seedManyPending = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    serviceId: v.id("schedServices"),
    resourceId: v.id("schedResources"),
    contactId: v.id("contacts"),
    leadId: v.id("leads"),
    conversationId: v.id("conversations"),
    count: v.number(),
    firstDayStartTime: v.number(),
  },
  returns: v.array(v.object({ id: v.id("schedAppointments"), startTime: v.number() })),
  handler: async (ctx, args) => {
    const now = Date.now();
    const out: Array<{ id: Id<"schedAppointments">; startTime: number }> = [];
    for (let i = args.count - 1; i >= 0; i--) {
      const startTime = args.firstDayStartTime + i * 86_400_000;
      const end = startTime + 3_600_000;
      const id = await ctx.db.insert("schedAppointments", {
        organizationId: args.organizationId, serviceId: args.serviceId, serviceName: "Corte", kind: "normal",
        startTime, endTime: end, blockStart: startTime, blockEnd: end,
        localDate: new Date(startTime - 3 * 3_600_000).toISOString().slice(0, 10),
        status: "pending_approval", origin: "ai", contactId: args.contactId, leadId: args.leadId, conversationId: args.conversationId,
        contactName: "Cliente E2E", resources: [{ resourceId: args.resourceId, role: "Sala", name: "Sala Secreta A", allocated: false }],
        statusChangedAt: now, createdAt: now, updatedAt: now,
      });
      out.push({ id, startTime });
    }
    return out;
  },
});
