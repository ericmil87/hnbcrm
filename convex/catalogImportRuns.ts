/**
 * Rodadas de importação do catálogo e o desfazer.
 *
 * A tela abre uma rodada (`startRun`), passa o `runId` a cada lote que grava (`catalog.importProducts` e
 * `catalog.bulkUpdateProducts`) e fecha (`finishRun`). Cada produto criado ou alterado guarda o "antes"
 * em `catalogImportChanges`. `undoRun` devolve cada produto ao que era, em lotes, e só mexe no que
 * ninguém editou depois (`updatedAt` igual ao que a importação deixou). Nunca exclui produto que existia.
 * Quem pode: quem importa (`assertCanImportCatalog`), nas rodadas que vê (`seesRun`: fora da gestão, só as próprias).
 * O desfazer pula item que a pessoa não vê ou não edita SEM dar a mudança por desfeita: a rodada volta a `completed` com
 * `undoPartial`, e quem tem acesso pode terminar. Para quem não é da gestão, item apagado tem o mesmo desfecho.
 */
import { ConvexError, v } from "convex/values";
import { query, mutation, internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAuth } from "./lib/auth";
import { getModules } from "./lib/orgModules";
import { assertCanImportCatalog, canEditItem, canSeeItem, codeInUse, loadCatalogViewer, requireCatalogMember } from "./lib/catalogAccess";
import { getVisibleRun, KEEP_RUNS, UNDO_BATCH } from "./lib/catalogImportRunOps";
import { catalogSearchText } from "./lib/catalog";
import { stampAvailabilityChange } from "./lib/catalogAvailabilityOps";
import { flagPeople, reassignItemFlags } from "./lib/catalogFlagOps";
import { openItemWrites } from "./lib/catalogItemStore";
import { scopeFields, visibilityOf } from "./lib/catalogScope";
import { catalogActor } from "./lib/catalogSideEffects";
import { MAX_ITEMS_PER_ORG } from "./lib/catalogTypes";

const RUN_NOT_FOUND = "Importação não encontrada";
export const RUN_COUNTS_INVALID = "As contagens da importação não são válidas";

async function requireImporter(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const viewer = await requireCatalogMember(ctx, organizationId);
  assertCanImportCatalog(viewer);
  return viewer;
}

const runView = v.object({
  _id: v.id("catalogImportRuns"),
  fileName: v.optional(v.string()),
  status: v.union(v.literal("running"), v.literal("completed"), v.literal("undoing"), v.literal("undone")),
  created: v.number(),
  updated: v.number(),
  missingChanged: v.number(),
  undoReverted: v.optional(v.number()),
  undoSkipped: v.optional(v.number()),
  /** O desfazer deixou itens a que quem desfez não tem acesso (ou, fora da gestão, apagados): dá para desfazer o resto. */
  undoPartial: v.optional(v.boolean()),
  undoneAt: v.optional(v.number()),
  createdAt: v.number(),
});

export const startRun = mutation({
  args: { organizationId: v.id("organizations"), fileName: v.optional(v.string()) },
  returns: v.id("catalogImportRuns"),
  handler: async (ctx, args) => {
    const { member } = await requireImporter(ctx, args.organizationId);
    const now = Date.now();
    const runId = await ctx.db.insert("catalogImportRuns", {
      organizationId: args.organizationId,
      requestedBy: member._id,
      ...(args.fileName ? { fileName: args.fileName.slice(0, 200) } : {}),
      status: "running",
      created: 0,
      updated: 0,
      missingChanged: 0,
      createdAt: now,
    });
    // Mantém as últimas rodadas da pessoa; o "antes" das mais antigas sai aos poucos.
    const old = await ctx.db
      .query("catalogImportRuns")
      .withIndex("by_organization_and_requester_and_created", (q) => q.eq("organizationId", args.organizationId).eq("requestedBy", member._id))
      .order("desc")
      .take(KEEP_RUNS + 20);
    for (const run of old.slice(KEEP_RUNS)) {
      if (isRunBusy(run.status)) continue;
      await ctx.scheduler.runAfter(0, internal.catalogImportRuns.internalPruneRun, { runId: run._id });
    }
    return runId;
  },
});

