/**
 * Mudança em muitos leads pelo Copiloto: até `MAX_DIRECT_LEAD_WRITES` escritas diretas por pedido e, para mover muitos,
 * um cartão único com a lista (`moveLeadsBatch`). Mover é só por `moveLeadToStageCore`, um lead por vez.
 *
 * A contagem das diretas é do servidor, como em `copilotReach.ts`: o resultado que o loop (`copilotTurn.ts`) grava na
 * thread antes de executar a ferramenta seguinte. Sem `threadId`/`turnStartedAt` não há turno, então não há teto.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { memberPermissions } from "./apiKeyModel";
import { turnToolResults } from "./copilotDateReview";
import { REACH_LIMIT_STATUS } from "./copilotReach";
import { closedTypeOfStage, moveLeadToStageCore, planStageMove, readModelLossReason, sanitizeCloseReason, type ClosedType } from "./leadStageMove";
import { lostReasonLine } from "./lostReasonText";
import type { MemberScope } from "./memberScope";
import { canSeeLeadDoc } from "./memberScopeDb";
import { createPendingAction } from "./pendingActionCreate";
import { oneLine } from "./pendingPreview";
import { maskDigitRuns } from "./telegramFormat";
import { isLeadOfMember, recordEditVerdict } from "./recordAccess";

export const MAX_DIRECT_LEAD_WRITES = 5;
/**
 * Leads por cartão: o máximo que uma chamada de `listLeads` mostra. O modelo repete cada id nos argumentos, e a resposta
 * dele tem teto de 2.000 tokens (`maxTokens` em `copilotTurn.ts`): 100 ids de 32 letras chegam perto ou passam disso
 * (estimativa), e chamada cortada é descartada inteira.
 */
export const MAX_BATCH_LEADS = 50;

/**
 * Alteram um lead que já existe, sem cartão → o `status` de quando gravaram ("ja_estava" e erro não contam). Criar lead,
 * contato, tarefa ou funil fica de fora: não muda registro de cliente, e o onboarding cria várias coisas num pedido.
 */
const DIRECT_LEAD_WRITES: ReadonlyMap<string, string> = new Map([
  ["moveLead", "movido"],
  ["updateLead", "atualizado"],
  ["assignLead", "atribuido"],
]);
const WRITTEN: ReadonlySet<unknown> = new Set(DIRECT_LEAD_WRITES.values());

/** Resultado a devolver ao modelo quando esta escrita passaria do teto, ou null para seguir. Sem `error`: não é falha. */
export async function directLeadWriteLimit(
  ctx: MutationCtx,
  scope: { threadId?: Id<"copilotThreads">; turnStartedAt?: number; via?: "telegram_auto" },
  tool: string
) {
  const { threadId, turnStartedAt } = scope;
  if (!DIRECT_LEAD_WRITES.has(tool) || !threadId || turnStartedAt === undefined) return null;
  const results = await turnToolResults(ctx, { threadId, turnStartedAt, tools: [...DIRECT_LEAD_WRITES.keys()] });
  if (results.filter((r) => WRITTEN.has(r?.status)).length < MAX_DIRECT_LEAD_WRITES) return null;
  const next =
    scope.via === "telegram_auto"
      ? "No modo automático, pare aqui e deixe o resto para a pessoa."
      : tool === "moveLead"
        ? "Para mover os que faltam, chame moveLeadsBatch uma vez com todos eles: a pessoa confirma num cartão só."
        : tool === "assignLead"
          ? "Para o que falta, a pessoa seleciona os leads na lista do Funil ou pede o resto em outra mensagem."
          : "Para o que falta, a pessoa pede o resto em outra mensagem.";
  return {
    status: REACH_LIMIT_STATUS,
    message:
      `Esta mudança não foi feita: um pedido aceita até ${MAX_DIRECT_LEAD_WRITES} mudanças diretas em leads. ` +
      `As ${MAX_DIRECT_LEAD_WRITES} já feitas neste pedido continuam valendo; não repita nenhuma. ${next} ` +
      "Conte à pessoa o que já foi feito e o que falta. Não é uma falha.",
  };
}

