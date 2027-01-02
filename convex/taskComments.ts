import { v } from "convex/values";
import { query, mutation, internalQuery, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireAuth } from "./lib/auth";
import { assertTaskAccess, canAccessTask, canSeeTaskDoc } from "./lib/memberScopeDb";
import { restActorScope } from "./lib/memberScopeRest";
import { assertCanWriteCategory } from "./lib/recordAccess";
import { permissionsValidator } from "./schema";
import { seesNoTasks, type Permissions } from "./lib/permissions";
import { batchGet } from "./lib/batchGet";
import { apiMemberCards, colleagueCards } from "./lib/memberView";
import { parseCursor, buildCursorFromCreatedAt, paginateResults } from "./lib/cursor";
// Núcleo único do comentário (insert + activity + webhook + menções). Mora em
// lib/ porque o follow-up da IA também comenta na tarefa que concluiu.
import { addTaskCommentCore } from "./lib/taskOps";

/**
 * Carteira: autor que perdeu a tarefa da carteira (lead reatribuído) não mexe mais no comentário.
 * Tarefa apagada: o comentário é órfão e o autor ainda pode limpá-lo (regra de autor já vale).
 */
async function assertCommentTaskAccess(ctx: MutationCtx, member: Doc<"teamMembers">, comment: Doc<"taskComments">): Promise<void> {
  const task = await ctx.db.get(comment.taskId);
  if (task) await assertTaskAccess(ctx, member, task);
}

/** Comentário de tarefa fora da carteira = o mesmo erro de comentário inexistente (não confirma o id). */
async function assertCommentVisible(ctx: MutationCtx, member: Doc<"teamMembers">, comment: Doc<"taskComments">): Promise<void> {
  const task = await ctx.db.get(comment.taskId);
  if (task && !(await canAccessTask(ctx, member, task))) throw new Error("Comment not found");
}

// Get comments for a task
export const getComments = query({
  args: { taskId: v.id("tasks") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return [];

    const userMember = await requireAuth(ctx, task.organizationId);
    if (seesNoTasks(userMember)) return [];
    // Carteira: comentários de tarefa invisível = mesma resposta de tarefa inexistente.
    if (!(await canAccessTask(ctx, userMember, task))) return [];

    const comments = await ctx.db
      .query("taskComments")
      .withIndex("by_task_and_created", (q) => q.eq("taskId", args.taskId))
      .take(500);

    const authorMap = colleagueCards(await batchGet(ctx.db, comments.map(c => c.authorId)));

    return comments.map(comment => ({
      ...comment,
      author: authorMap.get(comment.authorId) ?? null,
    }));
  },
});

// Add comment
export const addComment = mutation({
  args: {
    taskId: v.id("tasks"),
    content: v.string(),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
  },
  returns: v.id("taskComments"),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) throw new Error("Task not found");

    const userMember = await requireAuth(ctx, task.organizationId);
    await assertTaskAccess(ctx, userMember, task);
    // P0-3: comentar é escrita em tarefas (`tasks: edit_own`).
    assertCanWriteCategory({ member: userMember, category: "tasks" });

    // Núcleo único: insert + activity + webhook + menções (in-app e e-mail).
    return await addTaskCommentCore(ctx, {
      task,
      author: userMember,
      content: args.content,
      mentionedUserIds: args.mentionedUserIds,
    });
  },
});

// Update comment (author only)
export const updateComment = mutation({
  args: {
    commentId: v.id("taskComments"),
    content: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    const userMember = await requireAuth(ctx, comment.organizationId);

    if (comment.authorId !== userMember._id) {
      // Carteira: comentário de tarefa oculta responde como inexistente (antes do erro de autoria).
      await assertCommentVisible(ctx, userMember, comment);
      throw new Error("Only the author can edit this comment");
    }
    await assertCommentTaskAccess(ctx, userMember, comment);

    await ctx.db.patch(args.commentId, {
      content: args.content,
      updatedAt: Date.now(),
    });

    return null;
  },
});

