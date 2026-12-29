/**
 * "Responder é assumir o repasse" (Painel v2, PR-3, achado 13.1).
 *
 * Quem atende pelo celular nunca toca em "Aceitar": o repasse ficava `pending`
 * para sempre, a fila só crescia e a IA continuava muda naquele lead
 * (`handoff_pendente`). Aqui, uma mensagem HUMANA de verdade numa conversa 1:1
 * com repasse pendente criado ANTES dela aceita o repasse pela porta única
 * (`acceptHandoffCore`, `via: "reply_app" | "reply_device"`). Toda a regra vive
 * neste arquivo; os ganchos (`sendMessage`, `applyOutboundMessageSideEffects`
 * com `humanReply`, `internalReceiveDeviceMessage`) são uma linha cada.
 *
 * Desligado por padrão: env `HANDOFF_ACCEPT_ON_REPLY` (mesmo formato de
 * `BILLING_CARD_CHECKOUT`: `on` = todas as contas; `orgs:<id>,<id>` = só essas;
 * ausente/qualquer outro valor = desligado). A env é lida ANTES de qualquer
 * leitura do banco: desligada, o caminho da mensagem fica idêntico ao de antes.
 *
 * Custo com a env ligada: zero leitura quando o chamador passa o lead e ele
 * não tem `handoffState` nenhum (o caso comum); senão UMA leitura indexada
 * (`handoffs.by_conversation_and_status`, `.first()`). Só quando há repasse a
 * aceitar vêm as leituras de quem assume e as do próprio aceite.
 *
 * Quem assume: pelo app, o remetente. Pelo aparelho (sem remetente):
 * `handoff.toMemberId` → responsável atual do lead, se é um dos donos do número → dono
 * efetivo do número (`effectiveChannelOwner`, a mesma regra de crédito dos relatórios) →
 * responsável atual do lead, mesmo fora do número → admin humano mais antigo da conta. O
 * último degrau só existe porque o repasse precisa ser aceito: ninguém sabe quem
 * respondeu, e o aceite sai marcado (`creditFallback: "admin"`) para não contar como
 * resposta dessa pessoa. Cada candidato passa por
 * `assertAssignableMember` e precisa ser humano; candidato removido/IA cai para o
 * próximo degrau. Nenhum atribuível = o repasse fica pendente (como hoje).
 *
 * O remetente do app não precisa de `inbox:reply` (a permissão do botão
 * "Aceitar"): ele já pôde falar com o cliente em nome da equipe, e deixar o
 * repasse aberto manteria a IA muda e a fila errada, que é o problema a resolver.
 */
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { acceptHandoffCore } from "../handoffs";
import { assertAssignableMember } from "./auth";
import { effectiveChannelOwner } from "./teamCredit";
import type { LeadCreditFallback } from "./leadAssign";
import { isOtherAppEcho, isTeamClassifyTrigger } from "./attendantClassify";
import { isDeviceAutoReply } from "./deviceAutoReply";

export type HandoffReplyVia = "reply_app" | "reply_device";

/** Degrau que escolheu quem assume (rastro do teste e da op). */
export type HandoffReplyAcceptor = "sender" | "handoff_target" | "lead_assignee" | "channel_owner" | "oldest_admin";

/** Teto de membros humanos lidos para achar o admin mais antigo. */
const ADMIN_SCAN_LIMIT = 50;

// ── Flag ─────────────────────────────────────────────────────────────────────

/** Parser puro da env (mesma gramática de `BILLING_CARD_CHECKOUT`). */
export function parseHandoffAcceptOnReplyFlag(raw: string | undefined, organizationId: string): boolean {
  const value = (raw ?? "").trim();
  if (value.toLowerCase() === "on") return true;
  if (!value.toLowerCase().startsWith("orgs:")) return false;
  return value
    .slice(5)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(organizationId);
}

export function isHandoffAcceptOnReplyEnabled(organizationId: string): boolean {
  return parseHandoffAcceptOnReplyFlag(process.env.HANDOFF_ACCEPT_ON_REPLY, organizationId);
}

// ── "Mensagem humana de verdade" (regra pura, usada pela op) ─────────────────

/** Origens de `metadata.via` que o gancho ao vivo não cobre (`internalSendMessageCore`). */
const NON_HOOK_VIAS = new Set(["telegram", "telegram_auto", "copilot"]);

/**
 * Mensagem GRAVADA é resposta humana de verdade? O MESMO critério dos ganchos
 * ao vivo, até onde o que está gravado permite distinguir. Base:
 * `isTeamClassifyTrigger` (saída, não interna, sem campanha/boas-vindas/
 * histórico importado/eco de outro app). Mais estrito que ela:
 *  - remetente humano (rascunho da IA aprovado NÃO conta: o remetente é a IA);
 *  - SEM `senderId`, só a do aparelho (`metadata.via: "device"`): a mensagem da
 *    agenda e as outras saídas "da empresa" não têm remetente;
 *  - nunca: agenda (`schedNotice`), template enviado à mão (`template`),
 *    agendada (`scheduled`), comando de teste, saudação automática do aparelho
 *    (PR-2), Telegram/Copiloto (`via` telegram/telegram_auto/copilot).
 * Limite: envio da REST/MCP (inclusive `systemIngest`) e a primeira mensagem de
 * Nova conversa são gravados com `senderId` e sem marca de origem, iguais ao
 * `sendMessage` do app: a op não os distingue e os conta (o gancho ao vivo não).
 */
