/**
 * Liga a conferência de datas (`datedTextCheck.ts`) às ferramentas do Copiloto
 * que gravam texto lido em outros dias. Porta única: ferramenta nova desse tipo
 * chama `reviewDatedText` antes de gravar ou de criar o cartão.
 *
 * TETO: UMA devolução ao modelo por turno, somando todas as ferramentas. A
 * contagem é do servidor e sai do histórico do próprio turno: o loop
 * (`copilotTurn.ts`) grava o resultado de cada ferramenta na thread antes de
 * executar a seguinte. Sem `threadId`/`turnStartedAt` não há como contar, então
 * nunca devolve.
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  buildDateReviewMessage,
  datedTextChecker,
  type DateCheckLocale,
  type DateFinding,
  type DatedTextCheck,
} from "./datedTextCheck";
import { oneLine } from "./pendingPreview";
import { wrapUntrusted } from "./promptEnvelope";

export const DATE_REVIEW_STATUS = "revisar_datas";

/** Ferramentas que podem devolver: só o resultado delas conta para o teto. */
const REVIEWING_TOOLS = [
  "updateAttendantPersona",
  "updateAttendantKnowledge",
  "createQuickReply",
  "createTask",
  "updateTask",
  "createGroupPostDraft",
  "createCampaignDraft",
] as const;
export type DateReviewingTool = (typeof REVIEWING_TOOLS)[number];

/** O texto sai na data de envio, que é própria: "hoje" e "amanhã" ali são os do dia em que a pessoa lê. */
const SENT_ON_ITS_OWN_DATE: ReadonlySet<DateReviewingTool> = new Set(["createGroupPostDraft", "createCampaignDraft"]);

/** Linhas por seção do cartão; o resto vira uma contagem. */
const MAX_ITEMS = 20;
/**
 * Mensagens mais recentes do turno em que se procura a devolução. O turno não tem teto rígido de mensagens (o limite
 * de ferramentas do loop é checado entre rodadas, e uma rodada pode passar dele): por isso a leitura é das ÚLTIMAS.
 */
const TURN_MESSAGES = 100;
/** Fim de linha ou de frase. Ponto de abreviação ("sáb. 02/01", "av. ") não conta. */
const UNIT_BREAK = /\n+|(?<=[.!?;])(?<!(?<!\p{L})(?:seg|ter|qua|qui|sex|s[áa]b|dom|av|r|dra?|sra?|ex|obs)\.)[^\S\n]+/iu;

export function dateCheckLocale(language: string | null | undefined): DateCheckLocale {
  const l = language?.trim().toLowerCase() ?? "";
  return l.startsWith("es") ? "es" : l.startsWith("en") ? "en" : "pt-BR";
}

/** A org não tem idioma próprio: vale o dos Atendentes quando todos usam o mesmo. */
export async function orgDateCheckLocale(
  ctx: MutationCtx,
  organizationId: Id<"organizations">
): Promise<DateCheckLocale> {
  const ais = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "ai"))
    .take(50);
  const locales = new Set(
    ais
      .filter((m) => m.agentProfile?.kind === "attendant" && m.removedAt === undefined && m.status !== "inactive")
      .map((m) => dateCheckLocale(m.agentProfile?.language))
  );
  return locales.size === 1 ? [...locales][0]! : "pt-BR";
}

async function bouncedThisTurn(ctx: MutationCtx, threadId: Id<"copilotThreads">, turnStartedAt: number) {
  const results = await turnToolResults(ctx, { threadId, turnStartedAt, tools: REVIEWING_TOOLS, limit: TURN_MESSAGES });
  return results.some((r) => r?.status === DATE_REVIEW_STATUS);
}

/**
 * Resultados que `tools` devolveram neste turno, do mais novo ao mais velho; `null` = JSON ilegível. `limit` = quantas
 * mensagens do turno ler (ausente = todas).
 */
export async function turnToolResults(
  ctx: MutationCtx,
  opts: { threadId: Id<"copilotThreads">; turnStartedAt: number; tools: readonly string[]; limit?: number }
): Promise<(Record<string, unknown> | null)[]> {
  const query = ctx.db
    .query("copilotMessages")
    .withIndex("by_thread_and_created", (q) => q.eq("threadId", opts.threadId).gte("createdAt", opts.turnStartedAt))
    .order("desc");
  const messages = opts.limit === undefined ? await query.collect() : await query.take(opts.limit);
  // Cabeçalho exato do envelope e campos no topo do JSON: texto do CRM dentro de outro resultado não imita.
  const headers = opts.tools.map((tool) => wrapUntrusted(`resultado de ${tool}`, "").split("\n").slice(0, 2).join("\n") + "\n");
  return messages.flatMap((m) => {
    const header = m.role === "tool" ? headers.find((h) => m.content.startsWith(h)) : undefined;
    return header === undefined ? [] : [parseResult(m.content.slice(header.length, m.content.lastIndexOf("\n")))];
  });
}

