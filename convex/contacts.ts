import { ConvexError, v } from "convex/values";
import {
  assertConversationAccess,
  CONTACT_SHARED_ERROR,
  assertContactAccess,
  contactWhollyInScope,
  canAccessContact,
  canSeeContactDoc,
  canSeeLeadDoc,
  canSeeLeadId,
  filterVisibleLeads,
  listScopedContactIds,
  loadMemberScope,
} from "./lib/memberScopeDb";
import { decodeSyncCursor, pageUpdatedSince } from "./lib/syncUpdated";
import { internal } from "./_generated/api";
import { restActorScope } from "./lib/memberScopeRest";
import { searchContactsByText } from "./lib/contactTextSearch";
import { deleteFileRow } from "./lib/storageUsage";
import { deleteBlobIfUnreferenced } from "./lib/fileRefs";
import { assertPhotoFileInScope, avatarFieldsOnNumberChange, deleteContactAvatarArtifacts, manualAvatarFields, takePhotoFile } from "./lib/contactAvatarOps";
import { sanitizeEnrichFields } from "./lib/contactAvatar";
import { assertAgentMayChangeContactNumber, contactPersonHold } from "./lib/restAgentOwnership";
import { query, mutation, internalQuery, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireAuth, requirePermission, isActiveMemberOf } from "./lib/auth";
import { seesNoCustomerWork } from "./lib/permissions";
import { batchGet } from "./lib/batchGet";
import { colleagueCards } from "./lib/memberView";
import { deleteMetaIdentitiesForContact } from "./lib/metaIdentity";
import { buildAuditDescription } from "./lib/auditDescription";
import { parseCursor, buildCursorFromCreationTime, paginateResults } from "./lib/cursor";
import { buildSearchText } from "./lib/searchText";
import { emitContactDeleted, emitContactFieldsUpdated, insertContact } from "./lib/contactEvents";
import { isSameNumber, normalizeCampaignPhone } from "./lib/phone";
import { currentSendDigits, markerSurvivesNumberChange } from "./lib/whatsappCheck";
import { resolveDefaultCountry } from "./lib/orgPhone";
import { findContactsByPhoneCandidates } from "./lib/inboundRouting";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeLanguageCode } from "./lib/languages";
import { contactRelationValidator, isOffBusiness, type ContactRelation } from "./lib/contactRelation";
import {
  assertHumanRelationActor,
  loadPendingActionsForRelation,
  setContactRelationCore,
  RELATION_LEADS_CAP,
} from "./lib/contactRelationOps";
import {
  contactRelationFilterArgValidator,
  matchesContactRelationFilter,
  relationValuesForFilter,
} from "./lib/contactRelationFilter";
import { getLeadRef } from "./lib/leadRef";
import { setHouseClientCore } from "./lib/houseClientOps";
import { assertRestReceiveNotIgnored } from "./lib/ignoredChatsGate";

// Shared optional-field arg validators for enrichment fields
const enrichmentArgFields = {
  photoFileId: v.optional(v.id("files")),
  bio: v.optional(v.string()),
  linkedinUrl: v.optional(v.string()),
  instagramUrl: v.optional(v.string()),
  facebookUrl: v.optional(v.string()),
  twitterUrl: v.optional(v.string()),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
  country: v.optional(v.string()),
  industry: v.optional(v.string()),
  companySize: v.optional(v.string()),
  cnpj: v.optional(v.string()),
  companyWebsite: v.optional(v.string()),
  preferredContactTime: v.optional(v.union(
    v.literal("morning"), v.literal("afternoon"), v.literal("evening")
  )),
  deviceType: v.optional(v.union(
    v.literal("android"), v.literal("iphone"), v.literal("desktop"), v.literal("unknown")
  )),
  utmSource: v.optional(v.string()),
  acquisitionChannel: v.optional(v.string()),
  instagramFollowers: v.optional(v.number()),
  linkedinConnections: v.optional(v.number()),
  socialInfluenceScore: v.optional(v.number()),
  customFields: v.optional(v.record(v.string(), v.any())),
};

// All the string/simple fields that can be diffed for change tracking
const trackableFields = [
  "firstName", "lastName", "email", "phone", "company", "title",
  "whatsappNumber", "telegramUsername",
  "photoUrl", "bio",
  "linkedinUrl", "instagramUrl", "facebookUrl", "twitterUrl",
  "city", "state", "country",
  "industry", "companySize", "cnpj", "companyWebsite",
  "preferredContactTime", "deviceType", "utmSource", "acquisitionChannel",
  "instagramFollowers", "linkedinConnections", "socialInfluenceScore",
] as const;

function diffChanges(args: Record<string, any>, contact: Record<string, any>) {
  const changes: Record<string, any> = {};
  const before: Record<string, any> = {};
  for (const field of trackableFields) {
    if (args[field] !== undefined && args[field] !== contact[field]) {
      changes[field] = args[field];
      before[field] = contact[field];
    }
  }
  if (args.tags !== undefined) {
    changes.tags = args.tags;
    before.tags = contact.tags;
  }
  if (args.customFields !== undefined) {
    changes.customFields = args.customFields;
    before.customFields = contact.customFields;
  }
  return { changes, before };
}

/**
 * Tradução automática (F1): `preferredLanguage` escrito por gente (app/REST/MCP)
 * vira escolha MANUAL (a detecção não sobrescreve). `""` limpa; código fora do
 * catálogo (`lib/languages.ts`) = erro legível.
 */
function parsePreferredLanguage(raw: string): string | undefined {
  if (raw.trim() === "") return undefined;
  const code = normalizeLanguageCode(raw);
  if (!code) throw new ConvexError(`Idioma "${raw}" não suportado`);
  return code;
}

function applyPreferredLanguageChange(
  changes: Record<string, any>,
  before: Record<string, any>,
  contact: { preferredLanguage?: string },
  raw: string | undefined
): void {
  if (raw === undefined) return;
  const code = parsePreferredLanguage(raw);
  if (code === contact.preferredLanguage) return;
  changes.preferredLanguage = code;
  changes.languageSource = code ? "manual" : undefined;
  before.preferredLanguage = contact.preferredLanguage ?? null;
}

// ===== Public queries =====

export const GET_CONTACTS_LIMIT = 500;

export const getContacts = query({
  args: {
    organizationId: v.id("organizations"),
    // Tipo de contato (PR2, mesmo contrato de `getConversations`): "leads" =
    // cliente + sem tipo, "personal" = qualquer tipo fora do comercial, um tipo
    // específico ou "none" = sem tipo. Um range por valor no índice
    // [org, relation] (ordem de criação, como sem filtro), mesclados: os mesmos
    // 500 primeiros que a lista sem filtro mostraria, só que daquele tipo.
    relation: v.optional(contactRelationFilterArgValidator),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    // Carteira por responsável: o restrito lê só os contatos dos leads da carteira (ids pela porta,
    // por índice), nunca "500 da org e filtra". Contato criado por ele sem lead não entra na lista
    // (sem índice por criador): abre por id e pela busca. Quem vê tudo segue no caminho de sempre.
    const scope = await loadMemberScope(ctx, me);
    if (!scope.all) {
      const ids = await listScopedContactIds(ctx, scope, args.organizationId);
      const docs = [...(await batchGet(ctx.db, ids)).values()] as Doc<"contacts">[];
      const relation = args.relation;
      return docs
        .filter((c) => c.organizationId === args.organizationId)
        .filter((c) => !relation || matchesContactRelationFilter(c.relation, relation))
        .sort((a, b) => a._creationTime - b._creationTime)
        .slice(0, GET_CONTACTS_LIMIT);
    }
    if (!args.relation) {
      return await ctx.db
        .query("contacts")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .take(GET_CONTACTS_LIMIT);
    }
    const ranges = await Promise.all(
      relationValuesForFilter(args.relation).map((relation) =>
        ctx.db
          .query("contacts")
          .withIndex("by_organization_and_relation", (q) =>
            q.eq("organizationId", args.organizationId).eq("relation", relation)
          )
          .take(GET_CONTACTS_LIMIT)
      )
    );
    return ranges
      .flat()
      .sort((a, b) => a._creationTime - b._creationTime)
      .slice(0, GET_CONTACTS_LIMIT);
  },
});

export const getContact = query({
  args: { contactId: v.id("contacts") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return null;
    const me = await requireAuth(ctx, contact.organizationId);
    // Fora da carteira = mesmo `null` de um contato inexistente.
    if (!(await canAccessContact(ctx, me, contact))) return null;

    let photoUrl: string | null = null;
    if (contact.photoFileId) {
      const file = await ctx.db.get(contact.photoFileId);
      if (file) {
        photoUrl = await ctx.storage.getUrl(file.storageId);
      }
    }

    return { ...contact, photoUrl };
  },
});

export const searchContacts = query({
  args: {
    organizationId: v.id("organizations"),
    searchText: v.string(),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const me = await requireAuth(ctx, args.organizationId);
    const limit = args.limit ?? 20;
    const scope = await loadMemberScope(ctx, me);
    if (scope.all) return await searchContactsByText(ctx, args.organizationId, args.searchText, limit);
    // Restrito: o índice de busca não tem campo de dono, então lê a mais (até 5×, teto 100) e
    // fica só com os da carteira. Recall aceito: se os primeiros resultados forem quase todos de
    // colegas, um contato dele mais abaixo no ranking pode não aparecer (refinar o termo resolve).
    const candidates = await searchContactsByText(
      ctx,
      args.organizationId,
      args.searchText,
      Math.max(limit, Math.min(limit * 5, 100)),
    );
    const out: Doc<"contacts">[] = [];
    for (const c of candidates) {
      if (out.length >= limit) break;
      if (await canSeeContactDoc(ctx, scope, c)) out.push(c);
    }
    return out;
  },
});

