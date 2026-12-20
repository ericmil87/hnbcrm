/**
 * Filtro do funil "sem contato nosso há N dias" (PR-E): leitor único usado pela query pública
 * `leads.getLeadsWithoutTeamContact` (FunnelPage) e pela REST/MCP (`leads.internalGetLeads` com
 * `noTeamContactForDays`). A leitura por etapa é a de `lib/noContactLeads.ts` (a mesma do Requer atenção).
 *
 * Decisões:
 *  - só etapas ABERTAS entram (ganho/perda nunca: "sem contato há N dias" não tem sentido ali);
 *    `stageId` de etapa fechada devolve lista vazia, sem erro;
 *  - lead arquivado e lead sem mensagem nenhuma não entram (regras do helper);
 *  - `now` vem do chamador (query não lê relógio): hora cheia, validada por `isValidAttentionNow`.
 *
 * Conta por transação contra METADE dos tetos do Convex (16 mil docs, 2.048 faixas, 8 MiB):
 *  - etapas do funil: 1 faixa, ≤ `STAGES_READ` (50) docs pequenos; examina as `MAX_STAGES` (30) primeiras abertas;
 *  - leitura por etapa (quem vê tudo): 2 faixas × `take(51)` → ≤ 30 × 2 = 60 faixas e ≤ 30 × 102 = 3.060 leads
 *    (≈ 6 MiB a ~2 KiB por lead, o teto que aperta);
 *  - restrito (carteira): leads lidos somam no máximo `RESTRICTED_SCAN_BUDGET` (300) (janela por faixa dividida
 *    entre as etapas que faltam, 1..100); cada um passa por `filterVisibleLeads` (até 1 faixa + 10 conversas
 *    quando a regra direta nega) → ≤ 300 faixas, ≤ 3.300 docs (≈ 6,6 MiB);
 *  - devolvidos ≤ `FUNNEL_GLOBAL_CAP` (200): junções (contato, etapa, responsável) por `batchGet` → ≤ 600 faixas e docs.
 * Pior caso: ~970 faixas, ~4.000 docs (quem vê tudo ~720 faixas, ~3.700 docs). Cortes avisados por `truncated`.
 *
 * Carteira do restrito: filtro DEPOIS de uma leitura limitada, como `attentionNoContact`: nada invisível sai;
 * se a janela se enche de leads de colegas, o restrito vê lista curta (ou vazia) com `truncated: true`.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { MemberScope } from "./memberScope";
import { filterVisibleLeads } from "./memberScopeDb";
import {
  DAY_MS,
  isValidAttentionAfterDays,
  listNoTeamContactLeadsForStage,
  type NoContactItem,
} from "./noContactLeads";

const STAGES_READ = 50;
export const FUNNEL_MAX_STAGES = 30;
export const FUNNEL_PER_STAGE_CAP = 50;
export const FUNNEL_GLOBAL_CAP = 200;
export const FUNNEL_RESTRICTED_SCAN_BUDGET = 300;
const RESTRICTED_RANGE_WINDOW = 100;

export const NO_TEAM_CONTACT_DAYS_INVALID = "O filtro de sem contato aceita um número inteiro de 1 a 365 dias.";
export const NO_TEAM_CONTACT_NEEDS_FUNNEL = "O filtro de sem contato exige o funil (boardId) ou a etapa (stageId).";
export const NO_TEAM_CONTACT_FUNNEL_NOT_FOUND = "Funil ou etapa não encontrado.";

export function assertValidNoTeamContactDays(days: number): void {
  if (!isValidAttentionAfterDays(days)) throw new ConvexError(NO_TEAM_CONTACT_DAYS_INVALID);
}

export type FunnelNoContactResult = {
  /** Ordem de criação ascendente (a de `getLeads`). */
  leads: Doc<"leads">[];
  /** Algum corte (por etapa, total ou janela do restrito) escondeu leads: a UI mostra "N+". */
  truncated: boolean;
  /** Etapas em que houve corte. */
  truncatedStageIds: Id<"stages">[];
};

