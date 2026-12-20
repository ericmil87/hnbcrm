/**
 * "Sem contato NOSSO há X dias" (PR-D: Requer atenção › Sem contato; PR-E: filtro do funil) — leitor
 * único dos carimbos de contato por etapa. A medida é `lastTeamContactAt` (max humano/IA, porta
 * `lib/leadContact.ts`); `lastAutomatedMessageAt` (campanha, boas-vindas, agenda) nunca conta.
 *
 * Entra no conjunto de uma etapa, lead ATIVO (`archivedAt` ausente):
 *  (a) já contatado: `lastTeamContactAt` < corte;
 *  (b) nunca respondido: sem `lastTeamContactAt` e `lastCustomerMessageAt` < corte (conta da mensagem do cliente).
 * Lead sem mensagem nenhuma (criado à mão, importado) não entra: não tem carimbo em nenhuma das duas faixas.
 *
 * As duas leituras usam o índice `by_org_and_stage_and_archived_and_team_contact_and_customer`.
 * Ordem do Convex: `undefined` < `null` < números. Por isso (a) é `gte(…, 0)` (e não `gt(…, undefined)`,
 * que incluiria `null`) e (b) é `eq("lastTeamContactAt", undefined)`, que casa o doc SEM o campo
 * (prova em `attentionNoContact.test.ts`). O índice não tem fallback: depende do backfill do PR-B.
 *
 * Classificação de cada lead (pura, `classifyNoContact`):
 *  - `customer_waiting` quando o cliente escreveu depois do nosso último contato (ou nunca respondemos);
 *    `sinceAt` = `lastCustomerMessageAt` (a última mensagem dele; é o único carimbo que temos, então
 *    "cliente aguardando há N d" é um piso: ele pode estar esperando desde uma mensagem anterior);
 *  - `no_team_contact` nos outros casos; `sinceAt` = `lastTeamContactAt` ("sem contato nosso há N d").
 * Ordem de saída (`compareNoContact`): `customer_waiting` primeiro, depois o mais antigo primeiro.
 * Essa ordem ("mais urgente primeiro") vale SÓ dentro da janela lida: cada faixa pega os `limit + 1`
 * leads de `lastTeamContactAt` (ou, na faixa b, `lastCustomerMessageAt`) mais antigo, e só então
 * ordena. Um `customer_waiting` da faixa (a) com contato nosso relativamente recente (ainda antes do
 * corte) pode ficar fora do teto quando a etapa tem mais de `limit` leads; `truncated` avisa.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export const ATTENTION_AFTER_DAYS_MIN = 1;
export const ATTENTION_AFTER_DAYS_MAX = 365;
export const ATTENTION_AFTER_DAYS_INVALID = "O aviso de sem contato aceita um número inteiro de 1 a 365 dias.";

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

/**
 * `now` de `listNoContactAttention`: vem do cliente (query não usa relógio), inteiro, hora cheia,
 * entre 01/01/2025 e 01/01/2100 (só formato e faixa plausível; a query não compara com o relógio real).
 * O front importa daqui e não manda a query com relógio fora da faixa.
 */
export const NOW_MIN = Date.UTC(2025, 0, 1);
export const NOW_MAX = Date.UTC(2100, 0, 1);
export const NOW_INVALID = "Horário de referência inválido: envie o horário atual arredondado para a hora cheia.";

export function isValidAttentionNow(now: number): boolean {
  return Number.isInteger(now) && now % HOUR_MS === 0 && now > NOW_MIN && now < NOW_MAX;
}

/** `stages.attentionAfterDays` válido: inteiro 1..365. */
export function isValidAttentionAfterDays(days: number): boolean {
  return Number.isInteger(days) && days >= ATTENTION_AFTER_DAYS_MIN && days <= ATTENTION_AFTER_DAYS_MAX;
}