export const getContactWithLeads = query({
  args: { contactId: v.id("contacts") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return null;
    if (!(await isActiveMemberOf(ctx, contact.organizationId))) return null;
    const me = await requireAuth(ctx, contact.organizationId);
    const scope = await loadMemberScope(ctx, me);
    // Fora da carteira = mesmo `null` de um contato inexistente.
    if (!(await canSeeContactDoc(ctx, scope, contact))) return null;

    let photoUrl: string | null = null;
    if (contact.photoFileId) {
      const file = await ctx.db.get(contact.photoFileId);
      if (file) {
        photoUrl = await ctx.storage.getUrl(file.storageId);
      }
    }

    // Arquivados entram na lista com `archivedAt` preenchido — o painel do
    // contato os mostra numa subseção separada.
    // Restrito: só os leads da carteira (conjunto completo do contato, não uma lista cortada).
    // Sem Inbox e sem Leads (perfil "Só agenda"): a ficha vem sem os leads.
    const leads = seesNoCustomerWork(me)
      ? []
      : await filterVisibleLeads(
          ctx,
          scope,
          await ctx.db
            .query("leads")
            .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
            .take(100),
        );

    const [stageMap, boardMap, assigneeMap] = await Promise.all([
      batchGet(ctx.db, leads.map(l => l.stageId)),
      batchGet(ctx.db, leads.map(l => l.boardId)),
      batchGet(ctx.db, leads.map(l => l.assignedTo)).then(colleagueCards),
    ]);
    const leadsWithData = leads
      .map(lead => {
        const stage = stageMap.get(lead.stageId) ?? null;
        const assignee = lead.assignedTo ? assigneeMap.get(lead.assignedTo) ?? null : null;
        return {
          ...lead,
          stage: stage ? { name: stage.name, color: stage.color } : null,
          boardName: boardMap.get(lead.boardId)?.name ?? null,
          assignee,
          assigneeName: assignee?.name ?? null,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);

    return { ...contact, photoUrl, leads: leadsWithData };
  },
});

export const getContactEnrichmentGaps = query({
  args: { contactId: v.id("contacts") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return null;
    const me = await requireAuth(ctx, contact.organizationId);
    if (!(await canAccessContact(ctx, me, contact))) return null;

    const allFields = [
      "firstName", "lastName", "email", "phone", "company", "title",
      "whatsappNumber", "telegramUsername", "bio",
      "linkedinUrl", "instagramUrl", "facebookUrl", "twitterUrl",
      "city", "state", "country",
      "industry", "companySize", "cnpj", "companyWebsite",
      "preferredContactTime", "deviceType", "utmSource", "acquisitionChannel",
      "instagramFollowers", "linkedinConnections", "socialInfluenceScore",
    ];

    const missingFields = allFields.filter((f) => {
      const val = (contact as any)[f];
      return val === undefined || val === null || val === "";
    });

    return { ...contact, missingFields };
  },
});

// ===== Public mutations =====

export const createContact = mutation({
  args: {
    organizationId: v.id("organizations"),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    company: v.optional(v.string()),
    title: v.optional(v.string()),
    whatsappNumber: v.optional(v.string()),
    telegramUsername: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    ...enrichmentArgFields,
  },
  returns: v.id("contacts"),
  handler: async (ctx, args) => {
    const userMember = await requirePermission(ctx, args.organizationId, "contacts", "edit");
    // Carteira por responsável: o restrito carimba o criador (é o que põe o contato na carteira
    // dele). Módulo desligado e quem vê tudo gravam exatamente o de antes. Não há dedupe aqui
    // (telefone/e-mail repetido cria outro contato), então nada de um contato alheio é revelado.
    const scope = await loadMemberScope(ctx, userMember);
    const photoFile = args.photoFileId ? await ctx.db.get(args.photoFileId) : undefined;
    if (args.photoFileId) args = { ...args, photoFileId: await takePhotoFile(ctx, userMember, photoFile ?? null, args.photoFileId, "contact_photo") };
    const now = Date.now();

    const searchText = buildSearchText(args);
    const contactId = await insertContact(ctx, {
      organizationId: args.organizationId,
      ...(scope.all ? {} : { createdByMemberId: userMember._id }),
      firstName: args.firstName,
      lastName: args.lastName,
      email: args.email,
      phone: args.phone,
      company: args.company,
      title: args.title,
      whatsappNumber: args.whatsappNumber,
      telegramUsername: args.telegramUsername,
      tags: args.tags || [],
      searchText: searchText || undefined,
      photoFileId: args.photoFileId,
      ...(args.photoFileId
        ? await manualAvatarFields(ctx, { organizationId: args.organizationId, photoFileId: args.photoFileId, photoFile })
        : {}),
      bio: args.bio,
      linkedinUrl: args.linkedinUrl,
      instagramUrl: args.instagramUrl,
      facebookUrl: args.facebookUrl,
      twitterUrl: args.twitterUrl,
      city: args.city,
      state: args.state,
      country: args.country,
      industry: args.industry,
      companySize: args.companySize,
      cnpj: args.cnpj,
      companyWebsite: args.companyWebsite,
      preferredContactTime: args.preferredContactTime,
      deviceType: args.deviceType,
      utmSource: args.utmSource,
      acquisitionChannel: args.acquisitionChannel,
      instagramFollowers: args.instagramFollowers,
      linkedinConnections: args.linkedinConnections,
      socialInfluenceScore: args.socialInfluenceScore,
      customFields: args.customFields,
      createdAt: now,
      updatedAt: now,
    }, "app");

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "contact",
      entityId: contactId,
      action: "create",
      actorId: userMember._id,
      actorType: "human",
      metadata: {
        name: `${args.firstName || ""} ${args.lastName || ""}`.trim(),
        email: args.email,
      },
      description: buildAuditDescription({ action: "create", entityType: "contact", metadata: { name: `${args.firstName || ""} ${args.lastName || ""}`.trim(), email: args.email } }),
      severity: "low",
      createdAt: now,
    });

    return contactId;
  },
});

export const findOrCreateContact = mutation({
  args: {
    organizationId: v.id("organizations"),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    company: v.optional(v.string()),
  },
  returns: v.id("contacts"),
  handler: async (ctx, args) => {
    // Era pública SEM autenticação (qualquer um criava contato em qualquer org e sondava
    // e-mails/telefones). Nenhum caller no app/REST/MCP: exige `contacts:edit`, como `createContact`.
    const member = await requirePermission(ctx, args.organizationId, "contacts", "edit");
    const scope = await loadMemberScope(ctx, member);
    let contact = null;

    if (args.email) {
      contact = await ctx.db
        .query("contacts")
        .withIndex("by_organization_and_email", (q) =>
          q.eq("organizationId", args.organizationId).eq("email", args.email)
        )
        .first();
    }

    if (!contact && args.phone) {
      contact = await ctx.db
        .query("contacts")
        .withIndex("by_organization_and_phone", (q) =>
          q.eq("organizationId", args.organizationId).eq("phone", args.phone)
        )
        .first();
    }

    // Carteira: contato existente fora da carteira do restrito NÃO é devolvido (nem o id). Cria um
    // novo dele, exatamente o que `createContact` faria (que não deduplica): resposta idêntica à de
    // "não existe", sem revelar o contato do colega.
    if (contact && (scope.all || (await canSeeContactDoc(ctx, scope, contact)))) return contact._id;

    const now = Date.now();
    const searchText = buildSearchText(args);

    return await insertContact(ctx, {
      organizationId: args.organizationId,
      ...(scope.all ? {} : { createdByMemberId: member._id }),
      firstName: args.firstName,
      lastName: args.lastName,
      email: args.email,
      phone: args.phone,
      company: args.company,
      tags: [],
      searchText: searchText || undefined,
      createdAt: now,
      updatedAt: now,
    }, "app");
  },
});

/**
 * Edição do número: o marcador/contador só some quando o número NOVO não é o
 * mesmo número (mudar só o 9º dígito mantém "sem WhatsApp"; `verified` é exato).
 */
function numberEditClears(
  contact: Doc<"contacts">,
  changes: Record<string, unknown>
): { whatsappCheck?: undefined; whatsappFails?: undefined } {
  if (!("phone" in changes || "whatsappNumber" in changes)) return {};
  const merged = { phone: contact.phone, whatsappNumber: contact.whatsappNumber, ...changes } as {
    phone?: string;
    whatsappNumber?: string;
  };
  const digits = currentSendDigits(merged);
  const out: { whatsappCheck?: undefined; whatsappFails?: undefined } = {};
  if (contact.whatsappCheck && !markerSurvivesNumberChange(contact.whatsappCheck, digits)) out.whatsappCheck = undefined;
  // Contador: exato (um `no LID` é daquele JID; trocar a grafia é outra tentativa).
  if (contact.whatsappFails && contact.whatsappFails.phone !== digits) out.whatsappFails = undefined;
  return out;
}