// Delete comment (author or admin)
export const deleteComment = mutation({
  args: { commentId: v.id("taskComments") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    const userMember = await requireAuth(ctx, comment.organizationId);

    if (comment.authorId !== userMember._id && userMember.role !== "admin") {
      await assertCommentVisible(ctx, userMember, comment);
      throw new Error("Only the author or an admin can delete this comment");
    }
    await assertCommentTaskAccess(ctx, userMember, comment);

    await ctx.db.delete(args.commentId);

    return null;
  },
});

// ===== Internal Functions (for HTTP API) =====

// Internal: Add comment
export const internalAddComment = internalMutation({
  args: {
    taskId: v.id("tasks"),
    content: v.string(),
    isInternal: v.optional(v.boolean()),
    mentionedUserIds: v.optional(v.array(v.id("teamMembers"))),
    teamMemberId: v.id("teamMembers"),
    /** REST: permissões EFETIVAS da chave. Ausente = as do membro. */
    actorPermissions: v.optional(permissionsValidator),
  },
  returns: v.id("taskComments"),
  handler: async (ctx, args) => {
    const teamMember = await ctx.db.get(args.teamMemberId);
    if (!teamMember) throw new Error("Team member not found");

    // O id da task vem cru do cliente da API: tem que ser da org de quem age
    const task = await ctx.db.get(args.taskId);
    if (!task || task.organizationId !== teamMember.organizationId) {
      throw new Error("Task not found");
    }
    // Carteira por responsável: tarefa fora dela = o mesmo "Task not found" da inexistente.
    await assertTaskAccess(ctx, teamMember, task);
    assertCanWriteCategory({ member: teamMember, permissions: args.actorPermissions as Permissions | undefined, category: "tasks" });

    return await addTaskCommentCore(ctx, {
      task,
      author: teamMember,
      content: args.content,
      mentionedUserIds: args.mentionedUserIds,
    });
  },
});

// Internal: Get comments (with cursor pagination)
export const internalGetComments = internalQuery({
  args: {
    taskId: v.id("tasks"),
    // Org da API key autenticada — sem isso uma key da Org A leria comentários da Org B
    organizationId: v.id("organizations"),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    // Carteira por responsável: membro da API key. Ausente (sistema) = sem escopo.
    actorMemberId: v.optional(v.id("teamMembers")),
    // REST: chave com `team: view` recebe também o e-mail da pessoa embutida (`lib/memberView.ts`).
    withMemberEmail: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.organizationId !== args.organizationId) {
      return { comments: [], nextCursor: null, hasMore: false };
    }
    // Tarefa fora da carteira = a mesma página vazia da tarefa inexistente.
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!(await canSeeTaskDoc(ctx, scope, task))) {
      return { comments: [], nextCursor: null, hasMore: false };
    }
    const limit = Math.min(args.limit ?? 200, 500);
    const cursor = parseCursor(args.cursor);

    const rawComments = await ctx.db
      .query("taskComments")
      .withIndex("by_task_and_created", (q) => q.eq("taskId", args.taskId))
      .order("desc")
      .take(limit + 1 + (cursor ? limit * 3 : 0));

    let filtered = rawComments;
    if (cursor) {
      filtered = rawComments.filter(
        (c) =>
          c.createdAt < cursor.ts ||
          (c.createdAt === cursor.ts && c._id < cursor.id)
      );
    }

    const { items: comments, nextCursor, hasMore } = paginateResults(
      filtered, limit, buildCursorFromCreatedAt
    );

    const authorMap = apiMemberCards(await batchGet(ctx.db, comments.map(c => c.authorId)), args.withMemberEmail);

    const commentsWithAuthors = comments.map(comment => ({
      ...comment,
      author: authorMap.get(comment.authorId) ?? null,
    }));

    return { comments: commentsWithAuthors, nextCursor, hasMore };
  },
});