export function isRealHumanReply(message: {
  direction: string;
  senderType: string;
  senderId?: unknown;
  isInternal?: boolean;
  metadata?: Record<string, unknown>;
}): boolean {
  if (message.senderType !== "human") return false;
  if (!isTeamClassifyTrigger(message)) return false;
  const meta = message.metadata ?? {};
  if (!message.senderId && meta.via !== "device") return false;
  if (typeof meta.via === "string" && NON_HOOK_VIAS.has(meta.via)) return false;
  if (meta.schedNotice !== undefined || meta.template !== undefined) return false;
  if (meta.scheduled === true || meta.testCommand === true) return false;
  if (isDeviceAutoReply(message)) return false;
  return true;
}

// ── Quem assume ──────────────────────────────────────────────────────────────

async function assignableHuman(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  memberId: Id<"teamMembers"> | undefined,
): Promise<Doc<"teamMembers"> | null> {
  if (!memberId) return null;
  try {
    const member = await assertAssignableMember(ctx, organizationId, memberId);
    return member.type === "human" ? member : null;
  } catch {
    return null;
  }
}

/**
 * Escolhe quem assume. Remetente presente (app) = só ele: se não for atribuível,
 * ninguém assume (assumir em nome de outra pessoa que não respondeu seria
 * inventar). Sem remetente (aparelho), o primeiro que for uma pessoa ativa:
 *  1. o destinatário do repasse;
 *  2. o responsável atual do lead, se é um dos donos do número: pode ter sido ele, e o lead não troca de mão;
 *  3. o dono efetivo do número;
 *  4. o responsável atual do lead, mesmo fora do número (compartilhado ou sem dono): melhor que alguém de fora;
 *  5. o admin mais antigo, marcado `creditFallback`.
 */
export async function resolveReplyAcceptor(
  ctx: MutationCtx,
  args: {
    handoff: Doc<"handoffs">;
    senderMemberId?: Id<"teamMembers">;
    channelConfigId?: Id<"channelConfigs">;
  },
): Promise<{ member: Doc<"teamMembers">; acceptor: HandoffReplyAcceptor; creditFallback?: LeadCreditFallback } | null> {
  const organizationId = args.handoff.organizationId;
  if (args.senderMemberId) {
    const sender = await assignableHuman(ctx, organizationId, args.senderMemberId);
    return sender ? { member: sender, acceptor: "sender" } : null;
  }

  const target = await assignableHuman(ctx, organizationId, args.handoff.toMemberId);
  if (target) return { member: target, acceptor: "handoff_target" };

  const lead = args.handoff.leadId ? await ctx.db.get(args.handoff.leadId) : null;
  const assignee = await assignableHuman(ctx, organizationId, lead?.assignedTo);

  if (args.channelConfigId) {
    const config = await ctx.db.get(args.channelConfigId);
    if (config && config.organizationId === organizationId) {
      if (assignee && config.ownerMemberIds?.includes(assignee._id)) return { member: assignee, acceptor: "lead_assignee" };
      const docs = await Promise.all((config.ownerMemberIds ?? []).map((id) => ctx.db.get(id)));
      const owners = docs.filter((m): m is Doc<"teamMembers"> => m !== null && m.organizationId === organizationId);
      const ownerId = effectiveChannelOwner(config.ownerMemberIds, owners);
      // "shared" (não dá para saber quem respondeu) e "none" caem nos degraus seguintes.
      const owner = owners.find((m) => m._id === ownerId);
      if (owner) return { member: owner, acceptor: "channel_owner" };
    }
  }

  if (assignee) return { member: assignee, acceptor: "lead_assignee" };

  // Índice em ordem de criação: o primeiro admin humano ativo é o mais antigo.
  const humans = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .take(ADMIN_SCAN_LIMIT);
  for (const m of humans) {
    if (m.role !== "admin") continue;
    const admin = await assignableHuman(ctx, organizationId, m._id);
    if (admin) return { member: admin, acceptor: "oldest_admin", creditFallback: "admin" };
  }
  return null;
}

// ── Aceite ───────────────────────────────────────────────────────────────────

export type HandoffReplyResult =
  | { accepted: true; handoffId: Id<"handoffs">; memberId: Id<"teamMembers">; acceptor: HandoffReplyAcceptor; creditFallback?: LeadCreditFallback }
  | {
      accepted: false;
      reason: "flag_off" | "not_one_to_one" | "no_pending" | "after_message" | "no_acceptor";
    };

