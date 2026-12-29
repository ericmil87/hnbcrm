/**
 * Shared inbound routing: find-or-create a contact by phone and ensure the
 * contact has a lead on the org's default board (with AI auto-assign).
 * Used by the WhatsApp webhook ingress and the /api/v1/conversations/receive
 * endpoint (same logic as the /api/v1/inbound/lead flow).
 */
import { resolveLeadForChannel, leadChannelInsertFields, type LeadForChannel, type PortfolioChannel, type InboundChannel } from "./leadChannel";
import { MutationCtx, QueryCtx } from "../_generated/server";
import { phoneLookupCandidates } from "./phone";
import { Doc, Id } from "../_generated/dataModel";
import { autoLeadArchivePatch } from "./contactRelation";
import { buildSearchText } from "./searchText";
import { insertContact } from "./contactEvents";
import { leadCreationStagePatch } from "./leadStageMove";
import { bumpLeadCreated } from "./metricsHooks";
import { initialAssignmentFields, recordInitialAssignment } from "./leadAssign";
import { orgAiActive } from "./agentSecurity";
import { configTransport } from "./channelTransport";

/**
 * Atendente IA responsável por um CANAL (v4.1 P4 — resolvido ANTES do lead
 * existir, então sem filtro de board). Usado pelo roteamento inbound para
 * aplicar o pipelineConfig do atendente na criação do lead. Mesmos gates do
 * runtime: org com IA ativa, toggle do atendente ligado, bridge só com o
 * aceite de risco vigente.
 */
export async function findAttendantForChannel(
  ctx: MutationCtx,
  org: Doc<"organizations"> | null,
  // Só os campos lidos aqui: o roteamento inbound passa o recorte da config
  // (lib/bridgeSnapshot.ts) em vez do doc inteiro.
  // `channel` é opcional porque o recorte do bridge não o carrega (é sempre
  // WhatsApp); ausente = linha de WhatsApp.
  config: Pick<Doc<"channelConfigs">, "_id" | "organizationId" | "status" | "provider"> & {
    channel?: string;
  }
): Promise<Doc<"teamMembers"> | null> {
  if (!orgAiActive(org)) return null;
  const aiConfig = org!.settings.aiConfig;
  if (aiConfig?.attendantEnabled === false) return null;
  if (config.status !== "active") return null;
  const transport = configTransport({ channel: config.channel ?? "whatsapp", provider: config.provider });
  if (transport === "bridge" && aiConfig?.bridgeAiAck === undefined) return null;

  const aiMembers = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) =>
      q.eq("organizationId", config.organizationId).eq("type", "ai")
    )
    .collect();
  for (const member of aiMembers) {
    const profile = member.agentProfile;
    if (member.status !== "active" || profile?.kind !== "attendant") continue;
    if (
      profile.channelConfigIds &&
      profile.channelConfigIds.length > 0 &&
      !profile.channelConfigIds.includes(config._id)
    ) {
      continue;
    }
    return member;
  }
  return null;
}

/**
 * Contatos da org cujo `phone`/`whatsappNumber` bate com QUALQUER grafia do
 * número (9º dígito BR, só quando o país resolvido da org é 55). Lookups
 * indexados; devolve únicos, do mais antigo para o mais novo.
 */
export async function findContactsByPhoneCandidates(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  phone: string
): Promise<Doc<"contacts">[]> {
  // A variante é dirigida pelo NÚMERO (12/13 dígitos começando com 55), não pela org.
  const candidates = phoneLookupCandidates(phone);
  const found = new Map<string, Doc<"contacts">>();
  for (const candidate of candidates) {
    const byPhone = await ctx.db
      .query("contacts")
      .withIndex("by_organization_and_phone", (q) =>
        q.eq("organizationId", organizationId).eq("phone", candidate)
      )
      .take(5);
    const byWa = await ctx.db
      .query("contacts")
      .withIndex("by_organization_and_whatsapp_number", (q) =>
        q.eq("organizationId", organizationId).eq("whatsappNumber", candidate)
      )
      .take(5);
    for (const c of [...byPhone, ...byWa]) found.set(c._id, c);
  }
  return [...found.values()].sort(
    (x, y) => x._creationTime - y._creationTime || (x._id < y._id ? -1 : 1)
  );
}