export const updateContact = mutation({
  args: {
    contactId: v.id("contacts"),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    company: v.optional(v.string()),
    title: v.optional(v.string()),
    whatsappNumber: v.optional(v.string()),
    telegramUsername: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    // Tradução automática (F1): idioma preferido (código do catálogo); "" limpa.
    preferredLanguage: v.optional(v.string()),
    ...enrichmentArgFields,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new Error("Contact not found");

    const userMember = await requireAuth(ctx, contact.organizationId);
    // Fora da carteira = o MESMO erro de um contato inexistente (não "Contato não encontrado",
    // que distinguiria os dois casos).
    if (!(await canAccessContact(ctx, userMember, contact))) throw new Error("Contact not found");
    if (args.photoFileId !== undefined && args.photoFileId !== contact.photoFileId) {
      await assertPhotoFileInScope(ctx, userMember, args.photoFileId);
    }
    const now = Date.now();

    const { preferredLanguage, ...rest } = args;
    const { changes, before } = diffChanges(rest, contact);
    applyPreferredLanguageChange(changes, before, contact, preferredLanguage);
    if (Object.keys(changes).length === 0) return null;

    const merged = { ...contact, ...changes };
    const searchText = buildSearchText(merged);

    await ctx.db.patch(args.contactId, {
      ...changes,
      // Número de OUTRA pessoa: a foto do WhatsApp guardada era do número antigo.
      ...(await avatarFieldsOnNumberChange(ctx, contact, changes)),
      // Foto manual mudou: `avatarUrl` (o que a lista mostra) acompanha.
      ...("photoFileId" in changes
        ? await manualAvatarFields(ctx, {
            organizationId: contact.organizationId,
            contactId: contact._id,
            photoFileId: changes.photoFileId,
          })
        : {}),
      searchText: searchText || undefined,
      // Número novo = nova pergunta ao WhatsApp (lib/whatsappCheck).
      ...numberEditClears(contact, changes),
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: args.contactId,
      action: "update",
      actorId: userMember._id,
      actorType: "human",
      changes: { before, after: changes },
      description: buildAuditDescription({ action: "update", entityType: "contact", changes: { before, after: changes } }),
      severity: "low",
      createdAt: now,
    });
    await emitContactFieldsUpdated(ctx, {
      organizationId: contact.organizationId,
      contactId: args.contactId,
      changedFields: Object.keys(changes),
      source: "app",
    });

    return null;
  },
});

export const deleteContact = mutation({
  args: { contactId: v.id("contacts") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new Error("Contact not found");

    const userMember = await requirePermission(ctx, contact.organizationId, "contacts", "full");
    if (!(await canAccessContact(ctx, userMember, contact))) throw new Error("Contact not found");

    const linkedLeads = await ctx.db
      .query("leads")
      .withIndex("by_contact", (q) => q.eq("contactId", args.contactId))
      .first();

    if (linkedLeads) {
      throw new Error("Cannot delete contact with linked leads. Remove or reassign leads first.");
    }

    const now = Date.now();

    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: args.contactId,
      action: "delete",
      actorId: userMember._id,
      actorType: "human",
      metadata: {
        name: `${contact.firstName || ""} ${contact.lastName || ""}`.trim(),
        email: contact.email,
      },
      description: buildAuditDescription({ action: "delete", entityType: "contact", metadata: { name: `${contact.firstName || ""} ${contact.lastName || ""}`.trim(), email: contact.email } }),
      severity: "high",
      createdAt: now,
    });

    await deleteMetaIdentitiesForContact(ctx, args.contactId);
    // LGPD: foto do WhatsApp (linha lateral + arquivo + blob) e foto manual.
    await deleteContactAvatarArtifacts(ctx, contact);
    await ctx.db.delete(args.contactId);
    await emitContactDeleted(ctx, { organizationId: contact.organizationId, contactId: args.contactId, source: "app" });
    // Referências do contato (tarefas, compromissos, agendamentos, arquivos) pela mesma cascata do lead.
    await ctx.scheduler.runAfter(0, internal.leads.internalCascadeDeleteLeads, {
      organizationId: contact.organizationId,
      leadIds: [],
      contactIds: [args.contactId],
    });
    return null;
  },
});

// ===== Tipo de contato (PR1 "Não é cliente / Virar lead") =====

const setRelationResultValidator = v.object({
  previous: v.union(contactRelationValidator, v.null()),
  relation: v.union(contactRelationValidator, v.null()),
  archivedLeads: v.number(),
  archivedLeadIds: v.array(v.id("leads")),
  restoredLeadId: v.union(v.id("leads"), v.null()),
});

/**
 * Marca o contato como não-cliente (Pessoal, Equipe, Fornecedor, Parceiro,
 * Robô), como cliente ("customer" = "Virar lead") ou limpa (`null`, usado pelo
 * Desfazer). Porta única `setContactRelationCore`; `contacts:edit`, só humanos.
 * `restoreLead` (padrão: só ao sair de um tipo fora do comercial) traz o lead
 * mais recente de volta ao funil ou cria um na etapa inicial do atendente;
 * `restoreLeadIds` (Desfazer) restaura exatamente esses leads e nunca cria.
 */
export const setContactRelation = mutation({
  args: {
    contactId: v.id("contacts"),
    relation: v.union(contactRelationValidator, v.null()),
    restoreLead: v.optional(v.boolean()),
    // Desfazer preciso: os `archivedLeadIds` devolvidos pela marcação.
    restoreLeadIds: v.optional(v.array(v.id("leads"))),
  },
  returns: setRelationResultValidator,
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new ConvexError("Contato não encontrado");
    const member = await requirePermission(ctx, contact.organizationId, "contacts", "edit");
    // Mesmo "Contato não encontrado" do contato inexistente (linha acima).
    await assertContactAccess(ctx, member, contact);
    assertHumanRelationActor(member);
    const scope = await loadMemberScope(ctx, member);
    if (!(await contactWhollyInScope(ctx, scope, contact))) throw new ConvexError(CONTACT_SHARED_ERROR);
    // Desfazer de um restrito: lead de colega é recusado como lead de outro contato (core).
    if (args.restoreLeadIds?.length) {
      if (!scope.all) {
        for (const leadId of args.restoreLeadIds) {
          if (!(await canSeeLeadId(ctx, scope, leadId))) throw new ConvexError("Lead não pertence a este contato");
        }
      }
    }
    return await setContactRelationCore(ctx, {
      contact,
      relation: args.relation,
      actor: member,
      source: "manual",
      restoreLead: args.restoreLead,
      restoreLeadIds: args.restoreLeadIds,
    });
  },
});

/** Liga ou desliga "cliente da casa" (já foi atendido: não paga sinal na Agenda). Porta única `setHouseClientCore`; `contacts:edit`. */
export const setHouseClient = mutation({
  args: { contactId: v.id("contacts"), house: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new ConvexError("Contato não encontrado");
    const member = await requirePermission(ctx, contact.organizationId, "contacts", "edit");
    await assertContactAccess(ctx, member, contact);
    await setHouseClientCore(ctx, { contact, house: args.house, source: "staff", actor: member, now: Date.now() });
    return null;
  },
});

/** Mesma ação a partir da conversa (o contato vem do lead da conversa 1:1). */
export const setContactRelationByConversation = mutation({
  args: {
    conversationId: v.id("conversations"),
    relation: v.union(contactRelationValidator, v.null()),
    restoreLead: v.optional(v.boolean()),
    // Desfazer preciso: os `archivedLeadIds` devolvidos pela marcação.
    restoreLeadIds: v.optional(v.array(v.id("leads"))),
  },
  returns: setRelationResultValidator,
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new ConvexError("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "contacts", "edit");
    await assertConversationAccess(ctx, member, conversation);
    assertHumanRelationActor(member);
    if (conversation.kind === "group") {
      throw new ConvexError("Conversa de grupo não tem tipo de contato");
    }
    const lead = await getLeadRef(ctx.db, conversation.leadId);
    const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
    if (!contact || contact.organizationId !== conversation.organizationId) {
      throw new ConvexError("Esta conversa não tem um contato vinculado");
    }
    if (!(await contactWhollyInScope(ctx, await loadMemberScope(ctx, member), contact))) {
      throw new ConvexError(CONTACT_SHARED_ERROR);
    }
    return await setContactRelationCore(ctx, {
      contact,
      relation: args.relation,
      actor: member,
      source: "manual",
      restoreLead: args.restoreLead,
      restoreLeadIds: args.restoreLeadIds,
    });
  },
});

/** Teto de contatos por chamada da marcação em massa (cada um passa pela porta única). */
export const BULK_RELATION_MAX = 50;

const bulkRelationItemValidator = v.object({
  contactId: v.id("contacts"),
  status: v.union(v.literal("changed"), v.literal("unchanged"), v.literal("not_found")),
  previous: v.union(contactRelationValidator, v.null()),
  archivedLeadIds: v.array(v.id("leads")),
  restoredLeadId: v.union(v.id("leads"), v.null()),
});

/**
 * Marcação em massa (Contatos e seleção no inbox): o MESMO efeito de
 * `setContactRelation` para até 50 contatos, numa transação, pela porta única
 * `setContactRelationCore` (sem caminho paralelo). `contacts:edit`, só humano.
 *
 * Todos os contatos precisam ser da `organizationId` (outro id = "not_found",
 * sem escrita naquele item). Desfazer: para cada item `changed`, chamar
 * `setContactRelation({contactId, relation: previous, restoreLeadIds:
 * archivedLeadIds})` — ou esta mesma mutation por grupo de `previous`
 * com `restoreLeadIds` = `archivedLeadIds` agregados (cada lead só é aceito
 * pelo contato dono).
 */