/**
 * Aceita (pela porta) o repasse pendente do mesmo `handoff`. Usada pelo gancho
 * de resposta e pela op de limpeza; nunca lança por regra de negócio (a
 * mensagem já foi gravada e o envio não pode falhar por causa do repasse).
 */
export async function acceptHandoffForReply(
  ctx: MutationCtx,
  args: {
    handoff: Doc<"handoffs">;
    via: HandoffReplyVia;
    /** Instante da mensagem que respondeu (registro de atribuição). */
    at: number;
    senderMemberId?: Id<"teamMembers">;
    channelConfigId?: Id<"channelConfigs">;
    /** Op em massa: sem e-mail/sino de "repasse aceito" para quem pediu. */
    silent?: boolean;
    /** Op em massa: nome da op, gravado em `metadata.op` do audit e da activity do aceite. */
    op?: string;
  },
): Promise<HandoffReplyResult> {
  if (args.handoff.status !== "pending") return { accepted: false, reason: "no_pending" };
  const chosen = await resolveReplyAcceptor(ctx, args);
  if (!chosen) {
    console.warn(JSON.stringify({ op: "handoffOnReply", handoffId: args.handoff._id, skipped: "no_acceptor" }));
    return { accepted: false, reason: "no_acceptor" };
  }
  await acceptHandoffCore(ctx, {
    handoff: args.handoff,
    member: chosen.member,
    via: args.via,
    reply: {
      at: args.at,
      author: args.senderMemberId
        ? { via: "app", memberId: args.senderMemberId }
        : { via: "device", channelConfigId: args.channelConfigId },
    },
    ...(chosen.creditFallback ? { creditFallback: chosen.creditFallback } : {}),
    ...(args.silent ? { silent: true } : {}),
    ...(args.op ? { op: args.op } : {}),
  });
  return {
    accepted: true,
    handoffId: args.handoff._id,
    memberId: chosen.member._id,
    acceptor: chosen.acceptor,
    ...(chosen.creditFallback ? { creditFallback: chosen.creditFallback } : {}),
  };
}

/**
 * Gancho de resposta. O chamador garante que a mensagem é humana, de saída e
 * não interna; aqui ficam o resto das regras (env, 1:1, eco/histórico/automática
 * quando vem `metadata`, repasse pendente anterior à mensagem).
 */
export async function maybeAcceptHandoffOnReply(
  ctx: MutationCtx,
  args: {
    conversation: Pick<Doc<"conversations">, "_id" | "organizationId" | "kind" | "groupChatId" | "leadId" | "channelConfigId">;
    via: HandoffReplyVia;
    /** Instante da mensagem (o repasse precisa ser anterior a ele). */
    at: number;
    /** Remetente (app). Ausente = aparelho. */
    senderMemberId?: Id<"teamMembers">;
    /** Número por onde a mensagem saiu (aparelho), para achar o responsável. */
    channelConfigId?: Id<"channelConfigs">;
    /** Nota interna nunca aceita. */
    isInternal?: boolean;
    /** `metadata` da mensagem (aparelho): histórico importado, eco de outro app, automática. */
    metadata?: Record<string, unknown>;
    /** Lead já lido pelo chamador: sem `handoffState` nenhum = nenhuma leitura. */
    lead?: Pick<Doc<"leads">, "handoffState"> | null;
  },
): Promise<HandoffReplyResult> {
  const { conversation } = args;
  // 1. Env ANTES de qualquer leitura.
  if (!isHandoffAcceptOnReplyEnabled(conversation.organizationId)) return { accepted: false, reason: "flag_off" };
  // 2. Regras que não leem nada.
  if (args.isInternal === true) return { accepted: false, reason: "no_pending" };
  if (conversation.kind === "group" || conversation.groupChatId !== undefined || !conversation.leadId) {
    return { accepted: false, reason: "not_one_to_one" };
  }
  const meta = args.metadata;
  if (meta && (meta.importedFromHistory === true || isOtherAppEcho(meta) || isDeviceAutoReply({ metadata: meta }))) {
    return { accepted: false, reason: "no_pending" };
  }
  // Atalho SÓ sem `handoffState` algum: `completed` pode ser de um repasse de OUTRA conversa do lead
  // aceito depois que o desta foi aberto (o pendente desta continua no índice).
  if (args.lead !== undefined && !args.lead?.handoffState) {
    return { accepted: false, reason: "no_pending" };
  }
  // 3. Uma leitura indexada.
  const handoff = await ctx.db
    .query("handoffs")
    .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversation._id).eq("status", "pending"))
    .first();
  if (!handoff || handoff.organizationId !== conversation.organizationId) return { accepted: false, reason: "no_pending" };
  if (handoff.createdAt >= args.at) return { accepted: false, reason: "after_message" };

  return await acceptHandoffForReply(ctx, {
    handoff,
    via: args.via,
    at: args.at,
    senderMemberId: args.senderMemberId,
    channelConfigId: args.channelConfigId ?? conversation.channelConfigId,
  });
}
