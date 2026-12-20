/**
 * Requer atenção › aba "Sem contato" (PR-D). Leads ativos em etapas com aviso ligado
 * (`stages.attentionAfterDays`, etapa aberta) sem contato NOSSO há X dias. A leitura por etapa é a
 * do helper compartilhado `lib/noContactLeads.ts` (o filtro do funil do PR-E usa o mesmo).
 *
 * `now` vem do cliente arredondado para a hora (query não usa relógio; a hora cheia deixa a
 * assinatura estável por uma hora). A query não consegue comparar com o relógio real: valida só
 * formato e faixa plausível.
 *
 * Conta por transação contra METADE dos tetos do Convex (16 mil docs de 32 mil, 8 MiB de 16 MiB,
 * 2.048 faixas de 4.096). Tamanhos ASSUMIDOS (não medidos): lead, conversa, contato e número ≈ 2 KiB;
 * membro ≈ 1 KiB; quadro e etapa ≈ 0,2 KiB.
 *  - auth + escopo: ≤ ~5 faixas; escopo do restrito +2 faixas, ≤ 201 docs (org + 200 números ≈ 0,4 MiB);
 *  - quadros: 1 faixa, ≤ 101 docs (`take(BOARDS_READ + 1)`; examina os `BOARD_CAP` = 50 primeiros ativos);
 *  - etapas: 1 faixa por quadro (`take(STAGES_PER_BOARD + 1)` = 51; a 51ª só marca `totalTruncated`)
 *    → ≤ 50 faixas, ≤ 2.550 docs (≈ 0,5 MiB);
 *  - leitura do aviso: ≤ `MAX_CONFIGURED_STAGES` (30) etapas × 2 faixas = 60 faixas;
 *  - quem vê a org toda: cada faixa lê `take(cap + 1)`; se a etapa devolve menos que `cap`, as duas
 *    faixas leram só o que voltou; se devolve `cap`, leram no máximo 2·cap + 2. Soma ≤ 2 × 200
 *    devolvidos + 2 × 30 etapas = 460 leads (≈ 0,9 MiB);
 *  - restrito (carteira): os leads lidos somam no máximo `RESTRICTED_SCAN_BUDGET` = 300 (a janela da
 *    etapa, 1..100, é a sobra do orçamento dividida pelas etapas que faltam, e cada etapa lê
 *    ≤ 2·(janela+1)). `filterVisibleLeads` roda só em `res.items` (≤ janela por etapa, todos já
 *    lidos) → ≤ 300 chamadas de `canSeeLeadDoc`, cada uma ≤ 1 faixa + 10 conversas quando a regra
 *    direta nega → ≤ 300 faixas e ≤ 3.000 conversas (≈ 5,9 MiB, o teto que aperta). Com 600 seriam
 *    ≈ 11,7 MiB só de conversas, acima da metade: por isso fica 300;
 *  - junções só dos leads DEVOLVIDOS (≤ `GLOBAL_CAP` = 200): contato + responsável por `db.get`
 *    → ≤ 400 faixas, ≤ 400 docs (≈ 0,6 MiB). A conversa do lead NÃO é devolvida (a UI abre o lead no
 *    funil; ler `by_lead` por lead custaria +200 faixas e reabriria a pergunta da carteira da conversa).
 * Pior caso (restrito): ~820 faixas, ~6.500 docs, ≈ 7,9 MiB. Org toda: ~520 faixas, ~3.500 docs,
 * ≈ 2 MiB. Cortes avisados com `truncated`/`totalTruncated`.
 *
 * Carteira (membro restrito): filtro DEPOIS de uma leitura limitada (janela por faixa), aceito
 * aqui como em `handoffs.getHandoffs`: nada invisível sai (o corte vem antes das junções).
 * Limite conhecido: se a janela da etapa se enche de leads de colegas, o restrito vê uma lista
 * curta (ou vazia) com `truncated: true` — a contagem dele vira "N+" e não "50+".
 */