export const bulkSetContactRelation = mutation({
  args: {
    organizationId: v.id("organizations"),
    contactIds: v.array(v.id("contacts")),
    relation: v.union(contactRelationValidator, v.null()),
    restoreLead: v.optional(v.boolean()),
    // Desfazer em massa: os `archivedLeadIds` devolvidos pela marcação. Cada
    // contato restaura só os SEUS (filtrados por `lead.contactId`).
    restoreLeadIds: v.optional(v.array(v.id("leads"))),
  },
  returns: v.object({
    relation: v.union(contactRelationValidator, v.null()),
    changed: v.number(),
    unchanged: v.number(),
    notFound: v.number(),
    archivedLeads: v.number(),
    archivedLeadIds: v.array(v.id("leads")),
    restoredLeadIds: v.array(v.id("leads")),
    items: v.array(bulkRelationItemValidator),
  }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "contacts", "edit");
    assertHumanRelationActor(member);
    // Carteira: escopo carregado uma vez; contato fora dela = "not_found", como o de outra org.
    const scope = await loadMemberScope(ctx, member);
    const contactIds = [...new Set(args.contactIds)];
    if (contactIds.length === 0) throw new ConvexError("Selecione ao menos um contato");
    if (contactIds.length > BULK_RELATION_MAX) {
      throw new ConvexError(`No máximo ${BULK_RELATION_MAX} contatos por vez`);
    }
    if (args.restoreLeadIds && args.restoreLeadIds.length > BULK_RELATION_MAX * RELATION_LEADS_CAP) {
      throw new ConvexError("Leads demais para restaurar de uma vez");
    }
    // Desfazer: agrupa os leads pedidos pelo contato dono (lead de outra org ou
    // de contato fora da seleção = recusado antes de qualquer escrita).
    const restoreByContact = new Map<string, Id<"leads">[]>();
    if (args.restoreLeadIds !== undefined) {
      const selected = new Set<string>(contactIds);
      for (const leadId of new Set(args.restoreLeadIds)) {
        const lead = await ctx.db.get(leadId);
        if (!lead || lead.organizationId !== args.organizationId || !lead.contactId || !selected.has(lead.contactId)) {
          throw new ConvexError("Lead não pertence aos contatos selecionados");
        }
        // Restrito: lead de colega é recusado como lead de fora da seleção.
        if (!scope.all && !(await canSeeLeadDoc(ctx, scope, lead))) {
          throw new ConvexError("Lead não pertence aos contatos selecionados");
        }
        const list = restoreByContact.get(lead.contactId) ?? [];
        list.push(lead._id);
        restoreByContact.set(lead.contactId, list);
      }
    }

    const out = {
      relation: args.relation,
      changed: 0,
      unchanged: 0,
      notFound: 0,
      archivedLeads: 0,
      archivedLeadIds: [] as Id<"leads">[],
      restoredLeadIds: [] as Id<"leads">[],
      items: [] as Array<{
        contactId: Id<"contacts">;
        status: "changed" | "unchanged" | "not_found";
        previous: ContactRelation | null;
        archivedLeadIds: Id<"leads">[];
        restoredLeadId: Id<"leads"> | null;
      }>,
    };
    // Ações pendentes da org: uma leitura por chamada (não uma por contato).
    let pendingActions: Doc<"pendingActions">[] | undefined;
    for (const contactId of contactIds) {
      const contact = await ctx.db.get(contactId);
      if (
        !contact ||
        contact.organizationId !== args.organizationId ||
        !(await canSeeContactDoc(ctx, scope, contact)) ||
        // Contato também atendido por um colega: o restrito não muda o tipo (arquivaria o lead dele).
        !(await contactWhollyInScope(ctx, scope, contact))
      ) {
        out.notFound += 1;
        out.items.push({ contactId, status: "not_found", previous: null, archivedLeadIds: [], restoredLeadId: null });
        continue;
      }
      const previous = contact.relation ?? null;
      if (previous === args.relation) {
        out.unchanged += 1;
        out.items.push({ contactId, status: "unchanged", previous, archivedLeadIds: [], restoredLeadId: null });
        continue;
      }
      if (isOffBusiness(args.relation) && pendingActions === undefined) {
        pendingActions = await loadPendingActionsForRelation(ctx, args.organizationId);
      }
      const result = await setContactRelationCore(ctx, {
        contact,
        relation: args.relation,
        actor: member,
        source: "manual",
        restoreLead: args.restoreLead,
        ...(pendingActions ? { pendingActions } : {}),
        ...(args.restoreLeadIds !== undefined
          ? { restoreLeadIds: restoreByContact.get(contactId) ?? [] }
          : {}),
      });
      out.changed += 1;
      out.archivedLeads += result.archivedLeads;
      out.archivedLeadIds.push(...result.archivedLeadIds);
      if (result.restoredLeadId) out.restoredLeadIds.push(result.restoredLeadId);
      out.items.push({
        contactId,
        status: "changed",
        previous,
        archivedLeadIds: result.archivedLeadIds,
        restoredLeadId: result.restoredLeadId,
      });
    }
    return out;
  },
});

// ===== Internal functions (for HTTP API / httpAction context) =====

/** Filtro `?relation=` do REST: um tipo, `none` (sem tipo) ou `non_customer` (qualquer fora do comercial). */
export const contactRelationFilterValidator = v.union(
  contactRelationValidator,
  v.literal("none"),
  v.literal("non_customer"),
);
type ContactRelationFilter = ContactRelation | "none" | "non_customer";
/** Teto de contatos lidos por página quando há filtro de tipo (sem índice no PR1). */
export const RELATION_FILTER_SCAN_CAP = 2000;

function matchesRelationFilter(relation: ContactRelation | undefined, filter: ContactRelationFilter): boolean {
  if (filter === "none") return relation === undefined;
  if (filter === "non_customer") return isOffBusiness(relation);
  return relation === filter;
}

export const internalGetContacts = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    relation: v.optional(contactRelationFilterValidator),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // Sincronização incremental (frente M): documentos com `updatedAt >= updatedSince`, em ordem crescente, cursor próprio.
    updatedSince: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = Math.min(args.limit ?? 500, 500);
    const cursor = parseCursor(args.cursor);

    // Restrito: ids dos contatos dos leads da carteira (por índice, como `getContacts`), nunca a org
    // inteira filtrada depois. Contato criado por ele sem lead abre por id e pela busca.
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (args.updatedSince !== undefined) {
      const sync = decodeSyncCursor(args.cursor);
      if (sync === "invalid") throw new ConvexError("cursor inválido para updatedSince: use o nextCursor da resposta anterior");
      const page = await pageUpdatedSince(ctx, "contacts", {
        organizationId: args.organizationId,
        since: args.updatedSince,
        cursor: sync,
        limit,
        visible: scope.all ? undefined : (doc) => canSeeContactDoc(ctx, scope, doc),
      });
      return { contacts: page.items as any[], nextCursor: page.nextCursor, hasMore: page.hasMore };
    }
    if (!scope.all) {
      const ids = await listScopedContactIds(ctx, scope, args.organizationId);
      const docs = [...(await batchGet(ctx.db, ids)).values()] as Doc<"contacts">[];
      const relationFilter = args.relation;
      const visible = docs
        .filter((c) => c.organizationId === args.organizationId)
        .filter((c) => !relationFilter || matchesRelationFilter(c.relation, relationFilter))
        .sort((a, b) => b._creationTime - a._creationTime || (a._id < b._id ? 1 : -1))
        .filter(
          (c) => !cursor || c._creationTime < cursor.ts || (c._creationTime === cursor.ts && c._id < cursor.id),
        );
      const page = paginateResults(visible, limit, buildCursorFromCreationTime);
      return { contacts: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore };
    }

    // Filtro por tipo SEM índice (PR1): percorre a org por criação (desc) a
    // partir do cursor até encher a página ou ler RELATION_FILTER_SCAN_CAP
    // contatos — nunca `take(n)` + filtro (perderia linhas). Página curta com
    // `hasMore` = continue pelo `nextCursor`.
    if (args.relation) {
      const filter = args.relation;
      const items: Doc<"contacts">[] = [];
      let scanned = 0;
      let last: Doc<"contacts"> | null = null;
      let exhausted = true;
      const stream = ctx.db
        .query("contacts")
        .withIndex("by_organization", (q) =>
          cursor && Number.isFinite(cursor.ts)
            ? q.eq("organizationId", args.organizationId).lt("_creationTime", cursor.ts)
            : q.eq("organizationId", args.organizationId)
        )
        .order("desc");
      for await (const contact of stream) {
        if (items.length >= limit || scanned >= RELATION_FILTER_SCAN_CAP) {
          exhausted = false;
          break;
        }
        scanned += 1;
        last = contact;
        if (matchesRelationFilter(contact.relation, filter)) items.push(contact);
      }
      const hasMore = !exhausted && last !== null;
      return {
        contacts: items,
        nextCursor: hasMore ? buildCursorFromCreationTime(last!) : null,
        hasMore,
      };
    }

    const rawContacts = await ctx.db
      .query("contacts")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .take(limit + 1 + (cursor ? limit * 3 : 0));

    let filtered = rawContacts;
    if (cursor) {
      filtered = rawContacts.filter(
        (c) =>
          c._creationTime < cursor.ts ||
          (c._creationTime === cursor.ts && c._id < cursor.id)
      );
    }

    const { items: contacts, nextCursor, hasMore } = paginateResults(
      filtered, limit, buildCursorFromCreationTime
    );

    return { contacts, nextCursor, hasMore };
  },
});