function parseResult(json: string): Record<string, unknown> | null {
  try {
    return JSON.parse(json) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

function capped(items: string[]): string[] {
  if (items.length <= MAX_ITEMS) return items;
  return [...items.slice(0, MAX_ITEMS), `(e mais ${items.length - MAX_ITEMS})`];
}

/**
 * Troca total: os achados de `found` (o texto novo inteiro) que o texto já gravado não tinha. A conferência junta os
 * repetidos por chave, e a chave de palavra relativa é genérica ("hoje"): por isso a conta é frase a frase. Cada
 * ocorrência antiga desconta UMA igual, da mesma gravidade (um `avisar` antigo nunca esconde um `devolver` novo).
 */
function newFindings(found: DateFinding[], text: string, replaced: string, check: (t: string) => DatedTextCheck): DateFinding[] {
  if (found.length === 0) return []; // sem achado no texto novo, o resultado é vazio: nada a conferir frase a frase
  const sign = (f: DateFinding) => `${f.severity}|${f.key}`;
  const bySentence = (t: string) => t.split(UNIT_BREAK).flatMap((unit) => check(unit).findings);

  const budget = new Map<string, number>();
  for (const f of bySentence(replaced)) budget.set(sign(f), (budget.get(sign(f)) ?? 0) + 1);
  const sentences = bySentence(text);
  const extra = sentences.filter((f) => {
    const left = budget.get(sign(f)) ?? 0;
    if (left > 0) budget.set(sign(f), left - 1);
    // Frase isolada perde contexto (o ano dito em outro ponto): só vale o que o texto inteiro também acusa.
    return left === 0 && found.some((whole) => whole.key === f.key);
  });

  // O que só aparece com o contexto (item de lista sob um título) não está em nenhuma frase isolada.
  const seen = new Set(sentences.map(sign));
  const before = new Set(check(replaced).findings.map(sign));
  const contextual = found.filter((f) => !seen.has(sign(f)) && !before.has(sign(f)));

  const byKey = new Map<string, DateFinding>();
  for (const f of [...extra, ...contextual]) {
    if (!byKey.has(f.key) || f.severity === "devolver") byKey.set(f.key, f);
  }
  return [...byKey.values()];
}

export type DateReview =
  /** Não gravar: devolver este resultado ao modelo. */
  | { bounce: { status: typeof DATE_REVIEW_STATUS; instruction: string } }
  /** Seguir. `section` vai no fim do cartão ("" sem datas); `warnings` são os achados que restaram. */
  | { bounce: null; section: string; warnings: string[] };

export async function reviewDatedText(
  ctx: MutationCtx,
  opts: {
    /** Ferramenta que chama: obrigatória para o tsc cobrar que ferramenta nova entre em `REVIEWING_TOOLS`. */
    tool: DateReviewingTool;
    /** O texto novo. */
    text: string;
    /** Texto já gravado que o novo substitui: o que já estava nele não é cobrado de novo. */
    replaced?: string;
    timezone: string;
    locale: DateCheckLocale;
    now: number;
    threadId?: Id<"copilotThreads">;
    turnStartedAt?: number;
  }
): Promise<DateReview> {
  const { timezone, locale, now, threadId, turnStartedAt } = opts;
  const all = datedTextChecker({ now, timezone, locale });
  const check = SENT_ON_ITS_OWN_DATE.has(opts.tool)
    ? (text: string) => {
        const result = all(text);
        return { ...result, findings: result.findings.filter((f) => f.type !== "relative_word") };
      }
    : all;
  const { findings, lines } = check(opts.text);
  const fresh = opts.replaced ? newFindings(findings, opts.text, opts.replaced, check) : findings;

  const instruction = buildDateReviewMessage(fresh);
  if (instruction && threadId && turnStartedAt !== undefined && !(await bouncedThisTurn(ctx, threadId, turnStartedAt))) {
    return { bounce: { status: DATE_REVIEW_STATUS, instruction } };
  }

  // Trecho com quebra de linha não pode abrir uma linha nova no cartão.
  const warnings = capped(fresh.map((f) => oneLine(f.message, Infinity)));
  const section = [
    ...(lines.length ? ["Datas no texto:", ...capped(lines.map((l) => l.label))] : []),
    ...(warnings.length ? ["Atenção:", ...warnings] : []),
  ];
  return { bounce: null, section: section.length ? `\n\n${section.join("\n")}` : "", warnings };
}
