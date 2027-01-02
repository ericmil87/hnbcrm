/**
 * Porta única de criação das propostas do Copiloto (`pendingActions`): insere e
 * agenda o vencimento. Query não pode usar `Date.now()`, então quem tira a
 * proposta vencida da lista é a gravação de `expired` pelo job, não a leitura.
 * Guarda: `pendingActionCreatePort.test.ts`.
 *
 * Arquivo próprio porque `copilotPendingActions.ts` importa os executores, que
 * são quem cria as propostas (seria um ciclo de módulos).
 */
import type { WithoutSystemFields } from "convex/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type NewPendingAction = Omit<WithoutSystemFields<Doc<"pendingActions">>, "status" | "executedAt" | "resolvedAt">;

export async function createPendingAction(ctx: MutationCtx, action: NewPendingAction): Promise<Id<"pendingActions">> {
  const id = await ctx.db.insert("pendingActions", { ...action, status: "pending" });
  await ctx.scheduler.runAt(action.expiresAt, internal.copilot.internalExpirePendingAction, { id });
  return id;
}