// Guarda de org: contato de outra org responde como inexistente.
export const internalGetContact = internalQuery({
  args: {
    contactId: v.id("contacts"),
    organizationId: v.id("organizations"),
    // Carteira por responsável: membro da API key. Fora da carteira = `null`, como contato inexistente.
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact || contact.organizationId !== args.organizationId) return null;
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!(await canSeeContactDoc(ctx, scope, contact))) return null;
    return contact;
  },
});

/** `phone` é um dos números já gravados no contato (qualquer grafia)? */
async function contactHasNumber(ctx: MutationCtx, contact: Doc<"contacts">, phone: string): Promise<boolean> {
  const country = resolveDefaultCountry((await ctx.db.get(contact.organizationId))?.settings);
  return [contact.phone, contact.whatsappNumber].some((n) => !!n && isSameNumber(n, phone, country));
}

/**
 * Captura pela API (`/inbound/lead`, `/leads/create`): o telefone informado não ficou no contato? Então anota no lead,
 * para a equipe conferir. Devolve se anotou (a rota responde `phoneNotSaved: true`).
 */
export const internalNoteUnsavedPhone = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    contactId: v.id("contacts"),
    leadId: v.id("leads"),
    teamMemberId: v.id("teamMembers"),
    phone: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const [contact, lead, member] = await Promise.all([
      ctx.db.get(args.contactId),
      ctx.db.get(args.leadId),
      ctx.db.get(args.teamMemberId),
    ]);
    const phone = args.phone.trim().slice(0, 40);
    if (!phone || !contact || !lead || !member) return false;
    if (contact.organizationId !== args.organizationId || lead.organizationId !== args.organizationId) return false;
    if (member.organizationId !== args.organizationId) return false;
    if (await contactHasNumber(ctx, contact, phone)) return false;
    await ctx.db.insert("activities", {
      organizationId: args.organizationId,
      leadId: args.leadId,
      type: "note",
      actorId: member._id,
      actorType: member.type === "ai" ? "ai" : "human",
      content: `Telefone informado na captura e não gravado no contato: ${phone}. Confira antes de usar.`,
      metadata: { via: "api", phoneNotSaved: true },
      createdAt: Date.now(),
    });
    return true;
  },
});

/** Chave de agente acrescentando um número a um contato que uma pessoa atende? Então não completa (a captura segue). */
async function agentFillHeld(ctx: MutationCtx, memberId: Id<"teamMembers">, contact: Doc<"contacts">): Promise<boolean> {
  const member = await ctx.db.get(memberId);
  return !!member && (await contactPersonHold(ctx, member, contact)) !== null;
}

export const internalFindOrCreateContact = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    company: v.optional(v.string()),
    // v0.64 (`POST /api/v1/inbound/lead`): normaliza o telefone para os dígitos
    // E.164 (sem "+") que o ingest do WhatsApp usa — a resposta da pessoa cai
    // neste MESMO contato. Telefone não normalizável segue cru (comportamento
    // antigo). Ausente = comportamento antigo (formulários públicos).
    normalizePhone: v.optional(v.boolean()),
    // Carteira por responsável: membro da API key. Ausente (formulário, sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // Contatos fora do CRM (REST `/conversations/receive` de WhatsApp): telefone marcado em algum número
    // da org lança `REST_RECEIVE_DISCARDED` antes de qualquer escrita (lib/ignoredChatsGate.ts).
    privateContactsGate: v.optional(v.boolean()),
    // REST com chave de AGENTE: o membro dela. Não completa o número de um contato que uma pessoa atende.
    agentMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.id("contacts"),
  handler: async (ctx, { actorMemberId, privateContactsGate, agentMemberId, ...args }) => {
    if (privateContactsGate) await assertRestReceiveNotIgnored(ctx, { organizationId: args.organizationId, phone: args.phone });
    let contact: Doc<"contacts"> | null = null;
    const scope = await restActorScope(ctx, args.organizationId, actorMemberId);

    const normalized =
      args.normalizePhone && args.phone
        ? normalizeCampaignPhone(
            args.phone,
            resolveDefaultCountry((await ctx.db.get(args.organizationId))?.settings)
          )
        : null;
    const phone = normalized?.ok ? normalized.phone : args.phone;

    if (args.email) {
      contact = await ctx.db
        .query("contacts")
        .withIndex("by_organization_and_email", (q) =>
          q.eq("organizationId", args.organizationId).eq("email", args.email)
        )
        .first();
    }
    const foundByEmail = contact?._id;

    // Telefone normalizado: acha por AMBAS as grafias BR (12/13 dígitos) em
    // `phone` e `whatsappNumber` — o mesmo helper do ingest. Busca exata duplicava
    // o contato quando o ingest já tinha gravado a outra grafia.
    if (!contact && phone && normalized?.ok) {
      const candidates = await findContactsByPhoneCandidates(ctx, args.organizationId, phone);
      contact = candidates[0] ?? null;
      // Carteira: o primeiro candidato pode ser o contato do colega; o restrito reaproveita o PRÓPRIO
      // contato desse telefone (sem isto, cada chamada criaria mais um contato dele).
      if (!scope.all) {
        for (const candidate of candidates) {
          if (await canSeeContactDoc(ctx, scope, candidate)) {
            contact = candidate;
            break;
          }
        }
      }
    }
    // Busca exata por `phone`. Quem vê tudo: o primeiro (como sempre). Restrito: o primeiro que ele
    // VÊ entre os de mesmo telefone — o primeiro pode ser o contato do colega, e sem isto cada
    // chamada criaria mais um contato dele para o mesmo telefone.
    const firstByExactPhone = async (value: string) => {
      const byPhone = ctx.db
        .query("contacts")
        .withIndex("by_organization_and_phone", (q) =>
          q.eq("organizationId", args.organizationId).eq("phone", value)
        );
      if (scope.all) return await byPhone.first();
      const sameNumber = await byPhone.take(20);
      for (const candidate of sameNumber) {
        if (await canSeeContactDoc(ctx, scope, candidate)) return candidate;
      }
      return sameNumber[0] ?? null;
    };
    if (!contact && phone) {
      contact = await firstByExactPhone(phone);
    }
    // Contato legado gravado com o telefone CRU (antes da normalização).
    if (!contact && normalized?.ok && args.phone && args.phone !== phone) {
      contact = await firstByExactPhone(args.phone);
    }

    // Carteira (espelho de `findOrCreateContact`): contato existente fora da carteira do restrito NÃO
    // é devolvido nem alterado (nem o id): cria um novo dele, como se não existisse.
    if (contact && !(await canSeeContactDoc(ctx, scope, contact))) contact = null;

    if (contact) {
      // Contato achado sem WhatsApp: carimba o número normalizado (é o que o
      // dispatch e o ingest usam).
      // Achado pelo e-mail e sem telefone: grava também `phone` (o ingest do
      // WhatsApp procura o contato por `phone`).
      // Completar com o MESMO número que o contato já tem passa sempre. Fora isso: achado pelo e-mail nunca recebe um
      // número que já é de OUTRO contato (a entrada daquele cliente passaria a casar com dois), e chave de agente não
      // acrescenta um número DIFERENTE a quem uma pessoa atende (contato sem número nenhum é preenchido).
      // O que não for gravado vira nota no lead (`internalNoteUnsavedPhone`).
      let mayFill = !!normalized?.ok && (!contact.whatsappNumber || !contact.phone);
      if (mayFill && normalized?.ok && !(await contactHasNumber(ctx, contact, normalized.phone))) {
        if (contact._id === foundByEmail) {
          const owners = await findContactsByPhoneCandidates(ctx, args.organizationId, normalized.phone);
          mayFill = owners.every((o) => o._id === contact!._id);
        }
        if (mayFill && agentMemberId && (contact.phone || contact.whatsappNumber)) {
          mayFill = !(await agentFillHeld(ctx, agentMemberId, contact));
        }
      }
      if (mayFill && normalized?.ok) {
        await ctx.db.patch(contact._id, {
          ...(contact.whatsappNumber ? {} : { whatsappNumber: normalized.phone }),
          ...(contact.phone ? {} : { phone: normalized.phone }),
          updatedAt: Date.now(),
        });
      }
      return contact._id;
    }

    const now = Date.now();
    const searchText = buildSearchText({ ...args, phone });

    return await insertContact(ctx, {
      organizationId: args.organizationId,
      ...(scope.all || actorMemberId === undefined ? {} : { createdByMemberId: actorMemberId }),
      firstName: args.firstName,
      lastName: args.lastName,
      email: args.email,
      phone,
      ...(normalized?.ok ? { whatsappNumber: normalized.phone } : {}),
      company: args.company,
      tags: [],
      searchText: searchText || undefined,
      createdAt: now,
      updatedAt: now,
    }, "api");
  },
});

// ── Achar sem duplicar (frente N, P1-7) ───────────────────────────────────────────────────────

export type ContactMatch = { contact: Doc<"contacts">; matchedBy: ("phone" | "email")[] };

/**
 * Contatos da org que já têm este telefone (qualquer grafia/DDI: porta `lib/phone.ts` +
 * `findContactsByPhoneCandidates`, a mesma do ingest) ou este e-mail. O restrito só recebe os que ele
 * vê (contato de outra carteira não é confirmado nem pelo id). Mais antigo primeiro.
 */