// ── Mover muitos: proposta ──────────────────────────────────────────────────

/** Um movimento do cartão. Ids e efeito resolvidos na proposta: a confirmação só faz o que o cartão mostrou. */
type BatchMove = {
  leadId: Id<"leads">;
  /** Nome como o cartão mostrou, para dizer quem ficou de fora. Cartão antigo não tem. */
  name?: string;
  fromStageId: Id<"stages">;
  toStageId: Id<"stages">;
  closes: ClosedType | null;
};

/** Nomes de quem ficou de fora que a mensagem de resultado cita, somando os motivos. */
const MAX_SKIPPED_NAMES = 10;
const EMAIL_RE = /[^\s@«»()]+@[^\s@«»()]+\.[^\s@«»()]+/g;

/** Título de lead para a mensagem de resultado: uma linha, sem telefone nem e-mail. O corte vem por último: endereço cortado escapa da máscara. */
const resultName = (title: string) => oneLine(maskDigitRuns(oneLine(title, Infinity).replace(EMAIL_RE, "(e-mail)")), 60) || "sem nome";

type Skip = "missing" | "archived" | "denied" | "same" | "noStage" | "moved" | "target";
const SKIP_TEXT: Record<Skip, (n: number, stageName: string) => string> = {
  missing: (n) => (n === 1 ? "não encontrado" : "não encontrados"),
  archived: (n) => (n === 1 ? "arquivado" : "arquivados"),
  denied: () => "sem permissão para alterar",
  same: (_n, stageName) => `já em «${stageName}»`,
  noStage: (_n, stageName) => `em funil sem a etapa «${stageName}»`,
  moved: (n) => (n === 1 ? "mudou de etapa depois do cartão" : "mudaram de etapa depois do cartão"),
  target: () => "com a etapa de destino removida ou alterada",
};

class Skips {
  private readonly counts = new Map<Skip, number>();
  private readonly names = new Map<Skip, string[]>();
  add(reason: Skip, name?: string) {
    this.counts.set(reason, (this.counts.get(reason) ?? 0) + 1);
    if (name !== undefined) this.names.set(reason, [...(this.names.get(reason) ?? []), name]);
  }
  get total() {
    return [...this.counts.values()].reduce((sum, n) => sum + n, 0);
  }
  text(stageName: string) {
    return [...this.counts].map(([reason, n]) => `${n} ${SKIP_TEXT[reason](n, stageName)}`).join(", ");
  }
  /** Uma linha por motivo, com os nomes; acima do teto, "e mais N". */
  lines(stageName: string) {
    let room = MAX_SKIPPED_NAMES;
    return [...this.counts].map(([reason, n]) => {
      const shown = (this.names.get(reason) ?? []).slice(0, room);
      room -= shown.length;
      const head = `${n} ${SKIP_TEXT[reason](n, stageName)}`;
      if (shown.length === 0) return head;
      return `${head}: ${shown.join(", ")}${n > shown.length ? ` e mais ${n - shown.length}` : ""}`;
    });
  }
}

/** Nome de etapa para comparar: como aparece no cartão, sem diferença de caixa. */
const stageKey = (name: string) => oneLine(name).toLowerCase();

const leadCount = (n: number) => `${n} ${n === 1 ? "lead" : "leads"}`;

