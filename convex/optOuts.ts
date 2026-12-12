/**
 * Lista de supressão org-wide (opt-out). Quem está aqui NUNCA recebe campanha.
 * Entradas nascem de palavra-chave inbound (SAIR/PARAR…), erro 131050 da Meta,
 * botão manual no contato ou importação. Remover exige `campaigns:full`.
 */
import { v, type ObjectType } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { query, mutation, QueryCtx, MutationCtx } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";
import { canAccessContact, canSeeContactDoc, canSeeContactId, loadMemberScope } from "./lib/memberScopeDb";
import type { MemberScope } from "./lib/memberScope";
import { findContactsByPhoneCandidates } from "./lib/inboundRouting";
import {
  authorizeCampaigns,
  resolveActorMember,
  memberHasAny,
  viaMeta,
  type InternalActorArgs,
} from "./lib/campaignAuth";
import { normalizeCampaignPhone } from "./lib/phone";
import { resolveDefaultCountry } from "./lib/orgPhone";
import { maskPiiValue } from "./lib/webhookEvents";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { assertHumanActor } from "./lib/agentActor";

/** DDI padrão da org (telefone digitado/gravado sem código de país). */
async function orgDefaultCountry(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">): Promise<string> {
  const org = await ctx.db.get(organizationId);
  return resolveDefaultCountry(org?.settings);
}

/**
 * Carteira por responsável: o telefone é de um contato que EXISTE e o membro restrito não vê?
 * (Telefone sem contato nenhum não conta: é um número que ele pode estar digitando.)
 */
async function phoneBelongsToHiddenContact(
  ctx: QueryCtx | MutationCtx,
  scope: MemberScope,
  organizationId: Id<"organizations">,
  phone: string
): Promise<boolean> {
  if (scope.all) return false;
  const contacts = await findContactsByPhoneCandidates(ctx, organizationId, phone);
  if (contacts.length === 0) return false;
  for (const c of contacts) if (await canSeeContactDoc(ctx, scope, c)) return false;
  return true;
}

export const listOptOutsArgs = {
    organizationId: v.id("organizations"),
    paginationOpts: paginationOptsValidator,
    search: v.optional(v.string()),
  };
export type ListOptOutsArgs = ObjectType<typeof listOptOutsArgs> & InternalActorArgs;
export async function listOptOutsHandler(ctx: QueryCtx, args: ListOptOutsArgs) {
    const member = await authorizeCampaigns(ctx, args.organizationId, "view", args.actorMemberId);
    // Carteira: o restrito só vê a supressão de contato da carteira dele (ou que ele mesmo criou);
    // linha sem contato e de outro autor fica de fora (fail-closed). Quem vê tudo: sem leitura a mais.
    const scope = await loadMemberScope(ctx, member);
    const visibleRows = async <R extends { contactId?: Id<"contacts">; createdBy?: Id<"teamMembers"> }>(rows: R[]): Promise<R[]> => {
      if (scope.all) return rows;
      const verdicts = await Promise.all(
        rows.map(async (r) =>
          r.createdBy !== undefined && r.createdBy === scope.memberId
            ? true
            : r.contactId
              ? await canSeeContactId(ctx, scope, r.contactId)
              : false
        )
      );
      return rows.filter((_, i) => verdicts[i]);
    };
    const search = args.search?.replace(/\D+/g, "");
    if (search) {
      const rows = await ctx.db
        .query("optOuts")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .take(2000);
      const matched = rows.filter((r) => r.phone.includes(search));
      const page = (await visibleRows(matched)).slice(0, args.paginationOpts.numItems);
      return { page, isDone: true, continueCursor: "" };
    }
    const result = await ctx.db
      .query("optOuts")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .order("desc")
      .paginate(args.paginationOpts);
    if (scope.all) return result;
    return { ...result, page: await visibleRows(result.page) };
  }
export const listOptOuts = query({
  args: listOptOutsArgs,
  returns: v.any(),
  handler: listOptOutsHandler,
});

export const isPhoneOptedOut = query({
  args: { organizationId: v.id("organizations"), phone: v.string() },
  returns: v.union(
    v.null(),
    v.object({ _id: v.id("optOuts"), source: v.string(), createdAt: v.number(), reason: v.optional(v.string()) })
  ),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "campaigns", "view");
    const n = normalizeCampaignPhone(args.phone, await orgDefaultCountry(ctx, args.organizationId));
    if (!n.ok) return null;
    // Carteira: telefone de contato fora da carteira = o mesmo `null` de "não está na supressão".
    // Telefone sem contato nenhum (o membro está digitando um número) responde a verdade.
    if (await phoneBelongsToHiddenContact(ctx, await loadMemberScope(ctx, member), args.organizationId, n.phone)) return null;
    const row = await ctx.db
      .query("optOuts")
      .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", args.organizationId).eq("phone", n.phone))
      .first();
    return row ? { _id: row._id, source: row.source, createdAt: row.createdAt, reason: row.reason } : null;
  },
});

/** Contato: está na supressão? (usado pela ficha do contato; gate contacts:view) */
export const isContactOptedOut = query({
  args: { contactId: v.id("contacts") },
  returns: v.union(v.null(), v.object({ _id: v.id("optOuts"), source: v.string(), createdAt: v.number() })),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.contactId);
    if (!contact) return null;
    const member = await requirePermission(ctx, contact.organizationId, "contacts", "view");
    // Carteira por responsável: contato fora da carteira = o mesmo `null` de um contato inexistente
    // (também é o valor de "não está na supressão"; nada do contato do colega é confirmado).
    if (!(await canAccessContact(ctx, member, contact))) return null;
    const raw = contact.whatsappNumber ?? contact.phone;
    if (!raw) return null;
    const n = normalizeCampaignPhone(raw, await orgDefaultCountry(ctx, contact.organizationId));
    if (!n.ok) return null;
    const row = await ctx.db
      .query("optOuts")
      .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", contact.organizationId).eq("phone", n.phone))
      .first();
    return row ? { _id: row._id, source: row.source, createdAt: row.createdAt } : null;
  },
});