import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";
import { batchGet } from "./lib/batchGet";
import { loadMemberScope, filterVisibleLeads } from "./lib/memberScopeDb";
import { contactDisplayName } from "./lib/campaignAudience";
import {
  DAY_MS,
  NOW_INVALID,
  isValidAttentionNow,
  listNoTeamContactLeadsForStage,
  stageAttentionDays,
  type NoContactItem,
} from "./lib/noContactLeads";

const BOARDS_READ = 100;
const BOARD_CAP = 50;
export const STAGES_PER_BOARD = 50;
export const MAX_CONFIGURED_STAGES = 30;
/** Leads devolvidos por etapa (a UI mostra "50+" com `truncated`). */
export const PER_STAGE_CAP = 50;
/** Leads devolvidos no total (o resto vira `totalTruncated`). */
export const GLOBAL_CAP = 200;
export const RESTRICTED_SCAN_BUDGET = 300;
const RESTRICTED_RANGE_WINDOW = 100;

// Validação de `now` mora na lib pura (o front importa de lá); re-export para os imports antigos.
export { isValidAttentionNow, NOW_INVALID } from "./lib/noContactLeads";

const kindValidator = v.union(v.literal("customer_waiting"), v.literal("no_team_contact"));

const leadItemValidator = v.object({
  leadId: v.id("leads"),
  title: v.string(),
  contactId: v.optional(v.id("contacts")),
  contactName: v.optional(v.string()),
  assignedTo: v.optional(v.id("teamMembers")),
  assigneeName: v.optional(v.string()),
  kind: kindValidator,
  sinceAt: v.number(),
  lastTeamContactAt: v.optional(v.number()),
  lastCustomerMessageAt: v.optional(v.number()),
});

const groupValidator = v.object({
  boardId: v.id("boards"),
  boardName: v.string(),
  stageId: v.id("stages"),
  stageName: v.string(),
  stageColor: v.string(),
  attentionAfterDays: v.number(),
  count: v.number(),
  truncated: v.boolean(),
  leads: v.array(leadItemValidator),
});

type Group = {
  board: Doc<"boards">;
  stage: Doc<"stages">;
  days: number;
  items: NoContactItem[];
  truncated: boolean;
};