export async function findOrCreateContactByPhone(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    phone: string;
    firstName?: string;
    lastName?: string;
    /**
     * `phone` é o JID REAL do canal (ingest Meta/bridge, membro de grupo) — só
     * então `whatsappNumber` de contato existente é atualizado. Chamadores com
     * número só normalizado (campanha, nova conversa) NÃO passam: a grafia
     * normalizada pode estar errada e `whatsappNumber` é o que o dispatch lê.
     */
    phoneIsChannelJid?: boolean;
  }
): Promise<Id<"contacts">> {
  const matches = await findContactsByPhoneCandidates(ctx, args.organizationId, args.phone);
  let existing = matches[0];

  if (existing) {
    const now = Date.now();
    const patch: Partial<Doc<"contacts">> = {};
    // Backfill the name from the channel profile if we don't have one yet
    if (!existing.firstName && args.firstName) patch.firstName = args.firstName;
    // O JID do WhatsApp é a verdade para envio: `whatsappNumber` acompanha a
    // grafia real. `phone` NÃO é reescrito. Só troca quando vazio ou quando é
    // outra grafia do MESMO número (nunca sobrescreve um número distinto).
    const waDigits = (existing.whatsappNumber ?? "").replace(/\D+/g, "");
    if (args.phoneIsChannelJid && waDigits !== args.phone) {
      const sameNumber = !waDigits || phoneLookupCandidates(args.phone).includes(waDigits);
      if (sameNumber) {
        patch.whatsappNumber = args.phone;
        if (waDigits) {
          await ctx.db.insert("auditLogs", {
            organizationId: args.organizationId,
            entityType: "contact",
            entityId: existing._id,
            action: "update",
            actorType: "system",
            metadata: {
              via: "phone_dedupe",
              previousWhatsappNumber: waDigits,
              whatsappNumber: args.phone,
            },
            description: "Número de WhatsApp do contato atualizado para a grafia confirmada pelo canal",
            severity: "low",
            createdAt: now,
          });
        }
      }
    }
    // Colisão: audita quando há patch OU na 1ª vez (sem repetir a cada inbound).
    if (matches.length > 1) {
      const prior = await ctx.db
        .query("auditLogs")
        .withIndex("by_entity", (q) => q.eq("entityType", "contact").eq("entityId", existing!._id))
        .order("desc")
        .take(20);
      const already = prior.some((a) => a.metadata?.via === "phone_dedupe" && a.metadata?.collidingContactIds);
      if (Object.keys(patch).length > 0 || !already) {
        await ctx.db.insert("auditLogs", {
          organizationId: args.organizationId,
          entityType: "contact",
          entityId: existing._id,
          action: "update",
          actorType: "system",
          metadata: {
            via: "phone_dedupe",
            phone: args.phone,
            chosenContactId: existing._id,
            collidingContactIds: matches.map((m) => m._id),
          },
          description: "Mais de um contato com o mesmo número (grafias do 9º dígito); usado o mais antigo, sem mesclar",
          severity: "low",
          createdAt: now,
        });
      }
    }
    // Nota: este patch não dispara `contact.updated` (webhook) de propósito.
    if (Object.keys(patch).length > 0) {
      existing = { ...existing, ...patch };
      await ctx.db.patch(existing._id, {
        ...patch,
        searchText: buildSearchText(existing),
        updatedAt: now,
      });
    }
    return existing._id;
  }

  const now = Date.now();
  return await insertContact(ctx, {
    organizationId: args.organizationId,
    firstName: args.firstName,
    lastName: args.lastName,
    phone: args.phone,
    whatsappNumber: args.phone,
    tags: [],
    searchText: buildSearchText(args),
    createdAt: now,
    updatedAt: now,
  }, "inbound");
}