/** Etapa entra no aviso: campo válido e etapa aberta (ganho/perda nunca entram). */
export function stageAttentionDays(
  stage: Pick<Doc<"stages">, "attentionAfterDays" | "isClosedWon" | "isClosedLost">,
): number | null {
  if (stage.isClosedWon || stage.isClosedLost) return null;
  const days = stage.attentionAfterDays;
  return days !== undefined && isValidAttentionAfterDays(days) ? days : null;
}

export type NoContactKind = "customer_waiting" | "no_team_contact";

type StampFields = Pick<Doc<"leads">, "lastTeamContactAt" | "lastCustomerMessageAt">;

/** Tipo e "desde quando" de um lead sem contato nosso. `null` = sem carimbo nenhum (não entra). */
export function classifyNoContact(lead: StampFields): { kind: NoContactKind; sinceAt: number } | null {
  const team = lead.lastTeamContactAt;
  const customer = lead.lastCustomerMessageAt;
  if (customer !== undefined && (team === undefined || customer > team)) {
    return { kind: "customer_waiting", sinceAt: customer };
  }
  if (team !== undefined) return { kind: "no_team_contact", sinceAt: team };
  return null;
}

export type NoContactItem = { lead: Doc<"leads">; kind: NoContactKind; sinceAt: number };

/** `customer_waiting` antes; dentro do tipo, o mais antigo antes; empate pelo id (ordem estável). */
export function compareNoContact(a: NoContactItem, b: NoContactItem): number {
  if (a.kind !== b.kind) return a.kind === "customer_waiting" ? -1 : 1;
  if (a.sinceAt !== b.sinceAt) return a.sinceAt - b.sinceAt;
  return a.lead._id < b.lead._id ? -1 : a.lead._id > b.lead._id ? 1 : 0;
}

/**
 * Leads ativos da etapa sem contato nosso antes de `cutoff`. Duas faixas de índice, cada uma
 * `take(limit + 1)` (as mais antigas primeiro): custo ≤ 2 faixas e ≤ 2·(limit+1) documentos.
 * `items` ≤ `limit`, já ordenados (`compareNoContact`); `truncated` = havia mais que `limit`
 * (em alguma faixa ou na soma das duas). `scanned` = documentos lidos (orçamento do chamador).
 */
export async function listNoTeamContactLeadsForStage(
  ctx: { db: QueryCtx["db"] },
  opts: { organizationId: Id<"organizations">; stageId: Id<"stages">; cutoff: number; limit: number },
): Promise<{ items: NoContactItem[]; truncated: boolean; scanned: number }> {
  const { organizationId, stageId, cutoff } = opts;
  const limit = Math.max(1, Math.floor(opts.limit));
  const [contacted, neverAnswered] = await Promise.all([
    ctx.db
      .query("leads")
      .withIndex("by_org_and_stage_and_archived_and_team_contact_and_customer", (q) =>
        q
          .eq("organizationId", organizationId)
          .eq("stageId", stageId)
          .eq("archivedAt", undefined)
          .gte("lastTeamContactAt", 0)
          .lt("lastTeamContactAt", cutoff),
      )
      .take(limit + 1),
    ctx.db
      .query("leads")
      .withIndex("by_org_and_stage_and_archived_and_team_contact_and_customer", (q) =>
        q
          .eq("organizationId", organizationId)
          .eq("stageId", stageId)
          .eq("archivedAt", undefined)
          .eq("lastTeamContactAt", undefined)
          .gte("lastCustomerMessageAt", 0)
          .lt("lastCustomerMessageAt", cutoff),
      )
      .take(limit + 1),
  ]);
  const scanned = contacted.length + neverAnswered.length;
  let truncated = contacted.length > limit || neverAnswered.length > limit;
  const items: NoContactItem[] = [];
  for (const lead of [...contacted.slice(0, limit), ...neverAnswered.slice(0, limit)]) {
    const c = classifyNoContact(lead);
    if (c) items.push({ lead, ...c });
  }
  items.sort(compareNoContact);
  if (items.length > limit) truncated = true;
  return { items: items.slice(0, limit), truncated, scanned };
}