export async function findContactMatches(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  scope: Awaited<ReturnType<typeof loadMemberScope>>,
  input: { phone?: string; email?: string }
): Promise<{ matches: ContactMatch[]; normalizedPhone: string | null }> {
  const byId = new Map<string, ContactMatch>();
  const add = (contact: Doc<"contacts">, how: "phone" | "email") => {
    if (contact.organizationId !== organizationId) return;
    const cur = byId.get(contact._id) ?? { contact, matchedBy: [] };
    if (!cur.matchedBy.includes(how)) cur.matchedBy.push(how);
    byId.set(contact._id, cur);
  };

  let normalizedPhone: string | null = null;
  const rawPhone = input.phone?.trim();
  if (rawPhone) {
    const normalized = normalizeCampaignPhone(rawPhone, resolveDefaultCountry((await ctx.db.get(organizationId))?.settings));
    if (normalized.ok) {
      normalizedPhone = normalized.phone;
      for (const c of await findContactsByPhoneCandidates(ctx as QueryCtx, organizationId, normalized.phone)) add(c, "phone");
    }
    // Contato legado gravado com o telefone CRU (antes da normalização).
    const exact = await ctx.db
      .query("contacts")
      .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", organizationId).eq("phone", rawPhone))
      .take(5);
    for (const c of exact) add(c, "phone");
  }
  const rawEmail = input.email?.trim();
  if (rawEmail) {
    const variants = [...new Set([rawEmail, rawEmail.toLowerCase()])];
    for (const email of variants) {
      const rows = await ctx.db
        .query("contacts")
        .withIndex("by_organization_and_email", (q) => q.eq("organizationId", organizationId).eq("email", email))
        .take(5);
      for (const c of rows) add(c, "email");
    }
  }

  const visible: ContactMatch[] = [];
  for (const match of byId.values()) {
    if (await canSeeContactDoc(ctx, scope, match.contact)) visible.push(match);
  }
  visible.sort((a, b) => a.contact._creationTime - b.contact._creationTime);
  return { matches: visible, normalizedPhone };
}

/** Linha enxuta de um contato achado (lookup e o 409 `duplicate`). */
export function contactMatchView(match: ContactMatch) {
  const c = match.contact;
  return {
    _id: c._id,
    firstName: c.firstName ?? null,
    lastName: c.lastName ?? null,
    email: c.email ?? null,
    phone: c.phone ?? null,
    whatsappNumber: c.whatsappNumber ?? null,
    company: c.company ?? null,
    relation: c.relation ?? null,
    matchedBy: match.matchedBy,
  };
}

const contactMatchViewValidator = v.object({
  _id: v.id("contacts"),
  firstName: v.union(v.string(), v.null()),
  lastName: v.union(v.string(), v.null()),
  email: v.union(v.string(), v.null()),
  phone: v.union(v.string(), v.null()),
  whatsappNumber: v.union(v.string(), v.null()),
  company: v.union(v.string(), v.null()),
  relation: v.union(contactRelationValidator, v.null()),
  matchedBy: v.array(v.union(v.literal("phone"), v.literal("email"))),
});

/** `GET /api/v1/contacts/lookup?phone=&email=`: acha antes de criar (qualquer grafia do telefone). */
export const internalLookupContacts = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
  },
  returns: v.object({
    contacts: v.array(contactMatchViewValidator),
    normalizedPhone: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    const { matches, normalizedPhone } = await findContactMatches(ctx, args.organizationId, scope, args);
    return { contacts: matches.slice(0, 20).map(contactMatchView), normalizedPhone };
  },
});

/** E-mail e telefone apontam para contatos DIFERENTES (`POST /leads/create` responde 409). */
export const AMBIGUOUS_CONTACT_CODE = "ambiguous_contact";

/**
 * `POST /api/v1/leads/create` com `contact` (frente N): UMA busca (`findContactMatches`: telefone por todas as
 * grafias de `lib/phone.ts`, e-mail sem diferenciar caixa) e a decisão na MESMA transação da criação.
 *  - o mesmo contato pelos dois → ele; só um dos dois casou → esse;
 *  - e-mail num contato e telefone em OUTRO → `ConvexError({ code: "ambiguous_contact", ... })`, nada é gravado;
 *  - nada casou → cria (e-mail em minúsculas, telefone normalizado).
 * Completa o telefone do contato achado só quando ele não tem e o número não é de nenhum outro contato da org.
 */
export const internalFindOrCreateLeadContact = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.id("teamMembers"),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    company: v.optional(v.string()),
    /** Chave de agente: não acrescenta um número diferente a um contato que uma pessoa atende. */
    agentKey: v.optional(v.boolean()),
    // `contacts: edit` nas permissões EFETIVAS da chave: sem ela reaproveita o contato achado SEM alterar e, se
    // precisaria criar, recusa (`CONTACT_EDIT_REQUIRED_CODE`, a rota responde 403). Ausente = pode (uso interno).
    canEditContacts: v.optional(v.boolean()),
  },
  returns: v.object({ contactId: v.id("contacts"), created: v.boolean() }),
  handler: async (ctx, { actorMemberId, canEditContacts, ...args }) => {
    const canEdit = canEditContacts !== false;
    const scope = await restActorScope(ctx, args.organizationId, actorMemberId);
    const email = args.email?.trim() || undefined;
    const rawPhone = args.phone?.trim() || undefined;
    const { matches, normalizedPhone } = await findContactMatches(ctx, args.organizationId, scope, {
      phone: rawPhone,
      email,
    });
    const both = matches.find((m) => m.matchedBy.includes("phone") && m.matchedBy.includes("email"));
    const byEmail = matches.find((m) => m.matchedBy.includes("email"));
    const byPhone = matches.find((m) => m.matchedBy.includes("phone"));
    if (!both && byEmail && byPhone) {
      throw new ConvexError({
        code: AMBIGUOUS_CONTACT_CODE,
        message:
          "The e-mail and the phone belong to different contacts. Send contactId to choose one (GET /api/v1/contacts/lookup lists both).",
        emailContactId: byEmail.contact._id,
        phoneContactId: byPhone.contact._id,
      });
    }
    const phone = normalizedPhone ?? rawPhone;
    const found = (both ?? byEmail ?? byPhone)?.contact ?? null;
    if (found) {
      // Completa o telefone de quem não tem, mas NUNCA com um número que já é de outro contato (de qualquer carteira).
      // Só com `contacts: edit`; completar é edição: auditoria, `contact.updated` e `searchText`.
      const sameNumber = !!phone && (await contactHasNumber(ctx, found, phone));
      if (
        canEdit &&
        phone &&
        (!found.phone || (normalizedPhone && !found.whatsappNumber)) &&
        (sameNumber ||
          !(args.agentKey && (found.phone || found.whatsappNumber) && (await agentFillHeld(ctx, actorMemberId, found))))
      ) {
        const owners = sameNumber
          ? []
          : normalizedPhone
          ? await findContactsByPhoneCandidates(ctx, args.organizationId, normalizedPhone)
          : await ctx.db
              .query("contacts")
              .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", args.organizationId).eq("phone", phone))
              .take(5);
        if (owners.every((o) => o._id === found._id)) {
          const changes: { phone?: string; whatsappNumber?: string } = {
            ...(found.phone ? {} : { phone }),
            ...(normalizedPhone && !found.whatsappNumber ? { whatsappNumber: normalizedPhone } : {}),
          };
          const now = Date.now();
          const searchText = buildSearchText({ ...found, ...changes });
          await ctx.db.patch(found._id, { ...changes, searchText: searchText || undefined, updatedAt: now });
          const actor = await ctx.db.get(actorMemberId);
          const before = Object.fromEntries(Object.keys(changes).map((k) => [k, (found as Record<string, unknown>)[k] ?? null]));
          await ctx.db.insert("auditLogs", {
            organizationId: args.organizationId,
            entityType: "contact",
            entityId: found._id,
            action: "update",
            actorId: actorMemberId,
            actorType: actor?.type === "ai" ? "ai" : "human",
            changes: { before, after: changes },
            metadata: { via: "api", source: "leads/create" },
            description: "Telefone do contato completado ao criar um lead pela API",
            severity: "low",
            createdAt: now,
          });
          await emitContactFieldsUpdated(ctx, {
            organizationId: args.organizationId,
            contactId: found._id,
            changedFields: Object.keys(changes),
            source: "api",
          });
        }
      }
      return { contactId: found._id, created: false };
    }
    if (!canEdit) {
      throw new ConvexError({
        code: CONTACT_EDIT_REQUIRED_CODE,
        message:
          "Nenhum contato com este telefone ou e-mail, e esta chave de API não pode criar contatos (falta a permissão contacts: edit). Envie contactId de um contato existente ou peça a um administrador para dar essa permissão à chave.",
      });
    }

    const now = Date.now();
    const lowerEmail = email?.toLowerCase();
    const searchText = buildSearchText({ ...args, email: lowerEmail, phone });
    // Porta de criação (frente M): grava e emite `contact.created` (source api).
    const contactId = await insertContact(ctx, {
      organizationId: args.organizationId,
      ...(scope.all ? {} : { createdByMemberId: actorMemberId }),
      firstName: args.firstName,
      lastName: args.lastName,
      email: lowerEmail,
      phone,
      ...(normalizedPhone ? { whatsappNumber: normalizedPhone } : {}),
      company: args.company,
      tags: [],
      searchText: searchText || undefined,
      createdAt: now,
      updatedAt: now,
    }, "api");
    return { contactId, created: true };
  },
});