export const addOptOutArgs = {
    organizationId: v.id("organizations"),
    phone: v.optional(v.string()),
    contactId: v.optional(v.id("contacts")),
    reason: v.optional(v.string()),
  };
export type AddOptOutArgs = ObjectType<typeof addOptOutArgs> & InternalActorArgs;
export async function addOptOutHandler(ctx: MutationCtx, args: AddOptOutArgs) {
    // campaigns:manage OU contacts:edit (o botão fica na ficha do contato)
    const member = await resolveActorMember(ctx, args.organizationId, args.actorMemberId);
    if (!memberHasAny(member, [{ category: "campaigns", level: "manage" }, { category: "contacts", level: "edit" }])) {
      throw new Error("Permissão insuficiente");
    }
    let phoneRaw = args.phone;
    let contactId: Id<"contacts"> | undefined = args.contactId;
    if (contactId) {
      const contact = await ctx.db.get(contactId);
      if (!contact || contact.organizationId !== args.organizationId) throw new Error("Contato não encontrado");
      // Carteira por responsável: contato fora da carteira = o mesmo erro de um inexistente (sem isso o
      // restrito suprimia o telefone do cliente do colega e lia, pela resposta, se ele já estava na lista).
      if (!(await canAccessContact(ctx, member, contact))) throw new Error("Contato não encontrado");
      phoneRaw = phoneRaw ?? contact.whatsappNumber ?? contact.phone;
    }
    if (!phoneRaw) throw new Error("Informe o telefone ou um contato com telefone");
    const n = normalizeCampaignPhone(phoneRaw, await orgDefaultCountry(ctx, args.organizationId));
    if (!n.ok) throw new Error("Telefone inválido");
    // Carteira: telefone de contato que existe e está fora da carteira = o mesmo erro de contato inexistente.
    if (await phoneBelongsToHiddenContact(ctx, await loadMemberScope(ctx, member), args.organizationId, n.phone)) {
      throw new Error("Contato não encontrado");
    }
    const existing = await ctx.db
      .query("optOuts")
      .withIndex("by_organization_and_phone", (q) => q.eq("organizationId", args.organizationId).eq("phone", n.phone))
      .first();
    if (existing) return existing._id;
    const now = Date.now();
    const id = await ctx.db.insert("optOuts", {
      organizationId: args.organizationId,
      phone: n.phone,
      source: "manual",
      contactId,
      reason: args.reason?.trim() || undefined,
      createdBy: member._id,
      createdAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "optOut",
      entityId: id,
      action: "create",
      actorId: member._id,
      actorType: "human",
      changes: { after: { phone: n.phone, contactId: contactId ?? null } },
      metadata: { campaign: true, optOut: true, ...viaMeta(args.via) },
      description: `Adicionou ${n.phone} à lista de supressão (não contatar)`,
      severity: "medium",
      createdAt: now,
    });
    await scheduleWebhookEvent(ctx, {
      organizationId: args.organizationId,
      event: "contact.opted_out",
      payload: { phone: n.phone, source: "manual", contactId, by: member._id },
    });
    return id;
  }
export const addOptOut = mutation({
  args: addOptOutArgs,
  returns: v.union(v.id("optOuts"), v.null()),
  handler: addOptOutHandler,
});

export const removeOptOutArgs = { optOutId: v.id("optOuts") };
export type RemoveOptOutArgs = ObjectType<typeof removeOptOutArgs> & InternalActorArgs;
export async function removeOptOutHandler(ctx: MutationCtx, args: RemoveOptOutArgs) {
    const row = await ctx.db.get(args.optOutId);
    if (!row) return null;
    const member = await authorizeCampaigns(ctx, row.organizationId, "full", args.actorMemberId);
    // Ato só de pessoa: quem pediu para não receber só sai da lista por decisão humana.
    assertHumanActor({ member, apiKey: { actsAs: args.apiKeyActsAs } }, "opt_out_remove");
    await ctx.db.delete(row._id);
    await ctx.db.insert("auditLogs", {
      organizationId: row.organizationId,
      entityType: "optOut",
      entityId: row._id,
      action: "delete",
      actorId: member._id,
      actorType: "human",
      changes: { before: { phone: row.phone, source: row.source, createdAt: row.createdAt } },
      metadata: { campaign: true, optOut: true, ...viaMeta(args.via) },
      description: `Removeu ${row.phone} da lista de supressão`,
      severity: "high",
      createdAt: Date.now(),
    });
    // O número pode voltar a receber mensagens. Sem o telefone (só os 4 últimos dígitos): o id do opt-out e o contato
    // bastam para reconciliar com o `contact.opted_out` que o integrador já recebeu.
    await scheduleWebhookEvent(ctx, {
      organizationId: row.organizationId,
      event: "contact.opted_in",
      payload: {
        optOutId: row._id,
        ...(row.contactId ? { contactId: row.contactId } : {}),
        source: row.source,
        by: member._id,
        phoneMasked: maskPiiValue(row.phone),
      },
    });
    return null;
  }
export const removeOptOut = mutation({
  args: removeOptOutArgs,
  returns: v.null(),
  handler: removeOptOutHandler,
});
