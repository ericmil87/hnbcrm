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
import { executeAttendantPendingAction, isAttendantPendingTool } from "./copilotAttendantTools";
import { executeSchedPendingAction, isSchedPendingTool } from "./schedCopilotOps";
import { ownsChannel, type MemberScope } from "./memberScope";
import { canSeeLeadDoc, loadMemberScope } from "./memberScopeDb";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";
import { SCOPE_ADMIN_ONLY_TOOL } from "./copilotAttendantTools";

/**
 * `ok: false` só existe para a proposta vencida: é resultado, não erro, para a
 * gravação de `expired` valer (lançar desfaz a transação). Toda outra recusa é
 * `ConvexError` com texto em PT-BR.
 */
export type PendingActionOutcome = { ok: true; message: string } | { ok: false; expired: true; message: string };

export const PENDING_EXPIRED_MESSAGE = "Essa confirmação venceu; peça de novo ao Copiloto";
const NO_LONGER_ALLOWED_MESSAGE = "Você não tem mais permissão para executar esta ação";
const GENERIC_FAILURE_MESSAGE = "Não foi possível executar a ação. Tente de novo ou peça outra vez ao Copiloto.";

/** `assertAgentCan` fala com o modelo ("…para o agente"); aqui quem lê é a pessoa que tocou em Confirmar. */
async function assertMemberStillCan(...args: Parameters<typeof assertAgentCan>): Promise<void> {
  try {
    await assertAgentCan(...args);
  } catch {
    throw new ConvexError(NO_LONGER_ALLOWED_MESSAGE);
  }
}

/** Os poucos `Error` das portas que não foram escritos para a pessoa (estado impossível ou inglês legado). */
const TECHNICAL_ERROR = /^(config(Provider|Transport): |Not auth|(Team member|User|Conversation|Channel config) not found)/;

/**
 * Fronteira dos erros da confirmação: em produção o Convex só entrega ao cliente
 * o texto de `ConvexError`. As portas chamadas aqui (grupo, `groupGuard`,
 * repasse, rascunho, envio, configuração, agenda) ainda recusam com `Error`
 * comum, e essas mensagens são seguras de mostrar porque foram escritas em
 * português para a pessoa que opera a tela. Erro de programação (`TypeError`
 * etc.) segue como veio.
 */
function asRefusal(e: unknown): unknown {
  if (e instanceof ConvexError || !(e instanceof Error) || e.name !== "Error") return e;
  if (e.message && !TECHNICAL_ERROR.test(e.message)) return new ConvexError(e.message);
  console.error(`[copilot] confirmação falhou: ${e.message}`);
  return new ConvexError(GENERIC_FAILURE_MESSAGE);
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
  if (overdue) await ctx.db.patch(pending._id, { status: "expired" });
  if (overdue || pending.status === "expired") {
    return { ok: false, expired: true, message: PENDING_EXPIRED_MESSAGE };
  }
  if (pending.status !== "pending") throw new ConvexError("Ação já resolvida");

  // Carteira por responsável: o escopo é re-checado AGORA (o número pode ter trocado de responsável
  // entre a proposta e o clique). Quem vê tudo: sem leitura.
  const scope = await loadMemberScope(ctx, member);
  let message: string;
  try {
    message = await executePendingTool(ctx, { pending, member, scope, now, via: opts.via ?? "copilot" });
  } catch (e) {
    throw asRefusal(e);
  }
  await ctx.db.patch(pending._id, { status: "executed", executedAt: now });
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
        throw new ConvexError("Lead não existe mais");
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
      // atendente e `beforeHash` AGORA; executa pelos cores com o `via` da confirmação.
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
    await ctx.db.patch(pending._id, { status: "canceled" });
  }
  return null;
}