export async function ensureLeadForContact(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    contactId: Id<"contacts">;
    title?: string;
    // v4.1 P4: board/estágio preferidos (pipelineConfig do atendente do canal).
    // Inválidos/deletados NUNCA quebram o ingest — fallback ao default + aviso.
    preferredBoardId?: Id<"boards">;
    preferredStageId?: Id<"stages">;
    /**
     * Alternativa preguiçosa aos dois campos acima (perf Convex I/O, fase 3):
     * chamada SÓ quando o lead vai ser CRIADO. O ingest 1 a 1 resolve o
     * atendente do canal aqui dentro — um `.collect()` de membros IA com
     * `agentProfile` inteiro (dezenas de KB cada) — e não em toda mensagem de
     * contato que já tem lead. Campos explícitos vencem o resolver.
     */
    resolvePipeline?: () => Promise<
      { boardId?: Id<"boards">; initialStageId?: Id<"stages"> } | undefined
    >;
    /**
     * Carteira por responsável: o número por onde o contato está falando. Com o módulo
     * `memberScope` ligado o lead é POR NÚMERO (lib/leadChannel.ts); desligado, nada muda nem lê.
     */
    portfolioChannel?: PortfolioChannel;
    /** Canal da conversa que vai receber: não puxa lead atendido com a conversa dele arquivada. */
    inboundChannel?: InboundChannel;
    /**
     * Carteira por responsável (REST `/conversations/receive` com chave de membro restrito sem número):
     * não reaproveita lead nenhum, cria um novo ATRIBUÍDO a este membro (como o lead criado à mão).
     * Ausente = comportamento de sempre.
     */
    forceNewAssignedTo?: Id<"teamMembers">;
  }
): Promise<Id<"leads">> {
  // Leads do contato nesta org, do mais recente ao mais antigo (a escolha é de `lib/leadChannel.ts`)
  const leads = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
    .order("desc")
    .take(50);
  const resolvedLead: LeadForChannel = args.forceNewAssignedTo
    ? { isolate: false, leadId: null }
    : await resolveLeadForChannel(ctx, {
        organizationId: args.organizationId,
        contactLeads: leads.filter((l) => l.organizationId === args.organizationId),
        channel: args.portfolioChannel,
        inboundChannel: args.inboundChannel,
      });
  if (resolvedLead.leadId) return resolvedLead.leadId;

  const resolved =
    args.preferredBoardId === undefined && args.preferredStageId === undefined && args.resolvePipeline
      ? await args.resolvePipeline()
      : undefined;
  const preferredBoardId = args.preferredBoardId ?? resolved?.boardId;
  const preferredStageId = args.preferredStageId ?? resolved?.initialStageId;

  // Default board + first stage (arquivado nunca entra na roleta)
  const boards = (
    await ctx.db
      .query("boards")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect()
  ).filter((b) => b.archivedAt === undefined);
  const defaultBoard = boards.find((b) => b.isDefault) ?? boards[0];
  if (!defaultBoard) throw new Error("No boards configured");

  let pipelineFallback: string | null = null;
  let board = defaultBoard;
  if (preferredBoardId) {
    const preferred = boards.find((b) => b._id === preferredBoardId);
    if (preferred) {
      board = preferred;
    } else {
      pipelineFallback = "funil configurado no atendente não existe mais ou foi arquivado";
    }
  }

  const stages = await ctx.db
    .query("stages")
    .withIndex("by_board_and_order", (q) => q.eq("boardId", board._id))
    .collect();
  let firstStage = stages[0];
  if (!firstStage) throw new Error("No stages configured");
  if (preferredStageId && !pipelineFallback) {
    const preferredStage = stages.find((s) => s._id === preferredStageId);
    if (preferredStage) {
      firstStage = preferredStage;
    } else {
      pipelineFallback = "estágio inicial configurado no atendente não existe mais neste funil";
    }
  }

  // Auto-assign to an active AI member if the org opted in
  let assignedTo: Id<"teamMembers"> | undefined;
  const org = await ctx.db.get(args.organizationId);
  if (args.forceNewAssignedTo) {
    assignedTo = args.forceNewAssignedTo;
  } else if (org?.settings.aiConfig?.autoAssign) {
    const aiMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) =>
        q.eq("organizationId", args.organizationId).eq("type", "ai")
      )
      .collect();
    // Só o atendente (não o copiloto) pode ser dono automático de um lead —
    // atribuir ao copiloto trava a condição nº 6 da elegibilidade (lead_de_humano).
    assignedTo = aiMembers.find(
      (m) => m.status === "active" && m.agentProfile?.kind === "attendant"
    )?._id;
  }

  const contact = await ctx.db.get(args.contactId);
  const contactName =
    [contact?.firstName, contact?.lastName].filter(Boolean).join(" ") ||
    contact?.phone ||
    contact?.email ||
    "Unknown contact";
  const title = args.title || contactName;

  const now = Date.now();
  // PR1: contato fora do comercial (Pessoal, Equipe…) ganha o lead só como
  // âncora técnica da conversa — nasce ARQUIVADO, fora do funil.
  const archivePatch = autoLeadArchivePatch(contact?.relation, now);
  const channelFields = leadChannelInsertFields(resolvedLead, args.portfolioChannel);
  const currency = org?.settings.currency || "USD";
  const initial = await initialAssignmentFields(ctx, { organizationId: args.organizationId, assignedTo, stage: firstStage, now });
  const leadId = await ctx.db.insert("leads", {
    organizationId: args.organizationId,
    title,
    contactId: args.contactId,
    boardId: board._id,
    stageId: firstStage._id,
    assignedTo,
    ...initial,
    ...channelFields,
    value: 0,
    currency,
    priority: "medium",
    temperature: "cold",
    tags: [],
    customFields: {},
    conversationStatus: "new",
    ...archivePatch,
    ...leadCreationStagePatch(firstStage, now),
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await bumpLeadCreated(ctx, { organizationId: args.organizationId, at: now });
  await recordInitialAssignment(ctx, {
    organizationId: args.organizationId, leadId, lead: { assignedTo, ...channelFields, ...archivePatch, value: 0, currency },
    initial, via: "inbound", stage: firstStage, now,
  });

  await ctx.db.insert("activities", {
    organizationId: args.organizationId,
    leadId,
    type: "created",
    actorType: "system",
    content: `Lead criado automaticamente a partir de mensagem recebida`,
    metadata: { contactId: args.contactId },
    createdAt: now,
  });

  if (archivePatch.archivedAt !== undefined) {
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId,
      type: "note",
      actorType: "system",
      content: "Lead criado já arquivado: o contato está marcado como não-cliente",
      metadata: { contactId: args.contactId, contactRelation: contact?.relation },
      createdAt: now,
    });
  }

  if (pipelineFallback) {
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId,
      type: "note",
      actorType: "system",
      content: `Configuração de funil do atendente ignorada (${pipelineFallback}) — lead criado no funil padrão. Revise as Opções avançadas do atendente.`,
      metadata: { contactId: args.contactId, pipelineConfigFallback: true },
      createdAt: now,
    });
  }

  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "lead",
    entityId: leadId,
    action: "create",
    actorType: "system",
    metadata: { title, contactId: args.contactId, source: "inbound_message" },
    description: `Criou o lead '${title}' automaticamente a partir de mensagem recebida`,
    severity: "medium",
    createdAt: now,
  });

  return leadId;
}
