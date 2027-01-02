/**
 * Núcleo da confirmação two-phase do Copiloto (`pendingActions`).
 *
 * Extraído de `copilot.confirmPendingAction`/`cancelPendingAction` na F3 do
 * Copiloto no Telegram: o painel web confirma com sessão (`requireAuth`) e o
 * Telegram confirma por botão com o membro já reautorizado pelo vínculo
 * (`internalConfirmPendingAction`). Os dois caminhos passam por aqui, com o
 * MESMO contrato: só quem pediu confirma, TTL re-checado, permissão re-checada
 * NO MOMENTO da confirmação (o papel pode ter mudado), e o status muda só
 * depois de executar.
 *
 * Novas ferramentas two-phase (D18: `replyToCustomer`, `instructAttendant` em
 * autopilot) entram como `case` aqui — nunca num segundo switch.
 */
import { ConvexError } from "convex/values";
import { MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { assertAgentCan } from "./agentSecurity";
import { hardDeleteLead, scheduleLeadCascade } from "./leadCascade";
import { cancelCampaignHandler } from "../campaigns";
import { confirmGroupPendingAction, isGroupPendingTool } from "./groupCopilotTools";
import { executeConfigPendingAction, isConfigPendingTool } from "./copilotConfigTools";
import { executeLeadBatch } from "./copilotLeadBatch";
import { executeAttendantPendingAction, isAttendantPendingTool } from "./copilotAttendantTools";
import { executeSchedPendingAction, isSchedPendingTool } from "./schedCopilotOps";
import { PROPOSAL_LABELS, proposalLabel } from "./copilotProposalState";
import { oneLine } from "./pendingPreview";
import { ownsChannel, type MemberScope } from "./memberScope";
import { canSeeLeadDoc, loadMemberScope } from "./memberScopeDb";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";
import { NO_LONGER_ALLOWED, SCOPE_ADMIN_ONLY_TOOL } from "./copilotAttendantTools";
import {
  AGENT_CAN_REFUSALS,
  GENERIC_FAILURE_MESSAGE,
  PENDING_CANCELED_MESSAGE,
  PENDING_EXPIRED_MESSAGE,
  refusalTextOf,
} from "./copilotRefusals";

/**
 * `ok: false` só existe para a proposta vencida: é resultado, não erro, para a
 * gravação de `expired` valer (lançar desfaz a transação). Toda outra recusa é
 * `ConvexError` com texto em PT-BR.
 */
export type PendingActionOutcome = { ok: true; message: string } | { ok: false; expired: true; message: string };

/** `assertAgentCan` fala com o modelo ("…para o agente"); aqui quem lê é a pessoa que tocou em Confirmar. */
async function assertMemberStillCan(...args: Parameters<typeof assertAgentCan>): Promise<void> {
  try {
    await assertAgentCan(...args);
  } catch (e) {
    if (e instanceof Error && AGENT_CAN_REFUSALS.has(e.message)) throw new ConvexError(NO_LONGER_ALLOWED);
    throw e;
  }
}

/**
 * Fronteira dos erros da confirmação: em produção o Convex só entrega ao cliente
 * o texto de `ConvexError`. As portas chamadas aqui (grupo, `groupGuard`,
 * repasse, rascunho, envio, configuração, agenda) ainda recusam com `Error`
 * comum em português. `refusalTextOf` deixa passar essas e barra as técnicas: a
 * pessoa lê um texto genérico, e o log leva só a ferramenta, porque a mensagem da
 * plataforma pode citar o conteúdo do documento. Erro de programação
 * (`TypeError` etc.) segue como veio.
 */
function asRefusal(e: unknown, tool: string): unknown {
  if (e instanceof ConvexError || !(e instanceof Error) || e.name !== "Error") return e;
  const text = refusalTextOf(e.message);
  if (text === null) console.error(`[copilot] erro técnico na confirmação (${tool})`);
  return new ConvexError(text ?? GENERIC_FAILURE_MESSAGE);
}

/**
 * Executa uma ação pendente em nome de `member`. Lança `ConvexError` (PT-BR)
 * quando a ação não pode ser confirmada; vencida grava `expired` e DEVOLVE
 * `{ ok: false, expired: true }`.
 */
export async function confirmPendingActionCore(
  ctx: MutationCtx,
  opts: { pending: Doc<"pendingActions">; member: Doc<"teamMembers">; now: number; via?: "copilot" | "telegram" }
): Promise<PendingActionOutcome> {
  const { pending, member, now } = opts;
  // Só o humano que comandou o copiloto confirma a própria proposta.
  if (pending.requestedBy !== member._id) {
    throw new ConvexError("Apenas quem solicitou pode confirmar esta ação");
  }
  const overdue = pending.status === "pending" && pending.expiresAt < now;
  if (overdue) await ctx.db.patch(pending._id, { status: "expired", resolvedAt: pending.expiresAt });
  if (overdue || pending.status === "expired") {
    return { ok: false, expired: true, message: PENDING_EXPIRED_MESSAGE };
  }
  if (pending.status === "canceled") throw new ConvexError(PENDING_CANCELED_MESSAGE);
  if (pending.status !== "pending") throw new ConvexError("Proposta já resolvida; peça de novo se ainda precisar");

  // Carteira por responsável: o escopo é re-checado AGORA (o número pode ter trocado de responsável
  // entre a proposta e o clique). Quem vê tudo: sem leitura.
  const scope = await loadMemberScope(ctx, member);
  let message: string;
  try {
    message = await executePendingTool(ctx, { pending, member, scope, now, via: opts.via ?? "copilot" });
  } catch (e) {
    throw asRefusal(e, pending.tool);
  }
  await ctx.db.patch(pending._id, { status: "executed", executedAt: now, resolvedAt: now, resultMessage: message });
  return { ok: true, message };
}

/** Roteia para o executor da ferramenta e devolve o texto de sucesso. */
async function executePendingTool(
  ctx: MutationCtx,
  opts: {
    pending: Doc<"pendingActions">;
    member: Doc<"teamMembers">;
    scope: MemberScope;
    now: number;
    via: "copilot" | "telegram";
  }
): Promise<string> {
  const { pending, member, scope, now, via } = opts;
  let message = "Ação executada";
  switch (pending.tool) {
    case "deleteLead": {
      const leadId = pending.args.leadId as Id<"leads">;
      const lead = await ctx.db.get(leadId);
      if (!lead || lead.organizationId !== pending.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
        throw new ConvexError("Lead não existe mais; confira no Funil e peça de novo se ainda precisar");
      }
      // Re-checa a permissão NO MOMENTO da confirmação (pode ter mudado).
      await assertMemberStillCan(ctx, member._id, "leads", "full", lead);

      await hardDeleteLead(ctx, {
        lead,
        actorId: member._id,
        actorType: "human",
        description: `Excluiu o lead '${lead.title}' (proposto via Copiloto, confirmado)`,
        extraMetadata: { via, confirmedAt: now },
      });
      await scheduleLeadCascade(ctx, {
        organizationId: lead.organizationId,
        leadIds: [leadId],
        contactIds: [],
      });
      message = `Lead "${lead.title}" excluído`;
      break;
    }
    case "moveLeadsBatch": {
      // Por lead, `executeLeadBatch` re-checa org, carteira, "próprio × de outros" e etapa AGORA.
      await assertMemberStillCan(ctx, member._id, "leads", "edit_own");
      message = await executeLeadBatch(ctx, { pending, member, scope, now, via });
      break;
    }
    case "cancelCampaign": {
      const campaignId = pending.args.campaignId as Id<"campaigns">;
      const campaign = await ctx.db.get(campaignId);
      if (!campaign || campaign.organizationId !== pending.organizationId || !ownsChannel(scope, campaign.channelConfigId)) {
        throw new ConvexError("Campanha não existe mais");
      }
      // Re-checa a permissão NO MOMENTO da confirmação (campaigns:full).
      await assertMemberStillCan(ctx, member._id, "campaigns", "full", campaign);
      await cancelCampaignHandler(ctx, { campaignId, actorMemberId: member._id, via: "copilot" });
      message = "Campanha cancelada";
      break;
    }
    default: {
      // Grupos (F4): publicar num grupo exige `inbox:reply`; ativar uma
      // publicação exige `campaigns:full` — re-checados AGORA, não na
      // proposta (o papel do usuário pode ter mudado no meio).
      if (isGroupPendingTool(pending.tool)) {
        // Executores de grupo ainda sem carteira: o restrito não confirma (a proposta também é recusada).
        if (!scope.all) throw new ConvexError(SCOPE_ADMIN_ONLY_TOOL);
        if (pending.tool === "sendGroupMessage") {
          await assertMemberStillCan(ctx, member._id, "inbox", "reply");
        } else {
          await assertMemberStillCan(ctx, member._id, "campaigns", "full");
        }
        await confirmGroupPendingAction(ctx, pending, member);
        break;
      }
      // Atendimento (F3/D18): responder ao cliente, instruir a IA, assumir
      // repasse, regenerar — re-checa `inbox:reply` e a org da conversa AGORA.
      if (isAttendantPendingTool(pending.tool)) {
        const outcome = await executeAttendantPendingAction(ctx, pending, member, via);
        if (!outcome.ok) throw new ConvexError(outcome.message);
        message = outcome.message;
        break;
      }
      // Configuração do Atendente IA (fv2-16): re-checa `settings:manage`, e-mail,
      // atendente e `beforeHash` (no acréscimo: limite e trecho repetido) AGORA; executa pelos cores com o `via` da confirmação.
      if (isConfigPendingTool(pending.tool)) {
        const outcome = await executeConfigPendingAction(ctx, pending, member, via);
        if (!outcome.ok) throw new ConvexError(outcome.message);
        message = outcome.message;
        break;
      }
      // Agenda v2 (E1): remarcar, cancelar, aprovar, situação, desfazer, fechar/reabrir e conflito. Reconfere módulo,
      // org e permissão `agenda` AGORA e executa SÓ o plano mostrado na prévia, pelas portas (ator = o membro).
      if (isSchedPendingTool(pending.tool)) {
        // Agenda do Copiloto ainda lê sem carteira: restrito em "ver todos" não confirma (nem propõe).
        const perms = resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
        if (!scope.all && hasPermission(perms, "agenda", "view_all")) throw new ConvexError(SCOPE_ADMIN_ONLY_TOOL);
        const outcome = await executeSchedPendingAction(ctx, pending, member, via, now);
        message = outcome.message;
        break;
      }
      throw new ConvexError(`Ação desconhecida: ${pending.tool}`);
    }
  }

  return message;
}

export async function cancelPendingActionCore(
  ctx: MutationCtx,
  opts: { pending: Doc<"pendingActions">; member: Doc<"teamMembers"> }
): Promise<null> {
  const { pending, member } = opts;
  if (pending.requestedBy !== member._id) {
    throw new ConvexError("Apenas quem solicitou pode cancelar esta ação");
  }
  if (pending.status === "pending") {
    await ctx.db.patch(pending._id, { status: "canceled", resolvedAt: Date.now() });
  }
  return null;
}

const WITHDRAW_WHICH = ["latest", "previous", "all"] as const;
/** As mais recentes do membro: a validade é de minutos, então toda proposta aberta cabe aqui. */
const WITHDRAW_SCAN = 50;

const searchable = (s: string) =>
  oneLine(s.replace(/^[-+] /gm, ""), Infinity).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** A proposta em palavras, para o modelo contar à pessoa o que saiu. */
const inWords = (p: Doc<"pendingActions">) => `${proposalLabel(p.tool)}: ${oneLine(p.preview, 300)}`;

/**
 * Mesmo Atendente e mesmo tipo de mudança: só então a mais nova pode ser a correção da anterior. Proposta que não é de
 * configuração não tem `agentMemberId`, então nunca se sabe: dois lotes ou duas exclusões podem ser pedidos diferentes.
 */
const sameTarget = (a: Doc<"pendingActions">, b: Doc<"pendingActions">) =>
  a.args.agentMemberId !== undefined &&
  a.args.agentMemberId === b.args.agentMemberId &&
  (a.args.knowledgeAppend === undefined) === (b.args.knowledgeAppend === undefined);

/**
 * `withdrawProposal`: o Copiloto retira propostas que ele mesmo fez nesta
 * conversa. Só cancela (pela porta `cancelPendingActionCore`), nunca executa. O
 * modelo não tem o id da proposta (o histórico não o traz), então aponta por
 * ferramenta, posição e texto do cartão; a busca só enxerga proposta aberta da
 * mesma organização, da mesma pessoa e da mesma conversa. `previous` só age se
 * houver UMA anterior, com o mesmo alvo da mais recente: levar outra junto apagaria
 * um pedido certo sem a pessoa saber. `withdrawn` é para a
 * auditoria e não vai ao modelo.
 */
export async function withdrawOwnProposals(
  ctx: MutationCtx,
  opts: {
    organizationId: Id<"organizations">;
    member: Doc<"teamMembers">;
    threadId: Id<"copilotThreads"> | undefined;
    now: number;
    args: Record<string, unknown>;
  }
): Promise<{ result: Record<string, unknown>; withdrawn: Doc<"pendingActions">[] }> {
  const { organizationId, member, threadId, now, args } = opts;
  const refuse = (error: string) => ({ result: { error }, withdrawn: [] });
  const tool = typeof args.tool === "string" ? args.tool : "";
  if (!PROPOSAL_LABELS.has(tool)) return refuse("tool deve ser o nome da ferramenta que gerou a proposta (ex.: updateAttendantKnowledge)");
  const which = WITHDRAW_WHICH.find((w) => w === args.which);
  if (!which) return refuse('which deve ser "latest", "previous" ou "all"');
  if (!threadId) return refuse("Só dá para retirar propostas feitas nesta conversa");

  const newestFirst = await ctx.db
    .query("pendingActions")
    .withIndex("by_organization_and_status_and_requestedBy", (q) =>
      q.eq("organizationId", organizationId).eq("status", "pending").eq("requestedBy", member._id)
    )
    .order("desc")
    .take(WITHDRAW_SCAN);
  const open = newestFirst.filter((p) => p.threadId === threadId && p.tool === tool && p.expiresAt > now);
  const wanted = typeof args.contains === "string" ? searchable(args.contains) : "";
  // Filtro que se perde viraria "todas": melhor recusar.
  if (args.contains !== undefined && !wanted) return refuse("contains deve ser uma frase que aparece no cartão; omita o campo para não filtrar");
  const matching = wanted ? open.filter((p) => searchable(p.preview).includes(wanted)) : open;
  const [latest, ...older] = matching;
  const unclear = which === "previous" && older.length > 0 && (older.length > 1 || !sameTarget(latest!, older[0]!));
  const withdrawn = unclear ? [] : which === "all" ? matching : which === "latest" ? matching.slice(0, 1) : older;

  for (const pending of withdrawn) await cancelPendingActionCore(ctx, { pending, member });
  const left = open.filter((p) => !withdrawn.includes(p)).map(inWords);
  if (withdrawn.length === 0) {
    const message = unclear
      ? 'Não dá para saber qual das anteriores retirar; nada foi retirado. Aponte a errada com contains (uma frase que só ela tem) e which "all".'
      : open.length
        ? "Nenhuma proposta aberta desta conversa corresponde ao pedido; nada foi retirado. Veja a lista das que estão abertas."
        : "Não há proposta aberta desse tipo nesta conversa: pode já ter sido confirmada, cancelada ou vencida. Nada foi retirado.";
    return { result: { status: "nada_a_retirar", message, abertas_naquele_momento: left }, withdrawn };
  }
  return {
    result: {
      status: "retirada",
      message: "Proposta retirada antes de ser confirmada: nada foi executado e o cartão não vale mais.",
      retiradas: withdrawn.map(inWords),
      abertas_naquele_momento: left,
    },
    withdrawn,
  };
}