/** `POST /leads/create` com `contact` que precisaria CRIAR um contato numa chave sem `contacts: edit` (403). */
export const CONTACT_EDIT_REQUIRED_CODE = "contact_edit_required";

/** Prefixo do erro de duplicado de `internalCreateContact` (a rota responde 409 `code: "duplicate"`). */
export const DUPLICATE_CONTACT_CODE = "duplicate";

export const internalCreateContact = internalMutation({
  args: {
    // Frente N (REST `contacts/create`): telefone (e WhatsApp) normalizado pela porta `lib/phone.ts`, como o
    // ingest grava; sem isso o número cru não casava com a resposta do cliente. Ausente = grava como veio.
    normalizePhone: v.optional(v.boolean()),
    // Frente N: recusa quando já existe contato visível com o mesmo telefone/e-mail
    // (`ConvexError({ code: "duplicate", contactId, matchedBy })`). Ausente = cria sempre (como antes).
    failOnDuplicate: v.optional(v.boolean()),
    organizationId: v.id("organizations"),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    company: v.optional(v.string()),
    title: v.optional(v.string()),
    whatsappNumber: v.optional(v.string()),
    telegramUsername: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    teamMemberId: v.id("teamMembers"),
    // Tradução automática (F1): idioma preferido (código do catálogo).
    preferredLanguage: v.optional(v.string()),
    // Criação automática do sistema (ex.: formulário público): audita como "system".
    auditAsSystem: v.optional(v.boolean()),
    // Registro da org interna do HNBCRM (`lib/hnbcrmLeads.ts`): sem webhook (`contact.created`), por contrato.
    noWebhook: v.optional(v.boolean()),
    ...enrichmentArgFields,
  },
  returns: v.id("contacts"),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");
    // Guarda de org: o ator tem de pertencer à org informada
    if (teamMember.organizationId !== args.organizationId) {
      throw new Error("Membro não pertence a esta organização");
    }

    // Carteira por responsável: o restrito carimba o criador (põe o contato na carteira dele), como `createContact`.
    const scope = await loadMemberScope(ctx, teamMember);
    const photoFile = args.photoFileId ? await ctx.db.get(args.photoFileId) : undefined;
    if (args.photoFileId) args = { ...args, photoFileId: await takePhotoFile(ctx, teamMember, photoFile ?? null, args.photoFileId, "contact_photo") };

    if (args.normalizePhone) {
      const country = resolveDefaultCountry((await ctx.db.get(args.organizationId))?.settings);
      const norm = (raw: string | undefined) => {
        if (!raw?.trim()) return raw;
        const n = normalizeCampaignPhone(raw, country);
        return n.ok ? n.phone : raw;
      };
      args = { ...args, phone: norm(args.phone), whatsappNumber: norm(args.whatsappNumber) };
    }
    if (args.failOnDuplicate && (args.phone || args.email || args.whatsappNumber)) {
      // Mesma transação da criação: duas chamadas simultâneas não passam as duas.
      const found = await findContactMatches(ctx, args.organizationId, scope, { phone: args.phone, email: args.email });
      const byWhatsapp =
        args.whatsappNumber && args.whatsappNumber !== args.phone
          ? (await findContactMatches(ctx, args.organizationId, scope, { phone: args.whatsappNumber })).matches
          : [];
      const first = found.matches[0] ?? byWhatsapp[0];
      if (first) {
        throw new ConvexError({
          code: DUPLICATE_CONTACT_CODE,
          message:
            "Já existe um contato com este telefone ou e-mail. Use o contactId devolvido, ou repita com allowDuplicate: true para criar outro mesmo assim.",
          contactId: first.contact._id,
          matchedBy: first.matchedBy,
        });
      }
    }

    const now = Date.now();
    const searchText = buildSearchText(args);
    const preferredLanguage =
      args.preferredLanguage !== undefined ? parsePreferredLanguage(args.preferredLanguage) : undefined;

    const contactId = await insertContact(ctx, {
      organizationId: args.organizationId,
      ...(scope.all ? {} : { createdByMemberId: teamMember._id }),
      firstName: args.firstName,
      lastName: args.lastName,
      email: args.email,
      phone: args.phone,
      company: args.company,
      title: args.title,
      whatsappNumber: args.whatsappNumber,
      telegramUsername: args.telegramUsername,
      tags: args.tags || [],
      searchText: searchText || undefined,
      photoFileId: args.photoFileId,
      ...(args.photoFileId
        ? await manualAvatarFields(ctx, { organizationId: args.organizationId, photoFileId: args.photoFileId, photoFile })
        : {}),
      bio: args.bio,
      linkedinUrl: args.linkedinUrl,
      instagramUrl: args.instagramUrl,
      facebookUrl: args.facebookUrl,
      twitterUrl: args.twitterUrl,
      city: args.city,
      state: args.state,
      country: args.country,
      industry: args.industry,
      companySize: args.companySize,
      cnpj: args.cnpj,
      companyWebsite: args.companyWebsite,
      preferredContactTime: args.preferredContactTime,
      deviceType: args.deviceType,
      utmSource: args.utmSource,
      acquisitionChannel: args.acquisitionChannel,
      instagramFollowers: args.instagramFollowers,
      linkedinConnections: args.linkedinConnections,
      socialInfluenceScore: args.socialInfluenceScore,
      customFields: args.customFields,
      ...(preferredLanguage ? { preferredLanguage, languageSource: "manual" as const } : {}),
      createdAt: now,
      updatedAt: now,
    }, "api", { emit: args.noWebhook !== true });

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "contact",
      entityId: contactId,
      action: "create",
      actorId: teamMember._id,
      actorType: args.auditAsSystem ? "system" : teamMember.type === "ai" ? "ai" : "human",
      metadata: {
        name: `${args.firstName || ""} ${args.lastName || ""}`.trim(),
        email: args.email,
      },
      description: buildAuditDescription({ action: "create", entityType: "contact", metadata: { name: `${args.firstName || ""} ${args.lastName || ""}`.trim(), email: args.email } }),
      severity: "low",
      createdAt: now,
    });

    return contactId;
  },
});

export const internalUpdateContact = internalMutation({
  args: {
    contactId: v.id("contacts"),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    company: v.optional(v.string()),
    title: v.optional(v.string()),
    whatsappNumber: v.optional(v.string()),
    telegramUsername: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    teamMemberId: v.id("teamMembers"),
    // REST: `actsAs` da chave (agente não muda o número de um cliente atendido).
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
    // Tradução automática (F1): idioma preferido (código do catálogo); "" limpa.
    preferredLanguage: v.optional(v.string()),
    // PR1: tipo de contato (REST/MCP). `null` limpa. Só ator humano; passa pela
    // porta única `setContactRelationCore` (source "api").
    relation: v.optional(v.union(contactRelationValidator, v.null())),
    ...enrichmentArgFields,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new Error("Contact not found");
    // Guarda de org: o ator tem de pertencer à org do contato
    if (teamMember.organizationId !== contact.organizationId) {
      throw new Error("Membro não pertence à organização do contato");
    }
    // Carteira por responsável: fora dela = o mesmo erro de contato inexistente.
    const scope = await loadMemberScope(ctx, teamMember);
    if (!(await canSeeContactDoc(ctx, scope, contact))) throw new Error("Contact not found");
    if (args.photoFileId !== undefined && args.photoFileId !== contact.photoFileId) {
      await assertPhotoFileInScope(ctx, teamMember, args.photoFileId);
    }
    // Tipo de contato ANTES de qualquer escrita: chave de membro IA é recusada inteira.
    if (args.relation !== undefined) assertHumanRelationActor(teamMember);
    // Tipo do contato arquiva/restaura TODOS os leads dele: o restrito só quando todos são da carteira (como `setContactRelation`).
    if (args.relation !== undefined && args.relation !== (contact.relation ?? null)) {
      if (!(await contactWhollyInScope(ctx, scope, contact))) throw new ConvexError(CONTACT_SHARED_ERROR);
    }

    await assertAgentMayChangeContactNumber(ctx, {
      contact,
      next: { phone: args.phone, whatsappNumber: args.whatsappNumber },
      member: teamMember,
      apiKeyActsAs: args.apiKeyActsAs,
    });

    const now = Date.now();
    const { preferredLanguage, relation, apiKeyActsAs: _actsAs, ...rest } = args;
    const { changes, before } = diffChanges(rest, contact);
    applyPreferredLanguageChange(changes, before, contact, preferredLanguage);
    if (relation !== undefined && relation !== (contact.relation ?? null)) {
      await setContactRelationCore(ctx, { contact, relation, actor: teamMember, source: "api" });
    }
    if (Object.keys(changes).length === 0) return null;

    const merged = { ...contact, ...changes };
    const searchText = buildSearchText(merged);

    await ctx.db.patch(args.contactId, {
      ...changes,
      // Número de OUTRA pessoa: a foto do WhatsApp guardada era do número antigo.
      ...(await avatarFieldsOnNumberChange(ctx, contact, changes)),
      // Foto manual mudou: `avatarUrl` (o que a lista mostra) acompanha.
      ...("photoFileId" in changes
        ? await manualAvatarFields(ctx, {
            organizationId: contact.organizationId,
            contactId: contact._id,
            photoFileId: changes.photoFileId,
          })
        : {}),
      searchText: searchText || undefined,
      // Número novo = nova pergunta ao WhatsApp (lib/whatsappCheck).
      ...numberEditClears(contact, changes),
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: args.contactId,
      action: "update",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      changes: { before, after: changes },
      description: buildAuditDescription({ action: "update", entityType: "contact", changes: { before, after: changes } }),
      severity: "low",
      createdAt: now,
    });
    await emitContactFieldsUpdated(ctx, {
      organizationId: contact.organizationId,
      contactId: args.contactId,
      changedFields: Object.keys(changes),
      source: "api",
    });

    return null;
  },
});

