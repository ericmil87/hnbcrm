/**
 * O que a tela do Copiloto precisa saber das propostas (`pendingActions`) além da
 * lista das abertas: o estado real das que saíram dela e quantas esperam.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import { isActiveMemberOf, requireAuth } from "./lib/auth";
import { oneLine } from "./lib/pendingPreview";

/** A tela pergunta por poucos cartões de cada vez. */
const MAX_IDS = 20;
/** O selo mostra "9+". */
const MAX_COUNTED = 10;
/** As mais recentes da conversa; a tela mostra no máximo 200 mensagens. */
const MAX_THREAD_PROPOSALS = 200;
const TITLE_MAX = 200;

const statusValidator = v.union(v.literal("pending"), v.literal("executed"), v.literal("canceled"), v.literal("expired"));

/**
 * Estado das propostas de quem pede. Proposta de outra pessoa, de outra empresa
 * ou apagada não volta (sem dizer qual dos casos).
 */
export const outcomes = query({
  args: { organizationId: v.id("organizations"), ids: v.array(v.id("pendingActions")) },
  returns: v.array(
    v.object({
      _id: v.id("pendingActions"),
      status: statusValidator,
      executedAt: v.optional(v.number()),
    })
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const docs = await Promise.all([...new Set(args.ids)].slice(0, MAX_IDS).map((id) => ctx.db.get(id)));
    return docs.flatMap((p) =>
      p && p.organizationId === args.organizationId && p.requestedBy === member._id
        ? [{ _id: p._id, status: p.status, ...(p.executedAt !== undefined ? { executedAt: p.executedAt } : {}) }]
        : []
    );
  },
});

/** Quantas propostas abertas quem pede tem, até `MAX_COUNTED`. */
export const openCount = query({
  args: { organizationId: v.id("organizations") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const open = await ctx.db
      .query("pendingActions")
      .withIndex("by_organization_and_status_and_requestedBy", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "pending").eq("requestedBy", member._id)
      )
      .take(MAX_COUNTED);
    return open.length;
  },
});

/**
 * As propostas de uma conversa, para o registro permanente na tela. `null` pela
 * mesma regra de `copilot.getThreadMessages`. Lê por `by_thread` (e não pelas
 * mensagens `tool`, que são a parte pesada da conversa). `pending` com a validade
 * passada volta como está: query não usa `Date.now()`, a tela compara.
 */
export const threadProposals = query({
  args: { threadId: v.id("copilotThreads") },
  returns: v.union(
    v.null(),
    v.array(
      v.object({
        _id: v.id("pendingActions"),
        tool: v.string(),
        title: v.string(),
        status: statusValidator,
        createdAt: v.number(),
        expiresAt: v.number(),
        executedAt: v.optional(v.number()),
        resolvedAt: v.optional(v.number()),
        resultMessage: v.optional(v.string()),
      })
    )
  ),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);
    if (!thread) return null;
    if (!(await isActiveMemberOf(ctx, thread.organizationId))) return null;
    const member = await requireAuth(ctx, thread.organizationId);
    if (thread.memberId !== member._id) return null;

    const newestFirst = await ctx.db
      .query("pendingActions")
      .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
      .order("desc")
      .take(MAX_THREAD_PROPOSALS);
    return newestFirst
      .filter((p) => p.organizationId === thread.organizationId && p.requestedBy === member._id)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => ({
        _id: p._id,
        tool: p.tool,
        title: oneLine(p.preview.trim().split("\n")[0] ?? "", TITLE_MAX),
        status: p.status,
        createdAt: p.createdAt,
        expiresAt: p.expiresAt,
        executedAt: p.executedAt,
        resolvedAt: p.resolvedAt,
        resultMessage: p.resultMessage,
      }));
  },
});