export async function listNoTeamContactLeadsForFunnel(
  ctx: { db: QueryCtx["db"] },
  scope: MemberScope,
  opts: {
    organizationId: Id<"organizations">;
    boardId?: Id<"boards">;
    stageId?: Id<"stages">;
    days: number;
    now: number;
    /** Teto total (≤ `FUNNEL_GLOBAL_CAP`). */
    limit?: number;
  },
): Promise<FunnelNoContactResult> {
  const { organizationId, days } = opts;
  if (!opts.boardId && !opts.stageId) throw new ConvexError(NO_TEAM_CONTACT_NEEDS_FUNNEL);
  const globalCap = Math.max(1, Math.min(Math.floor(opts.limit ?? FUNNEL_GLOBAL_CAP) || FUNNEL_GLOBAL_CAP, FUNNEL_GLOBAL_CAP));
  const cutoff = opts.now - days * DAY_MS;

  let stages: Doc<"stages">[];
  let stagesTruncated = false;
  if (opts.stageId) {
    const stage = await ctx.db.get(opts.stageId);
    if (!stage || stage.organizationId !== organizationId) throw new ConvexError(NO_TEAM_CONTACT_FUNNEL_NOT_FOUND);
    if (opts.boardId && stage.boardId !== opts.boardId) throw new ConvexError(NO_TEAM_CONTACT_FUNNEL_NOT_FOUND);
    stages = [stage];
  } else {
    const boardId = opts.boardId!;
    const board = await ctx.db.get(boardId);
    if (!board || board.organizationId !== organizationId) throw new ConvexError(NO_TEAM_CONTACT_FUNNEL_NOT_FOUND);
    const read = await ctx.db
      .query("stages")
      .withIndex("by_board_and_order", (q) => q.eq("boardId", boardId))
      .take(STAGES_READ + 1);
    stages = read.slice(0, STAGES_READ).filter((s) => s.organizationId === organizationId);
    if (read.length > STAGES_READ) stagesTruncated = true;
  }
  let open = stages.filter((s) => !s.isClosedWon && !s.isClosedLost);
  if (open.length > FUNNEL_MAX_STAGES) {
    open = open.slice(0, FUNNEL_MAX_STAGES);
    stagesTruncated = true;
  }

  const picked: Doc<"leads">[] = [];
  const truncatedStageIds: Id<"stages">[] = [];
  let budget = FUNNEL_RESTRICTED_SCAN_BUDGET;
  let overflow = stagesTruncated;
  for (let i = 0; i < open.length; i++) {
    const stage = open[i];
    const cap = Math.min(FUNNEL_PER_STAGE_CAP, globalCap - picked.length);
    if (cap <= 0) {
      overflow = true;
      truncatedStageIds.push(...open.slice(i).map((s) => s._id));
      break;
    }
    let items: NoContactItem[];
    let truncated: boolean;
    if (scope.all) {
      const res = await listNoTeamContactLeadsForStage(ctx, { organizationId, stageId: stage._id, cutoff, limit: cap });
      items = res.items;
      truncated = res.truncated;
    } else {
      const stagesLeft = open.length - i;
      const window = Math.min(RESTRICTED_RANGE_WINDOW, Math.floor(budget / (2 * stagesLeft)) - 1);
      if (window < 1) {
        overflow = true;
        truncatedStageIds.push(...open.slice(i).map((s) => s._id));
        break;
      }
      const res = await listNoTeamContactLeadsForStage(ctx, { organizationId, stageId: stage._id, cutoff, limit: window });
      budget -= res.scanned;
      const visible = new Set((await filterVisibleLeads(ctx, scope, res.items.map((it) => it.lead))).map((l) => l._id));
      const mine = res.items.filter((it) => visible.has(it.lead._id));
      items = mine.slice(0, cap);
      truncated = res.truncated || mine.length > cap;
    }
    if (truncated) truncatedStageIds.push(stage._id);
    picked.push(...items.map((it) => it.lead));
  }
  picked.sort((a, b) => a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1));
  return { leads: picked, truncated: overflow || truncatedStageIds.length > 0, truncatedStageIds };
}