export const listNoContactAttention = query({
  args: {
    organizationId: v.id("organizations"),
    now: v.number(),
  },
  returns: v.object({
    groups: v.array(groupValidator),
    total: v.number(),
    totalTruncated: v.boolean(),
    configuredStageCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const me = await requirePermission(ctx, args.organizationId, "leads", "view_own");
    const scope = await loadMemberScope(ctx, me);
    if (!isValidAttentionNow(args.now)) throw new ConvexError(NOW_INVALID);

    let totalTruncated = false;

    const allBoards = await ctx.db
      .query("boards")
      .withIndex("by_organization_and_order", (q) => q.eq("organizationId", args.organizationId))
      .take(BOARDS_READ + 1);
    // Um a mais que a janela: só há corte quando ele volta (exatamente `BOARDS_READ` não é corte).
    const boardsCut = allBoards.length > BOARDS_READ;
    const activeBoards = allBoards.slice(0, BOARDS_READ).filter((b) => b.archivedAt === undefined && b.deletionStartedAt === undefined);
    if (activeBoards.length > BOARD_CAP || boardsCut) totalTruncated = true;
    const boards = activeBoards.slice(0, BOARD_CAP);

    const stagesRead = await Promise.all(
      boards.map((board) =>
        ctx.db
          .query("stages")
          .withIndex("by_board_and_order", (q) => q.eq("boardId", board._id))
          .take(STAGES_PER_BOARD + 1),
      ),
    );
    // Lê uma etapa a mais só para saber se há corte; a extra não é examinada. Exatamente
    // `STAGES_PER_BOARD` etapas = quadro inteiro lido, sem corte.
    if (stagesRead.some((stages) => stages.length > STAGES_PER_BOARD)) totalTruncated = true;
    const stagesByBoard = stagesRead.map((stages) => stages.slice(0, STAGES_PER_BOARD));
    const configured: Array<{ board: Doc<"boards">; stage: Doc<"stages">; days: number }> = [];
    boards.forEach((board, i) => {
      for (const stage of stagesByBoard[i]) {
        // Etapa de outra org num quadro desta (não deveria existir) nunca entra.
        if (stage.organizationId !== args.organizationId) continue;
        const days = stageAttentionDays(stage);
        if (days !== null) configured.push({ board, stage, days });
      }
    });
    const configuredStageCount = configured.length;
    if (configured.length > MAX_CONFIGURED_STAGES) totalTruncated = true;
    const examined = configured.slice(0, MAX_CONFIGURED_STAGES);

    const groups: Group[] = [];
    let returned = 0;
    let budget = RESTRICTED_SCAN_BUDGET;
    for (let i = 0; i < examined.length; i++) {
      const { board, stage, days } = examined[i];
      const cap = Math.min(PER_STAGE_CAP, GLOBAL_CAP - returned);
      if (cap <= 0) {
        totalTruncated = true;
        break;
      }
      const cutoff = args.now - days * DAY_MS;
      let items: NoContactItem[];
      let truncated: boolean;
      if (scope.all) {
        const res = await listNoTeamContactLeadsForStage(ctx, {
          organizationId: args.organizationId,
          stageId: stage._id,
          cutoff,
          limit: cap,
        });
        items = res.items;
        truncated = res.truncated;
      } else {
        // Janela maior por faixa, dividida entre as etapas que faltam (sobra de uma etapa passa adiante).
        const stagesLeft = examined.length - i;
        const window = Math.min(RESTRICTED_RANGE_WINDOW, Math.floor(budget / (2 * stagesLeft)) - 1);
        if (window < 1) {
          totalTruncated = true;
          break;
        }
        const res = await listNoTeamContactLeadsForStage(ctx, {
          organizationId: args.organizationId,
          stageId: stage._id,
          cutoff,
          limit: window,
        });
        budget -= res.scanned;
        const visible = new Set(
          (await filterVisibleLeads(ctx, scope, res.items.map((it) => it.lead))).map((l) => l._id),
        );
        const mine = res.items.filter((it) => visible.has(it.lead._id));
        items = mine.slice(0, cap);
        truncated = res.truncated || mine.length > cap;
      }
      if (truncated) totalTruncated = true;
      returned += items.length;
      groups.push({ board, stage, days, items, truncated });
    }

    // Junções só dos leads devolvidos (≤ GLOBAL_CAP).
    const leads = groups.flatMap((g) => g.items.map((it) => it.lead));
    const [contacts, members] = await Promise.all([
      batchGet(ctx.db, leads.map((l) => l.contactId)),
      batchGet(ctx.db, leads.map((l) => l.assignedTo)),
    ]);

    return {
      groups: groups.map((g) => ({
        boardId: g.board._id,
        boardName: g.board.name,
        stageId: g.stage._id,
        stageName: g.stage.name,
        stageColor: g.stage.color,
        attentionAfterDays: g.days,
        count: g.items.length,
        truncated: g.truncated,
        leads: g.items.map(({ lead, kind, sinceAt }) => {
          const contact = lead.contactId ? (contacts.get(lead.contactId) as Doc<"contacts"> | undefined) : undefined;
          const member = lead.assignedTo
            ? (members.get(lead.assignedTo) as Doc<"teamMembers"> | undefined)
            : undefined;
          return {
            leadId: lead._id,
            title: lead.title,
            ...(lead.contactId ? { contactId: lead.contactId as Id<"contacts"> } : {}),
            ...(contact ? optional("contactName", contactDisplayName(contact)) : {}),
            ...(lead.assignedTo ? { assignedTo: lead.assignedTo } : {}),
            ...(member ? optional("assigneeName", member.name) : {}),
            kind,
            sinceAt,
            ...optional("lastTeamContactAt", lead.lastTeamContactAt),
            ...optional("lastCustomerMessageAt", lead.lastCustomerMessageAt),
          };
        }),
      })),
      total: returned,
      totalTruncated,
      configuredStageCount,
    };
  },
});

function optional<K extends string, T>(key: K, value: T | undefined): { [P in K]?: T } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: T };
}