/** Conferência igual na proposta e na confirmação. Outra org e fora da carteira respondem como inexistente. */
async function checkLead(
  ctx: MutationCtx,
  scope: { organizationId: Id<"organizations">; member: Doc<"teamMembers">; memberScope: MemberScope },
  leadId: string
): Promise<Doc<"leads"> | Skip> {
  const id = ctx.db.normalizeId("leads", leadId);
  const lead = id ? await ctx.db.get(id) : null;
  if (!lead || lead.organizationId !== scope.organizationId || !(await canSeeLeadDoc(ctx, scope.memberScope, lead))) return "missing";
  if (lead.archivedAt !== undefined) return "archived";
  // "Próprio × de outros": a mesma regra da tela (`assertCanEditRecord`), sem lançar.
  const verdict = recordEditVerdict({
    member: scope.member,
    permissions: memberPermissions(scope.member),
    category: "leads",
    isOwn: isLeadOfMember(lead, scope.member._id),
  });
  return verdict.ok ? lead : "denied";
}

export async function proposeLeadBatch(
  ctx: MutationCtx,
  args: Record<string, unknown>,
  scope: {
    organizationId: Id<"organizations">;
    member: Doc<"teamMembers">;
    memberScope: MemberScope;
    threadId?: Id<"copilotThreads">;
    pendingActionTtlMs: number;
    now: number;
  }
): Promise<Record<string, unknown>> {
  const { now } = scope;
  const leadIds = Array.isArray(args.leadIds) ? [...new Set(args.leadIds.filter((id): id is string => typeof id === "string"))] : [];
  const wanted = typeof args.stageName === "string" ? oneLine(args.stageName) : "";
  if (leadIds.length === 0 || !wanted) return { error: "leadIds e stageName são obrigatórios" };
  if (leadIds.length > MAX_BATCH_LEADS) {
    return {
      status: "lote_grande_demais",
      message:
        `Nenhum cartão foi criado: cada um move até ${MAX_BATCH_LEADS} leads, e vieram ${leadIds.length}. ` +
        "Peça à pessoa um critério para filtrar (etapa, responsável, período) ou combine com ela fazer em partes, uma por pedido.",
    };
  }

  const stagesByBoard = new Map<string, Doc<"stages">[]>();
  const stagesOf = async (boardId: Id<"boards">) => {
    const known = stagesByBoard.get(boardId);
    if (known) return known;
    const stages = await ctx.db.query("stages").withIndex("by_board_and_order", (q) => q.eq("boardId", boardId)).collect();
    stagesByBoard.set(boardId, stages);
    return stages;
  };

  const skips = new Skips();
  const picked: { lead: Doc<"leads">; target: Doc<"stages">; from: string }[] = [];
  let stageName = wanted;
  for (const leadId of leadIds) {
    const lead = await checkLead(ctx, scope, leadId);
    if (typeof lead === "string") {
      skips.add(lead);
      continue;
    }
    // Como no `moveLead`: a etapa é a do funil do próprio lead.
    const stages = await stagesOf(lead.boardId);
    const target = stages.find((st) => stageKey(st.name) === stageKey(wanted));
    if (!target) {
      skips.add("noStage");
      continue;
    }
    if (picked.length === 0) stageName = oneLine(target.name);
    if (target._id === lead.stageId) skips.add("same");
    else picked.push({ lead, target, from: oneLine(stages.find((st) => st._id === lead.stageId)?.name ?? "") || "sem etapa" });
  }
  if (picked.length === 0) {
    return { status: "nada_a_mover", message: `Nenhum cartão foi criado: não há lead para mover. Ficaram de fora: ${skips.text(stageName)}.` };
  }

  const lost = picked.find((p) => p.target.isClosedLost);
  // A chave padronizada (relatórios) só é lida quando o destino é de perda, como no movimento de um lead.
  const loss: ReturnType<typeof readModelLossReason> = lost ? readModelLossReason(args) : { reason: sanitizeCloseReason(args.reason) };
  const reason = oneLine(loss.reason, Infinity);
  const lossReasonKey = loss.key;
  const reasonLine = lostReasonLine(lossReasonKey, reason);
  if (lost && !reasonLine) {
    return {
      error: `Para mover para "${lost.target.name}" (estágio de perda) informe reason: o motivo curto da perda, um só para todos. Pergunte ao usuário se ele não disse.`,
    };
  }

  const plans = picked.map((p) => planStageMove(p.lead, p.target, now));
  const closing = (type: ClosedType) => plans.filter((p) => p.closureEvent === type).length;
  const reopened = plans.filter((p) => p.reopened).length;
  const closes = plans.some((p) => p.closedType !== null);
  // Entre etapas do mesmo fechamento não há evento de fechar, mas o motivo novo é gravado por cima.
  const reasonReplaced = reasonLine ? plans.filter((p) => p.closedType !== null && p.closureEvent === null).length : 0;
  // Primeira linha: o que o cartão faz e em quantos (a tela só destaca ela). Depois, uma consequência por linha.
  const origins = new Map<string, number>();
  for (const { from } of picked) origins.set(from, (origins.get(from) ?? 0) + 1);
  const header = [
    `Mover ${leadCount(picked.length)} para «${stageName}»`,
    ...(closing("won") ? [`Fecha ${leadCount(closing("won"))} como ${closing("won") === 1 ? "ganho" : "ganhos"}.`] : []),
    ...(closing("lost") ? [`Fecha ${leadCount(closing("lost"))} como ${closing("lost") === 1 ? "perdido" : "perdidos"}.`] : []),
    ...(reopened
      ? [`Reabre ${leadCount(reopened)} ${reopened === 1 ? "fechado" : "fechados"}: a data e o motivo do fechamento são apagados.`]
      : []),
    ...(closes && reasonLine ? [`Motivo: ${reasonLine}`] : []),
    ...(reasonReplaced
      ? [`${reasonReplaced} já ${reasonReplaced === 1 ? "fechado" : "fechados"}: o motivo atual é substituído por este.`]
      : []),
    "As integrações ligadas à empresa serão avisadas de cada mudança.",
    "Mover não envia mensagem aos clientes; retornos já agendados do Atendente IA continuam valendo.",
    ...(skips.total ? [`Ficaram de fora: ${skips.text(stageName)}.`] : []),
    ...(origins.size > 1 ? [`Saem de: ${[...origins].map(([from, n]) => `${n} de «${from}»`).join(", ")}.`] : []),
  ].join("\n");

  const boardNames = new Map<string, string>();
  const boardIds = new Set(picked.map((p) => p.lead.boardId));
  if (boardIds.size > 1) {
    for (const id of boardIds) boardNames.set(id, oneLine((await ctx.db.get(id))?.name ?? "") || "sem nome");
  }
  const list = picked.map(({ lead, from }, i) => {
    const board = boardNames.get(lead.boardId);
    return `${i + 1}. ${oneLine(lead.title) || "sem nome"} (em «${from}»${board ? `, funil «${board}»` : ""})`;
  });

  const moves: BatchMove[] = picked.map(({ lead, target }) => ({
    leadId: lead._id,
    name: resultName(lead.title),
    fromStageId: lead.stageId,
    toStageId: target._id,
    closes: closedTypeOfStage(target),
  }));
  const pendingActionId = await createPendingAction(ctx, {
    organizationId: scope.organizationId,
    requestedBy: scope.member._id,
    threadId: scope.threadId,
    tool: "moveLeadsBatch",
    args: { moves, stageName, ...(closes && reason ? { reason } : {}), ...(lossReasonKey ? { lossReasonKey } : {}) },
    preview: `${header}\n\n${list.join("\n")}`,
    expiresAt: now + scope.pendingActionTtlMs,
    createdAt: now,
  });
  return {
    status: "confirmacao_necessaria",
    pendingActionId,
    preview: `${header}\n(lista ${picked.length === 1 ? "de 1 lead" : `dos ${picked.length} leads`}, completa no cartão)`,
    ...(leadIds.length === MAX_BATCH_LEADS
      ? { message: "Lote no máximo. Se em listLeads count era maior que totalShown, diga à pessoa quantos ficaram fora deste cartão." }
      : {}),
  };
}