export const finishRun = mutation({
  args: {
    organizationId: v.id("organizations"),
    runId: v.id("catalogImportRuns"),
    created: v.number(),
    updated: v.number(),
    missingChanged: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireImporter(ctx, args.organizationId);
    const run = await getVisibleRun(ctx, viewer, args.runId);
    if (!run) throw new ConvexError(RUN_NOT_FOUND);
    if (run.status !== "running") return null;
    const { created, updated, missingChanged } = args;
    const counts = [created, updated, missingChanged];
    const total = created + updated + missingChanged;
    // No máximo as linhas do arquivo mais os itens fora dele, e só há o que contar se a rodada gravou alguma mudança.
    const valid = counts.every((n) => Number.isInteger(n) && n >= 0) && total <= 2 * MAX_ITEMS_PER_ORG;
    const recorded = await ctx.db.query("catalogImportChanges").withIndex("by_run", (q) => q.eq("runId", args.runId)).first();
    if (!valid || (total > 0 && !recorded)) throw new ConvexError(RUN_COUNTS_INVALID);
    await ctx.db.patch(args.runId, { status: "completed", created, updated, missingChanged });
    return null;
  },
});

/** Últimas importações, para a tela oferecer "Desfazer". */
export const listRuns = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(runView),
  handler: async (ctx, args) => {
    const viewer = await loadCatalogViewer(ctx, await requireAuth(ctx, args.organizationId));
    assertCanImportCatalog(viewer);
    if (!(await getModules(ctx, args.organizationId)).catalog) return [];
    const all = ctx.db.query("catalogImportRuns");
    const seen = viewer.seesManagement
      ? all.withIndex("by_organization_and_created", (q) => q.eq("organizationId", args.organizationId))
      : all.withIndex("by_organization_and_requester_and_created", (q) =>
          q.eq("organizationId", args.organizationId).eq("requestedBy", viewer.member._id),
        );
    const runs = await seen.order("desc").take(KEEP_RUNS);
    return runs.map((run) => ({
      _id: run._id,
      ...(run.fileName ? { fileName: run.fileName } : {}),
      status: run.status,
      created: run.created,
      updated: run.updated,
      missingChanged: run.missingChanged,
      ...(run.undoReverted !== undefined ? { undoReverted: run.undoReverted } : {}),
      ...(run.undoSkipped !== undefined ? { undoSkipped: run.undoSkipped } : {}),
      ...(run.undoPartial ? { undoPartial: true } : {}),
      ...(run.undoneAt !== undefined ? { undoneAt: run.undoneAt } : {}),
      createdAt: run.createdAt,
    }));
  },
});

/**
 * Desfaz um lote (até `UNDO_BATCH` produtos); a tela repete até `done`.
 * Criado pela importação → removido. Alterado → volta ao que era. Editado depois → fica como está.
 *
 * `skipped` conta o que ficou como está. Para quem não é da gestão, item apagado e item que a pessoa não vê são a mesma
 * coisa: não entram na conta, a mudança continua por desfazer e a rodada termina `completed` + `undoPartial` nos dois.
 */
