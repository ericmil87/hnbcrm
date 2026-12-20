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
 * Conta por transação contra METADE dos tetos do Convex (16 mil docs, 2.048 faixas, 8 MiB; lead ≈ 2 KiB):
 *  - funil/etapa: 1 doc de quadro (ou de etapa) + 1 faixa de etapas, ≤ `STAGES_READ` (50) docs pequenos (< 0,1 MiB);
 *    examina as `FUNNEL_MAX_STAGES` (30) primeiras abertas;
 *  - quem vê tudo: por etapa 2 faixas × `take(51)` → ≤ 60 faixas e ≤ 30 × 102 = 3.060 leads ≈ 6 MiB;
 *  - restrito (carteira): leitura pelos índices do escopo (`listScopedLeads`, a mesma do `getLeads` restrito):
 *    1 faixa por número de que é responsável + 1 dos atribuídos a ele = K + 1 faixas, cada uma `take(L)` com
 *    L = min(1.000, ⌊2.000 / (K + 1)⌋) → ≤ 2.000 leads ≈ 4 MiB e K + 1 faixas. Etapa, arquivado e carimbos
 *    filtram em memória (sem leitura extra). Se alguma fonte bateu em L, `truncated` fica true (pode haver
 *    lead atrasado fora da leitura; os mais recentes têm preferência);
 *  - junções dos devolvidos (≤ `FUNNEL_GLOBAL_CAP` = 200): contato, etapa e responsável por `batchGet`
 *    → ≤ 600 faixas e docs ≈ 0,5 MiB (contato ~1 KiB, responsável ~0,5 KiB; etapas repetidas contam uma vez).
 * Soma: quem vê tudo ≈ 6 + 0,5 + 0,1 ≈ 6,6 MiB, ≈ 3.700 docs, ≈ 720 faixas;
 *       restrito ≈ 4 + 0,5 + 0,1 ≈ 4,6 MiB, ≈ 2.700 docs, ≈ 700 faixas. Ambos abaixo da metade dos tetos.
 * Cortes avisados por `truncated`/`truncatedStageIds`.
 *
 * Carteira do restrito: as linhas saem SÓ dos índices dele (números dele + atribuídos a ele), sem janela
 * por etapa: lead de colega não ocupa vaga. Fica de fora (como no `getLeads`) o lead sem número e sem dono
 * que só entra pela conversa. `truncatedStageIds` só lista etapas com mais de 50 atrasados; o corte da
 * leitura (acima) acende `truncated` e `readCapped`.
 *
 * Limite conhecido (só documentado): quando a leitura do restrito bate no teto, ela fica com os leads MAIS
 * RECENTES (`order("desc")`), então os mais antigos, os mais prováveis de estar atrasados, ficam sem leitura.
 * A fonte "atribuídos a ele" conta para o teto ANTES do filtro de funil/arquivado, então pode acender
 * `readCapped` sem o funil ter leads demais. Opção futura: leitura do escopo por carimbo (índice com
 * `lastTeamContactAt` por número/responsável). Não implementada.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { MemberScope } from "./memberScope";
import { listScopedLeads } from "./memberScopeDb";
import {
  DAY_MS,
  classifyNoContact,
  compareNoContact,
  isValidAttentionAfterDays,
  listNoTeamContactLeadsForStage,
  type NoContactItem,
} from "./noContactLeads";

const STAGES_READ = 50;
export const FUNNEL_MAX_STAGES = 30;
export const FUNNEL_PER_STAGE_CAP = 50;
export const FUNNEL_GLOBAL_CAP = 200;
/** Teto por fonte da leitura do restrito, e de leads lidos no total (ver cabeçalho). */
export const FUNNEL_RESTRICTED_SOURCE_CAP = 1000;
export const FUNNEL_RESTRICTED_READ_TOTAL = 2000;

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
  /**
   * A LEITURA em si não cobriu tudo: o restrito bateu no teto da leitura pelo escopo, ou o funil tem mais de
   * 50 etapas / mais de 30 abertas. Não acende com o corte de 50 por etapa nem de 200 no total (esses só
   * acendem `truncated`): aqui pode haver lead atrasado nunca lido.
   */
  readCapped: boolean;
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
  let overflow = stagesTruncated;
  let readCapped = stagesTruncated;
  // Restrito: uma leitura pelos índices do escopo, agrupada por etapa em memória.
  const scopedByStage = new Map<string, NoContactItem[]>();
  if (!scope.all && open.length > 0) {
    const sources = scope.ownedChannelIds.size + 1;
    const perSource = Math.max(1, Math.min(FUNNEL_RESTRICTED_SOURCE_CAP, Math.floor(FUNNEL_RESTRICTED_READ_TOTAL / sources)));
    const report = { capped: false };
    const rows = await listScopedLeads(ctx, scope, {
      organizationId,
      boardId: open[0].boardId,
      archived: false,
      limit: perSource,
      report,
    });
    if (report.capped) {
      overflow = true;
      readCapped = true;
    }
    const openIds = new Set<string>(open.map((st) => st._id));
    for (const lead of rows) {
      if (!openIds.has(lead.stageId)) continue;
      const team = lead.lastTeamContactAt;
      const stale = team !== undefined ? team < cutoff : lead.lastCustomerMessageAt !== undefined && lead.lastCustomerMessageAt < cutoff;
      const c = stale ? classifyNoContact(lead) : null;
      if (!c) continue;
      const list = scopedByStage.get(lead.stageId) ?? [];
      list.push({ lead, ...c });
      scopedByStage.set(lead.stageId, list);
    }
  }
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
      const mine = (scopedByStage.get(stage._id) ?? []).sort(compareNoContact);
      items = mine.slice(0, cap);
      truncated = mine.length > cap;
    }
    if (truncated) truncatedStageIds.push(stage._id);
    picked.push(...items.map((it) => it.lead));
  }
  picked.sort((a, b) => a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1));
  return { leads: picked, truncated: overflow || truncatedStageIds.length > 0, truncatedStageIds, readCapped };
}