// ── Mover muitos: confirmação ───────────────────────────────────────────────

/**
 * Tudo numa transação: por lead são poucas leituras, até uma dúzia de escritas pequenas e dois agendamentos, então o
 * máximo do cartão fica longe dos limites do Convex (o lote da tela, `leads.bulkMoveLeads`, faz o mesmo). Lead que mudou
 * desde o cartão é pulado e contado. Nenhum movido = recusa, e a proposta continua aberta.
 */
export async function executeLeadBatch(
  ctx: MutationCtx,
  opts: { pending: Doc<"pendingActions">; member: Doc<"teamMembers">; scope: MemberScope; now: number; via: "copilot" | "telegram" }
): Promise<string> {
  const { pending, member, now, via } = opts;
  const { organizationId } = pending;
  const { moves, stageName, reason, lossReasonKey } = pending.args as {
    moves: BatchMove[];
    stageName: string;
    reason?: string;
    lossReasonKey?: string;
  };

  const stages = new Map<string, Doc<"stages"> | null>();
  const stageOf = async (id: Id<"stages">) => {
    if (!stages.has(id)) stages.set(id, await ctx.db.get(id));
    return stages.get(id) ?? null;
  };

  const skips = new Skips();
  let moved = 0;
  for (const move of moves) {
    // O nome é o do cartão: vale mesmo para lead apagado ou que saiu da carteira, sem revelar nada novo.
    const skip = (reason: Skip) => skips.add(reason, move.name);
    const lead = await checkLead(ctx, { organizationId, member, memberScope: opts.scope }, move.leadId);
    if (typeof lead === "string") {
      skip(lead);
      continue;
    }
    const target = await stageOf(move.toStageId);
    // Etapa renomeada, ou que passou a fechar (ou deixou de), não é mais a que o cartão mostrou.
    if (!target || closedTypeOfStage(target) !== move.closes || stageKey(target.name) !== stageKey(stageName)) {
      skip("target");
      continue;
    }
    if (lead.stageId !== move.fromStageId || lead.boardId !== target.boardId) {
      skip(lead.stageId === move.toStageId ? "same" : "moved");
      continue;
    }
    const from = (await stageOf(lead.stageId))?.name ?? "?";
    await moveLeadToStageCore(ctx, {
      lead,
      newStage: target,
      newStageId: target._id,
      actor: { type: "human", memberId: member._id },
      // Só o movimento que fecha leva o motivo: no mesmo lote, outro funil pode ter a etapa de mesmo nome aberta.
      closedReason: move.closes ? reason : undefined,
      lossReasonKey: move.closes === "lost" ? lossReasonKey : undefined,
      metadata: { via, bulk: true },
      auditDescription: `Moveu o lead '${lead.title}' de '${from}' para '${target.name}' (via Copiloto)`,
      activityContent: `Movido de "${from}" para "${target.name}" via Copiloto`,
      now,
    });
    moved++;
  }

  if (moved === 0) throw new ConvexError(`Nenhum lead foi movido: ${skips.text(stageName)}. Peça de novo ao Copiloto.`);
  const skipped = skips.total;
  const done =
    `${leadCount(moved)} ${moved === 1 ? "movido" : "movidos"} para «${stageName}»` +
    (skipped ? `, ${skipped} ${skipped === 1 ? "pulado" : "pulados"}` : "");
  // A tela mostra esta mensagem no lugar do cartão: quem ficou de fora vai nela. O Histórico fica só com as contagens.
  const message = skipped ? [`${done}.`, "Ficaram de fora:", ...skips.lines(stageName)].join("\n") : done;
  await ctx.db.insert("auditLogs", {
    organizationId,
    entityType: "pendingAction",
    entityId: pending._id,
    action: "move",
    actorId: member._id,
    actorType: "human",
    metadata: { via, tool: pending.tool, toStageName: stageName, moved, skipped },
    description: `Lote do Copiloto: ${done}${skipped ? ` (${skips.text(stageName)})` : ""}`,
    severity: "medium",
    createdAt: now,
  });
  return message;
}
