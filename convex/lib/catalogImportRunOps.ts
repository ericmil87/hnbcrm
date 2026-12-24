// Importação do catálogo: guardar o "antes" de cada produto para poder desfazer. Sem lógica de tela.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { CatalogMemberViewer } from "./catalogAccess";

/** Quantas rodadas de importação cada PESSOA mantém: as de um corretor não apagam o desfazer da gestão. */
export const KEEP_RUNS = 10;
/** Mudanças desfeitas por chamada (a tela repete até acabar). */
export const UNDO_BATCH = 100;

/** Fora da gestão, só a rodada que a própria pessoa abriu (a dos outros conta itens que ela não vê). */
export const seesRun = (viewer: CatalogMemberViewer, run: Doc<"catalogImportRuns">): boolean =>
  run.organizationId === viewer.organizationId && (viewer.seesManagement || run.requestedBy === viewer.member._id);

/** A rodada, ou `null` se não existe, é de outra organização ou de outra pessoa: a mesma resposta para as três. */
export async function getVisibleRun(
  ctx: { db: QueryCtx["db"] },
  viewer: CatalogMemberViewer,
  runId: Id<"catalogImportRuns">,
): Promise<Doc<"catalogImportRuns"> | null> {
  const run = await ctx.db.get(runId);
  return run && seesRun(viewer, run) ? run : null;
}

/** O produto como era, sem os campos do sistema (o Convex não aceita nome iniciado em "_"). */
export function snapshotOf(product: Doc<"catalogItems">): Record<string, unknown> {
  const { _id, _creationTime, ...rest } = product;
  void _id;
  void _creationTime;
  return rest;
}

export async function recordChange(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    runId: Id<"catalogImportRuns">;
    productId: Id<"catalogItems">;
    kind: "created" | "updated";
    before?: Record<string, unknown>;
    afterUpdatedAt: number;
  },
): Promise<void> {
  await ctx.db.insert("catalogImportChanges", {
    organizationId: args.organizationId,
    runId: args.runId,
    productId: args.productId,
    kind: args.kind,
    ...(args.before ? { before: args.before } : {}),
    afterUpdatedAt: args.afterUpdatedAt,
    undone: false,
  });
}
