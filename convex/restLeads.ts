/**
 * `POST /api/v1/leads/create` (frente N, P1-1): criação INTERNA de lead pela REST/MCP. Ao contrário de
 * `POST /inbound/lead` (captura do site: boas-vindas, conversa, mensagem do formulário), aqui nada sai para o
 * cliente. Esta query só valida o destino ANTES de qualquer escrita (um 400 não deixa contato órfão): funil e
 * etapa da org (ids crus do corpo, normalizados aqui), origem da org.
 */
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

export const internalResolveLeadCreateTarget = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    boardId: v.string(),
    stageId: v.optional(v.string()),
    sourceId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ ok: v.literal(false), status: v.number(), error: v.string() }),
    v.object({
      ok: v.literal(true),
      boardId: v.id("boards"),
      stageId: v.optional(v.id("stages")),
      sourceId: v.optional(v.id("leadSources")),
    })
  ),
  handler: async (ctx, args) => {
    const boardId = ctx.db.normalizeId("boards", args.boardId);
    const board = boardId ? await ctx.db.get(boardId) : null;
    if (!board || board.organizationId !== args.organizationId) {
      return { ok: false as const, status: 404, error: "Board not found" };
    }
    let stageId: Id<"stages"> | undefined;
    if (args.stageId !== undefined && args.stageId !== "") {
      const id = ctx.db.normalizeId("stages", args.stageId);
      const stage = id ? await ctx.db.get(id) : null;
      if (!stage || stage.boardId !== board._id || stage.organizationId !== args.organizationId) {
        return { ok: false as const, status: 400, error: "Invalid value for stageId: not a stage of this board" };
      }
      stageId = stage._id;
    }
    let sourceId: Id<"leadSources"> | undefined;
    if (args.sourceId !== undefined && args.sourceId !== "") {
      const id = ctx.db.normalizeId("leadSources", args.sourceId);
      const source = id ? await ctx.db.get(id) : null;
      if (!source || source.organizationId !== args.organizationId) {
        return { ok: false as const, status: 400, error: "Invalid sourceId" };
      }
      sourceId = source._id;
    }
    return { ok: true as const, boardId: board._id, ...(stageId ? { stageId } : {}), ...(sourceId ? { sourceId } : {}) };
  },
});