export const undoRun = mutation({
  args: { organizationId: v.id("organizations"), runId: v.id("catalogImportRuns") },
  returns: v.object({
    done: v.boolean(),
    /** Deste lote. */
    reverted: v.number(),
    skipped: v.number(),
    /** `true` só com `done`: sobraram mudanças a que quem desfez não tem acesso; dá para terminar depois. */
    partial: v.boolean(),
    status: v.union(v.literal("undoing"), v.literal("completed"), v.literal("undone")),
    /** Somados de todos os lotes; os mesmos `undoReverted` e `undoSkipped` de `listRuns`. */
    totalReverted: v.number(),
    totalSkipped: v.number(),
  }),
  handler: async (ctx, args) => {
    const viewer = await requireImporter(ctx, args.organizationId);
    const run = await getVisibleRun(ctx, viewer, args.runId);
    if (!run) throw new ConvexError(RUN_NOT_FOUND);
    if (run.status === "undone") throw new ConvexError("Esta importação já foi desfeita");
    const now = Date.now();
    const attempt = run.status === "undoing" ? (run.undoAttempt ?? 1) : (run.undoAttempt ?? 0) + 1;
    if (run.status !== "undoing" || run.undoAttempt === undefined) await ctx.db.patch(args.runId, { status: "undoing", undoAttempt: attempt });

    const pending = await ctx.db
      .query("catalogImportChanges")
      // Ausente vem antes de qualquer número: o que nenhuma tentativa pulou e o que as anteriores pularam.
      .withIndex("by_run_and_undone_and_attempt", (q) => q.eq("runId", args.runId).eq("undone", false).lt("undoAttempt", attempt))
      .take(UNDO_BATCH);
    const items = openItemWrites(ctx, args.organizationId, { importSummary: { runId: args.runId } });
    const people = flagPeople(ctx, args.organizationId);
    let reverted = 0;
    let skipped = 0;
    for (const change of pending) {
      const current = await ctx.db.get(change.productId);
      // Fora do alcance da pessoa (ou apagado, que fora da gestão não se distingue): a mudança continua por desfazer.
      if (current ? !canEditItem(viewer, current) : !viewer.seesManagement) {
        if (viewer.seesManagement || (current && canSeeItem(viewer, current))) skipped++;
        await ctx.db.patch(change._id, { undoAttempt: attempt });
        continue;
      }
      // Apagado ou editado depois: não há o que desfazer.
      if (!current || current.updatedAt !== change.afterUpdatedAt) {
        skipped++;
      } else if (change.kind === "created") {
        await items.remove(current);
        reverted++;
      } else if (change.before) {
        // Volta com o próprio updatedAt de antes: assim uma importação anterior ainda reconhece o produto como seu
        // e o desfazer em cadeia (da mais nova para a mais antiga) funciona.
        // O escopo sai da visibilidade e do dono do "antes" (que pode ser anterior ao campo).
        // O texto de busca é recalculado: o "antes" pode ser de quando a busca ainda não lia os atributos.
        const before = change.before as Omit<typeof current, "_id" | "_creationTime">;
        // Restauração: os carimbos de disponibilidade voltam com o "antes"; do carimbo novo só sai o registro do histórico.
        const stamped = stampAvailabilityChange({
          organizationId: args.organizationId,
          itemId: current._id,
          itemName: before.name,
          before: current,
          after: before,
          ...catalogActor(viewer),
          now,
        });
        // A importação só muda o código de quem ela pôs na gestão (sufixo aleatório). O de antes volta, se ninguém o tomou:
        // pedido em aberto e planilha antiga citam o item por ele.
        const code = before.code === current.code || (await codeInUse(ctx, args.organizationId, before.code)) ? current.code : before.code;
        await items.replace(current, {
          ...before,
          code,
          availability: stamped.availability,
          ...scopeFields(before),
          searchText: catalogSearchText({ ...before, code }),
        });
        if (stamped.auditLog) await ctx.db.insert("auditLogs", stamped.auditLog);
        if (before.ownerMemberId !== current.ownerMemberId || visibilityOf(before) !== visibilityOf(current)) await reassignItemFlags(ctx, current._id, people);
        reverted++;
      } else {
        skipped++;
      }
      await ctx.db.patch(change._id, { undone: true });
    }

    await items.flush();

    const totalReverted = (run.undoReverted ?? 0) + reverted;
    const totalSkipped = (run.undoSkipped ?? 0) + skipped;
    const done = pending.length < UNDO_BATCH;
    const left = ctx.db
      .query("catalogImportChanges")
      .withIndex("by_run_and_undone_and_attempt", (q) => q.eq("runId", args.runId).eq("undone", false));
    const partial = done && (await left.first()) !== null;
    const status = !done ? ("undoing" as const) : partial ? ("completed" as const) : ("undone" as const);
    await ctx.db.patch(args.runId, {
      undoReverted: totalReverted,
      undoSkipped: totalSkipped,
      ...(!done ? {} : partial ? { status: "completed" as const, undoPartial: true } : { status: "undone" as const, undoPartial: undefined, undoneAt: now }),
    });
    if (done) {
      await ctx.db.insert("auditLogs", {
        organizationId: args.organizationId,
        entityType: "catalogItem",
        entityId: args.organizationId,
        action: "update",
        actorId: viewer.member._id,
        actorType: "human",
        metadata: { undoImport: true, runId: args.runId, reverted: totalReverted, skipped: totalSkipped, ...(partial ? { partial: true } : {}) },
        description: `Catálogo: desfez ${partial ? "parte de " : ""}uma importação (${totalReverted} produtos voltaram, ${totalSkipped} ficaram como estavam)`,
        severity: "medium",
        createdAt: now,
      });
    }
    return { done, reverted, skipped, partial, status, totalReverted, totalSkipped };
  },
});

/** Rodada gravando ou sendo desfeita: apagar agora deixaria o trabalho pela metade. */
function isRunBusy(status: Doc<"catalogImportRuns">["status"]) {
  return status === "running" || status === "undoing";
}

/** Poda uma rodada antiga: apaga o "antes" em lotes e, por fim, a própria rodada. */
export const internalPruneRun = internalMutation({
  args: { runId: v.id("catalogImportRuns") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    // Conferido de novo aqui: o desfazer pode ter começado depois do agendamento.
    if (!run || isRunBusy(run.status)) return null;
    const changes = await ctx.db.query("catalogImportChanges").withIndex("by_run", (q) => q.eq("runId", args.runId)).take(300);
    for (const change of changes) await ctx.db.delete(change._id);
    if (changes.length === 300) {
      await ctx.scheduler.runAfter(0, internal.catalogImportRuns.internalPruneRun, { runId: args.runId });
    } else {
      await ctx.db.delete(args.runId);
    }
    return null;
  },
});