// Enrichment mutation for AI agents
export const enrichContact = internalMutation({
  args: {
    contactId: v.id("contacts"),
    fields: v.record(v.string(), v.any()),
    source: v.string(),
    confidence: v.optional(v.number()),
    teamMemberId: v.id("teamMembers"),
    apiKeyActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new Error("Contact not found");
    // Guarda de org: o ator tem de pertencer à org do contato
    if (teamMember.organizationId !== contact.organizationId) {
      throw new Error("Membro não pertence à organização do contato");
    }
    // Carteira por responsável: fora dela = o mesmo erro de contato inexistente.
    const scope = await loadMemberScope(ctx, teamMember);
    if (!(await canSeeContactDoc(ctx, scope, contact))) throw new Error("Contact not found");

    const now = Date.now();
    const before: Record<string, any> = {};
    const after: Record<string, any> = {};
    // `fields` é livre (REST/MCP): sistema, derivados e a foto não passam por aqui.
    const { fields: safeFields } = sanitizeEnrichFields(args.fields);
    await assertAgentMayChangeContactNumber(ctx, {
      contact,
      next: safeFields,
      member: teamMember,
      apiKeyActsAs: args.apiKeyActsAs,
    });

    // Build enrichmentMeta entries for each field
    const existingMeta = contact.enrichmentMeta || {};
    const newMeta: Record<string, { source: string; updatedAt: number; confidence?: number }> = { ...existingMeta };

    for (const [key, value] of Object.entries(safeFields)) {
      before[key] = (contact as any)[key];
      after[key] = value;
      newMeta[key] = {
        source: args.source,
        updatedAt: now,
        confidence: args.confidence,
      };
    }

    const merged = { ...contact, ...safeFields };
    const searchText = buildSearchText(merged);

    await ctx.db.patch(args.contactId, {
      ...safeFields,
      ...(await avatarFieldsOnNumberChange(ctx, contact, safeFields)),
      enrichmentMeta: newMeta,
      searchText: searchText || undefined,
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: args.contactId,
      action: "update",
      actorId: teamMember._id,
      actorType: teamMember.type === "ai" ? "ai" : "human",
      changes: { before, after },
      metadata: { enrichmentSource: args.source, confidence: args.confidence },
      description: buildAuditDescription({ action: "update", entityType: "contact", metadata: { enrichmentSource: args.source, confidence: args.confidence }, changes: { before, after } }),
      severity: "low",
      createdAt: now,
    });
    await emitContactFieldsUpdated(ctx, {
      organizationId: contact.organizationId,
      contactId: args.contactId,
      changedFields: Object.keys(safeFields),
      source: "enrichment",
    });

    return null;
  },
});

// Update contact photo
export const updateContactPhoto = mutation({
  args: {
    contactId: v.id("contacts"),
    photoFileId: v.optional(v.id("files")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) throw new Error("Contact not found");

    const userMember = await requireAuth(ctx, contact.organizationId);
    if (!(await canAccessContact(ctx, userMember, contact))) throw new Error("Contact not found");
    const now = Date.now();

    let photoFileId = args.photoFileId;
    let photoFile: Doc<"files"> | undefined;
    if (args.photoFileId) {
      const next = await ctx.db.get(args.photoFileId);
      if (!next || next.organizationId !== contact.organizationId) throw new Error("File not found");
      if (args.photoFileId !== contact.photoFileId) photoFileId = await takePhotoFile(ctx, userMember, next, next._id, "contact_photo");
      photoFile = next;
    }

    // Foto manual antiga: pela porta de exclusão (o blob só cai sem outra referência).
    if (contact.photoFileId && contact.photoFileId !== args.photoFileId) {
      const oldFile = await ctx.db.get(contact.photoFileId);
      if (oldFile && oldFile.organizationId === contact.organizationId) {
        await deleteBlobIfUnreferenced(ctx, oldFile);
        await deleteFileRow(ctx, oldFile);
      }
    }

    // A manual vence; ao remover, cai para a foto do WhatsApp guardada (ou nada).
    await ctx.db.patch(args.contactId, {
      photoFileId,
      ...(await manualAvatarFields(ctx, {
        organizationId: contact.organizationId,
        contactId: contact._id,
        photoFileId,
        photoFile,
      })),
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: args.contactId,
      action: "update",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        before: { photoFileId: contact.photoFileId },
        after: { photoFileId },
      },
      description: buildAuditDescription({
        action: "update",
        entityType: "contact",
        metadata: { name: `${contact.firstName || ""} ${contact.lastName || ""}`.trim() },
        changes: { before: { photoFileId: contact.photoFileId }, after: { photoFileId } },
      }),
      severity: "low",
      createdAt: now,
    });

    return null;
  },
});

// Internal query for enrichment gaps (guarda de org: cross-tenant = inexistente)
export const internalGetContactEnrichmentGaps = internalQuery({
  args: {
    contactId: v.id("contacts"),
    organizationId: v.id("organizations"),
    // Carteira por responsável: membro da API key. Fora da carteira = `null`.
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact || contact.organizationId !== args.organizationId) return null;
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!(await canSeeContactDoc(ctx, scope, contact))) return null;

    const allFields = [
      "firstName", "lastName", "email", "phone", "company", "title",
      "whatsappNumber", "telegramUsername", "bio",
      "linkedinUrl", "instagramUrl", "facebookUrl", "twitterUrl",
      "city", "state", "country",
      "industry", "companySize", "cnpj", "companyWebsite",
      "preferredContactTime", "deviceType", "utmSource", "acquisitionChannel",
      "instagramFollowers", "linkedinConnections", "socialInfluenceScore",
    ];

    const missingFields = allFields.filter((f) => {
      const val = (contact as any)[f];
      return val === undefined || val === null || val === "";
    });

    return { ...contact, missingFields };
  },
});

export const internalSearchContacts = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    searchText: v.string(),
    limit: v.optional(v.number()),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const limit = args.limit ?? 20;
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (scope.all) return await searchContactsByText(ctx, args.organizationId, args.searchText, limit);
    // Restrito (mesmo recall de `searchContacts`): lê até 5× (teto 100) e fica com os da carteira.
    const candidates = await searchContactsByText(
      ctx,
      args.organizationId,
      args.searchText,
      Math.max(limit, Math.min(limit * 5, 100)),
    );
    const out: Doc<"contacts">[] = [];
    for (const c of candidates) {
      if (out.length >= limit) break;
      if (await canSeeContactDoc(ctx, scope, c)) out.push(c);
    }
    return out;
  },
});


// Ops (T08): REPORTA contatos da mesma org cujo telefone/whatsappNumber se
// cruzam em qualquer grafia do 9º dígito (números BR de 12/13 dígitos). Só
// leitura — nada de merge (decisão humana). `dryRun` existe só pela convenção.
//   npx convex run contacts:internalReportPhoneDuplicates '{}'
// repetindo com `cursor` enquanto `isDone` for false. O mesmo grupo pode
// reaparecer em outra página: deduplique por `key`.
export const internalReportPhoneDuplicates = internalQuery({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    scanned: v.number(),
    groups: v.array(
      v.object({
        organizationId: v.id("organizations"),
        phones: v.array(v.string()),
        contactIds: v.array(v.id("contacts")),
        // ids ordenados e unidos por "|": o consumidor deduplica entre páginas.
        key: v.string(),
      })
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.max(1, Math.min(args.pageSize ?? 200, 200));
    const paginationOpts = { numItems, cursor: args.cursor ?? null };
    const orgId = args.organizationId;
    const page = orgId
      ? await ctx.db
          .query("contacts")
          .withIndex("by_organization", (q) => q.eq("organizationId", orgId))
          .paginate(paginationOpts)
      : await ctx.db.query("contacts").paginate(paginationOpts);

    const seen = new Set<string>();
    const groups: {
      organizationId: Id<"organizations">;
      phones: string[];
      contactIds: Id<"contacts">[];
      key: string;
    }[] = [];
    for (const contact of page.page) {
      const digits = new Set<string>();
      for (const raw of [contact.phone, contact.whatsappNumber]) {
        const d = (raw ?? "").replace(/\D+/g, "");
        if (d) digits.add(d);
      }
      for (const d of digits) {
        const matches = await findContactsByPhoneCandidates(ctx, contact.organizationId, d);
        if (matches.length < 2) continue;
        const ids = matches.map((m) => m._id);
        const key = [...ids].sort().join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        const phones = new Set<string>();
        for (const m of matches) {
          for (const raw of [m.phone, m.whatsappNumber]) {
            const x = (raw ?? "").replace(/\D+/g, "");
            if (x) phones.add(x);
          }
        }
        groups.push({ organizationId: contact.organizationId, phones: [...phones], contactIds: ids, key });
      }
    }
    return {
      scanned: page.page.length,
      groups,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});
