import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../_generated/server";
import { resolvePermissions, hasPermission, type Role } from "./permissions";
import { isMembershipRevoked } from "./auth";
import { memberUiLocale, type UiLocale } from "./uiLocale";
import { notificationCopy } from "./notificationCopy";
import { shouldDeliver } from "./notificationPolicy";
import { loadMemberPrefs } from "./notificationPrefs";
import { dispatchNotificationChannels, type EmailFallback } from "./notificationChannels";
import { carriedRenotifyState, nextRenotifyState } from "./webPush";
import { ownsChannel, type MemberScope } from "./memberScope";
import { canSeeConversationId, canSeeLeadId, canSeeTaskDoc, loadMemberScope } from "./memberScopeDb";
import { canSeeGroupDoc, groupPostVisible } from "./groupAuth";
import { appointmentVisibility, personResourceIdsOf } from "./schedRead";

type ReadDb = { db: QueryCtx["db"] };

/**
 * Carteira por responsável — repasse visível ao membro RESTRITO: dirigido a ele, ou lead visível,
 * ou conversa visível. MESMA regra de `handoffs.canSeeHandoff` (tela de repasses), replicada aqui
 * para o sino, o Telegram e o Copiloto (que não importam `handoffs.ts` para decidir escopo).
 */
export async function canSeeHandoffDoc(
  ctx: ReadDb,
  scope: MemberScope,
  handoff: Pick<Doc<"handoffs">, "toMemberId" | "leadId" | "conversationId">
): Promise<boolean> {
  if (scope.all) return true;
  if (handoff.toMemberId !== undefined && handoff.toMemberId === scope.memberId) return true;
  if (handoff.leadId && (await canSeeLeadId(ctx, scope, handoff.leadId))) return true;
  return !!handoff.conversationId && (await canSeeConversationId(ctx, scope, handoff.conversationId));
}

export type NotificationSubject = Pick<
  Doc<"notifications">,
  | "organizationId"
  | "conversationId"
  | "handoffId"
  | "taskId"
  | "groupChatId"
  | "groupPostId"
  | "channelConfigId"
  | "metaConnectionId"
  | "campaignId"
  | "data"
>;

/**
 * O assunto de um aviso está na carteira do destinatário? Quem vê tudo: `true` sem leitura.
 * Restrito: TODOS os assuntos presentes precisam ser visíveis (fail-closed); repasse e sala de grupo
 * têm regra própria, mais larga que a da conversa que carregam (repasse dirigido a ele, sala do número
 * dele), e por isso substituem a checagem da conversa. Aviso sem nenhum assunto (cobrança, gasto de IA,
 * resumo da agenda) passa. Assunto apagado = não vê.
 *
 * `memo`: cache por leitura (lista do sino) — a mesma conversa/lead não é relida a cada linha.
 */
export function notificationVisibility(
  ctx: ReadDb,
  scope: MemberScope,
  member: Pick<Doc<"teamMembers">, "_id" | "organizationId" | "role" | "type">
): (n: NotificationSubject) => Promise<boolean> {
  if (scope.all) return async () => true;
  const cache = new Map<string, Promise<boolean>>();
  const memo = (key: string, load: () => Promise<boolean>) => {
    let hit = cache.get(key);
    if (!hit) {
      hit = load();
      cache.set(key, hit);
    }
    return hit;
  };
  let ownResources: Promise<Set<Id<"schedResources">>> | null = null;
  const orgId = member.organizationId;
  return async (n) => {
    if (n.organizationId !== orgId) return false;
    if (n.handoffId) {
      const handoffId = n.handoffId;
      const ok = await memo(`h:${handoffId}`, async () => {
        const h = await ctx.db.get(handoffId);
        return !!h && h.organizationId === orgId && (await canSeeHandoffDoc(ctx, scope, h));
      });
      if (!ok) return false;
    } else if (n.groupChatId) {
      const groupChatId = n.groupChatId;
      const ok = await memo(`g:${groupChatId}`, async () => {
        const g = await ctx.db.get(groupChatId);
        return !!g && g.organizationId === orgId && (await canSeeGroupDoc(ctx as QueryCtx, scope, g));
      });
      if (!ok) return false;
    } else if (n.conversationId) {
      const conversationId = n.conversationId;
      if (!(await memo(`c:${conversationId}`, () => canSeeConversationId(ctx, scope, conversationId)))) return false;
    }
    if (n.taskId) {
      const taskId = n.taskId;
      const ok = await memo(`t:${taskId}`, async () => {
        const t = await ctx.db.get(taskId);
        return !!t && t.organizationId === orgId && (await canSeeTaskDoc(ctx, scope, t));
      });
      if (!ok) return false;
    }
    if (n.groupPostId) {
      const groupPostId = n.groupPostId;
      const ok = await memo(`p:${groupPostId}`, async () => {
        const p = await ctx.db.get(groupPostId);
        return !!p && p.organizationId === orgId && groupPostVisible(scope, p);
      });
      if (!ok) return false;
    }
    if (n.channelConfigId && !ownsChannel(scope, n.channelConfigId)) return false;
    if (n.metaConnectionId) {
      const metaConnectionId = n.metaConnectionId;
      const ok = await memo(`m:${metaConnectionId}`, async () => {
        const configs = await ctx.db
          .query("channelConfigs")
          .withIndex("by_meta_connection", (q) => q.eq("metaConnectionId", metaConnectionId))
          .take(10);
        return configs.some((c) => c.organizationId === orgId && ownsChannel(scope, c._id));
      });
      if (!ok) return false;
    }
    if (n.campaignId) {
      const campaignId = n.campaignId;
      const ok = await memo(`k:${campaignId}`, async () => {
        const campaign = await ctx.db.get(campaignId);
        return !!campaign && campaign.organizationId === orgId && ownsChannel(scope, campaign.channelConfigId);
      });
      if (!ok) return false;
    }
    // Ponteiros em `data` (clique do sino): lead atribuído, agendamento.
    const rawLead = n.data?.leadId;
    if (typeof rawLead === "string") {
      const leadId = ctx.db.normalizeId("leads", rawLead);
      if (!leadId || !(await memo(`l:${leadId}`, () => canSeeLeadId(ctx, scope, leadId)))) return false;
    }
    const rawAppointment = n.data?.appointmentId;
    if (typeof rawAppointment === "string") {
      const appointmentId = ctx.db.normalizeId("schedAppointments", rawAppointment);
      const ok =
        !!appointmentId &&
        (await memo(`a:${appointmentId}`, async () => {
          const a = await ctx.db.get(appointmentId);
          if (!a) return false;
          ownResources ??= personResourceIdsOf(ctx, member._id);
          const visible = appointmentVisibility(ctx, { seesAll: false, member: member as Doc<"teamMembers">, scope }, await ownResources);
          return await visible(a);
        }));
      if (!ok) return false;
    }
    return true;
  };
}

export type NotificationType =
  | "task_assigned"
  | "task_comment_mention"
  | "task_due_soon"
  | "task_overdue"
  | "handoff_requested"
  | "handoff_resolved"
  | "ai_draft_pending"
  | "campaign_completed"
  | "campaign_paused"
  | "group_joined"
  | "group_mention"
  | "group_post_pending"
  | "group_post_failed"
  | "group_opportunity"
  | "group_digest"
  | "ai_followup_needs_human"
  | "conversation_transferred"
  // A conversa assumida voltou para a IA: o cliente ficou sem resposta (`lib/assumeIdle`).
  | "conversation_returned_to_ai"
  | "channel_session_lost"
  | "ai_spend_warning"
  | "ai_spend_reached"
  | "new_message"
  | "lead_assigned"
  | "plan_usage_warning"
  | "plan_usage_reached"
  | "plan_overage_cap_reached"
  | "trial_ending"
  | "plan_read_only"
  | "plan_payment_overdue"
  | "plan_payment_received"
  | "plan_charge_upcoming"
  | "plan_changed"
  | "plan_change_scheduled"
  | "plan_cancel_scheduled"
  | "plan_canceled"
  | "plan_refunded"
  // Agenda v2 (A3c)
  | "appointment_conflict"
  | "appointment_no_outcome"
  // Agenda v2 (D1)
  | "appointment_pending_approval"
  // Agenda v2 (C1)
  | "appointment_created"
  | "appointment_suggestion"
  // Agenda v2: a IA marcou sozinha (nasceu `scheduled`)
  | "appointment_ai_booked"
  // Agenda v2: outra pessoa marcou/remarcou/cancelou o horário DO profissional (aviso a ele)
  | "appointment_changed_by_other"
  // Suporte: o suporte respondeu/resolveu o chamado do membro (`data.ticketId`).
  | "support_reply"
  | "approval_requested"
  // Webhook de saída desativado sozinho por falhas seguidas (admins). `data.webhookId`.
  | "webhook_auto_disabled"
  // Contatos fora do CRM: tiraram do CRM um contato com negócio aberto (admin/gerente; `channelConfigId`).
  | "private_contact_removed"
  // Catálogo: item sinalizado. `data.itemId`/`data.flagId`.
  | "catalog_flag";

// Tipo → flag de preferência: `PREFERENCE_FLAG` mora em `lib/notificationPolicy.ts` (pura).

/**
 * Agrupamento (B2): com `coalesce`, uma NÃO lida do membro com a mesma `key`
 * (e dentro de `windowMs`, contado do primeiro evento do grupo) é atualizada em
 * vez de nascer outra: `data.count` soma `increment`, `title`/`body` vêm de
 * `render(total)` (ou dos args), `createdAt` renova (sobe no sino).
 *
 * Telegram e push (E1) num patch: só com `telegramOnPatch` (o chamador já
 * agrupou numa janela própria: relay de 20 s, rascunho novo para revisar). Sem
 * isso o patch é silencioso — nunca 2 envios para a mesma janela. O nome ficou
 * do B2; vale para os dois canais "que tocam".
 */
export type CoalesceOptions = {
  key: string;
  windowMs?: number;
  /** Quantos eventos este aviso representa (default 1). */
  increment?: number;
  /** `locale` = idioma de interface de quem recebe (`memberUiLocale`); passe-o ao `notificationCopy`. */
  render?: (count: number, locale: UiLocale) => { title: string; body?: string };
  telegramOnPatch?: boolean;
  /**
   * Com `telegramOnPatch`: o PUSH do patch só sai se passou a janela de renotify
   * (5 min do último toque que de fato saiu). O Telegram segue a cada patch.
   * Usado por `group_mention` (cada menção vai ao Telegram, mas o aparelho não vibra a cada uma).
   */
  pushOnlyAfterRenotifyWindow?: boolean;
};

export const coalesceKeys = {
  newMessage: (conversationId: Id<"conversations">) => `new_message:${conversationId}`,
  groupMention: (groupChatId: Id<"groupChats">) => `group_mention:${groupChatId}`,
  aiDraft: (conversationId: Id<"conversations">) => `ai_draft_pending:${conversationId}`,
};

export const GROUP_MENTION_WINDOW_MS = 10 * 60 * 1000;

/** Fuso da org para os textos do sino (`notificationCopy`); fallback no formatador. */
export async function orgTimeZone(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">
): Promise<string | undefined> {
  return (await ctx.db.get(organizationId))?.settings.timezone;
}

/**
 * Humanos não removidos (inclui `busy`: alerta de repasse é crítico) com direito de responder no inbox — o público de um aviso sem
 * destinatário definido (repasse da IA, follow-up que precisou de gente). Cap
 * de 25 para proteger a transação em orgs grandes.
 *
 * Mora aqui (e não em `handoffs.ts`, onde nasceu) porque o follow-up usa a
 * MESMA regra de destinatário e importar `handoffs.ts` de `lib/` fecharia um
 * ciclo de módulos.
 */
export async function inboxRepliers(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">
): Promise<Doc<"teamMembers">[]> {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) =>
      q.eq("organizationId", organizationId).eq("type", "human")
    )
    .collect();

  return members
    .filter(
      (m) =>
        !isMembershipRevoked(m) &&
        // Pendente (sem conta) não abre o link nem ocupa vaga do cap.
        !!m.userId &&
        hasPermission(
          resolvePermissions(m.role as Role, m.permissions ?? undefined),
          "inbox",
          "reply"
        )
    )
    .slice(0, 25);
}

/**
 * Filtra ids de membros mantendo só os que pertencem à organização informada.
 *
 * Chame SEMPRE antes de notificar com ids vindos do cliente (menções,
 * responsáveis via API): sem isso um usuário da Org A consegue endereçar um
 * membro da Org B e vazar título de tarefa / trecho de comentário para outro
 * tenant — inclusive por e-mail, que não é coberto pelo gate de
 * `createNotification`.
 */
export async function filterMembersOfOrg(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  memberIds: Id<"teamMembers">[]
): Promise<Id<"teamMembers">[]> {
  const allowed: Id<"teamMembers">[] = [];
  for (const memberId of memberIds) {
    const member = await ctx.db.get(memberId);
    // Removido da org não é notificado (nem enxergaria o aviso).
    if (member && member.organizationId === organizationId && !isMembershipRevoked(member)) {
      allowed.push(memberId);
    }
  }
  return allowed;
}

/**
 * Texto do aviso: `copyFor` recebe o idioma de interface de quem RECEBE e devolve o
 * `notificationCopy(…, { locale })` (caminho normal; título/corpo saem gravados nesse idioma).
 * `title`/`body` já prontos ficam para quem não usa o formatador (testes, texto fixo).
 */
export type NotificationCopyFor = (locale: UiLocale) => { title: string; body?: string };
export type NotificationCopyArgs =
  | { title: string; body?: string; copyFor?: NotificationCopyFor }
  | { copyFor: NotificationCopyFor; title?: string; body?: string };

/**
 * Insere uma notificação in-app para um membro, na mesma transação da mutation.
 *
 * Regras:
 * - O membro TEM que ser da organização da notificação (isolamento multi-tenant).
 * - Só notifica membros humanos (o sino é da UI; membros IA não têm feed — P0.2 fora de escopo).
 * - Não notifica o próprio ator (actorId === memberId vira no-op).
 * - Membro removido (`isMembershipRevoked`) ou sem `userId` é recusado (B1).
 * - Respeita `notificationPreferences` do destinatário (opt-out: flag === false pula).
 * - Depois de gravar, a escada de canais (`lib/notificationChannels.ts`): Telegram,
 *   push e o e-mail de reserva (`email`, só para os tipos de rede de segurança).
 *
 * Devolve o id do aviso gravado/atualizado, ou null quando nada foi gravado.
 */
export async function createNotification(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    memberId: Id<"teamMembers">;
    type: NotificationType;
    taskId?: Id<"tasks">;
    handoffId?: Id<"handoffs">;
    conversationId?: Id<"conversations">;
    campaignId?: Id<"campaigns">;
    groupPostId?: Id<"groupPosts">;
    groupChatId?: Id<"groupChats">;
    /** B1: canal de origem (aviso de sessão perdida) — índice da porta "resolvido". */
    channelConfigId?: Id<"channelConfigs">;
    metaConnectionId?: Id<"metaConnections">;
    /** Carga do botão de ação do item (oportunidade de grupo, digest). */
    data?: Record<string, unknown>;
    /**
     * Canal da conversa do aviso (`conversation.channel` no momento da criação):
     * vai para `data.channel` (contrato com o front: ícone do canal). Quem já tem a
     * conversa carregada passa; a porta nunca lê a conversa só para isso.
     */
    channel?: string;
    actorId?: Id<"teamMembers">;
    coalesce?: CoalesceOptions;
    /** Só o sino: sem push nem Telegram (aviso de baixa certeza, ex.: sugestão sem intenção reconhecida). */
    bellOnly?: boolean;
    /** E1: e-mail de reserva (+10/+30 min, só se ainda não lido). Ignorado num patch. */
    email?: EmailFallback;
    /** Doc da org quando o chamador já o leu (escopo da carteira sem releitura). */
    org?: Pick<Doc<"organizations">, "settings"> | null;
  } & NotificationCopyArgs
): Promise<Id<"notifications"> | null> {
  if (args.actorId && args.actorId === args.memberId) return null;
  const member = await ctx.db.get(args.memberId);
  if (!member || member.type !== "human") return null;
  if (member.organizationId !== args.organizationId) return null;
  // B1: removido da org ou pendente de convite (sem conta) não recebe nem acumula.
  if (isMembershipRevoked(member) || !member.userId) return null;
  // Carteira por responsável: o assunto (conversa, repasse, tarefa, sala, número, campanha, lead,
  // agendamento) fora da carteira do destinatário = nada é gravado nem enviado (sino, Telegram,
  // push, e-mail de reserva), como uma preferência desligada. Quem vê tudo não lê nada a mais.
  // O agrupamento abaixo só reaproveita um aviso da MESMA chave (mesmo assunto): a checagem vale para ele.
  const scope = await loadMemberScope(ctx, member, args.org);
  if (!scope.all) {
    const visible = notificationVisibility(ctx, scope, member);
    if (!(await visible({ ...args, data: args.data }))) return null;
  }

  const prefs = await loadMemberPrefs(ctx, args.organizationId, args.memberId);
  const now = Date.now();
  // Idioma de quem recebe: o texto é gravado nele (sino) e o push/Telegram leem o que está gravado.
  const locale = memberUiLocale(member);
  const baseCopy: { title: string; body?: string } = args.copyFor ? args.copyFor(locale) : { title: args.title ?? "", body: args.body };
  // Sino (C1): flag antigo `false` só apaga tipos NÃO acionáveis; acionável sempre registra.
  if (shouldDeliver({ type: args.type, channel: "bell", prefs, now }) !== "deliver") return null;
  const co = args.coalesce;
  const increment = Math.max(1, Math.floor(co?.increment ?? 1));
  if (co) {
    // Uma leitura indexada: a não lida mais nova do membro com esta chave.
    const existing = await ctx.db
      .query("notifications")
      .withIndex("by_member_and_coalesce_and_read", (q) =>
        q.eq("memberId", args.memberId).eq("coalesceKey", co.key).eq("readAt", undefined)
      )
      .order("desc")
      .first();
    const since = typeof existing?.data?.coalescedSince === "number" ? existing.data.coalescedSince : existing?.createdAt;
    const inWindow = existing && (co.windowMs === undefined || now - (since ?? 0) <= co.windowMs);
    if (existing && existing.organizationId === args.organizationId && inWindow) {
      const prevCount = typeof existing.data?.count === "number" ? existing.data.count : 1;
      const count = prevCount + increment;
      const copy = co.render ? co.render(count, locale) : baseCopy;
      // Renotify (E1): o relógio dos 5 min só anda quando o push de fato é agendado
      // (pausa/silêncio/sem aparelho não contam como toque).
      const nextRenotify = nextRenotifyState(existing.data, now);
      const pushAllowed = !co.pushOnlyAfterRenotifyWindow || nextRenotify.pushRenotify;
      const { pushScheduled } = await dispatchNotificationChannels(ctx, {
        organizationId: args.organizationId,
        memberId: args.memberId,
        type: args.type,
        notificationId: existing._id,
        now,
        prefs,
        isPatch: true,
        externalOnPatch: co.telegramOnPatch,
        pushAllowed,
      });
      await ctx.db.patch(existing._id, {
        title: copy.title,
        body: copy.body,
        // `data` do evento ATUAL (ex.: `messageIds` da última janela, que o cartão do
        // Telegram mostra) + contagem acumulada.
        // E1: `pushRenotify` = vibrar de novo (1ª vez ou ≥ 5 min do último toque).
        // Só avança quando este patch de fato empurra (Telegram/push); patch
        // silencioso preserva o estado (senão o relógio dos 5 min andaria sem toque).
        data: {
          ...(args.data ?? {}),
          // O canal acompanha o aviso: o do evento atual, senão o já gravado.
          ...(args.channel !== undefined
            ? { channel: args.channel }
            : typeof existing.data?.channel === "string"
              ? { channel: existing.data.channel }
              : {}),
          count,
          coalescedSince: since ?? existing.createdAt,
          ...(pushScheduled ? nextRenotify : carriedRenotifyState(existing.data)),
        },
        actorId: args.actorId,
        createdAt: now,
      });
      return existing._id;
    }
  }
  const copy = co?.render ? co.render(increment, locale) : baseCopy;

  const notificationId = await ctx.db.insert("notifications", {
    organizationId: args.organizationId,
    memberId: args.memberId,
    type: args.type,
    title: copy.title,
    body: copy.body,
    taskId: args.taskId,
    handoffId: args.handoffId,
    campaignId: args.campaignId,
    groupPostId: args.groupPostId,
    groupChatId: args.groupChatId,
    channelConfigId: args.channelConfigId,
    metaConnectionId: args.metaConnectionId,
    data: co
      ? {
          ...(args.data ?? {}),
          ...(args.channel !== undefined ? { channel: args.channel } : {}),
          count: increment,
          coalescedSince: now,
          pushRenotify: true,
        }
      : args.channel !== undefined
        ? { ...(args.data ?? {}), channel: args.channel }
        : args.data,
    conversationId: args.conversationId,
    actorId: args.actorId,
    createdAt: now,
    ...(co ? { coalesceKey: co.key } : {}),
  });
  const { pushScheduled } = await dispatchNotificationChannels(ctx, {
    organizationId: args.organizationId,
    memberId: args.memberId,
    type: args.type,
    notificationId,
    now,
    prefs,
    isPatch: false,
    email: args.email,
    bellOnly: args.bellOnly,
  });
  // O relógio do renotify só começa quando o push de fato saiu do servidor.
  if (co && pushScheduled) {
    const row = await ctx.db.get(notificationId);
    await ctx.db.patch(notificationId, { data: { ...(row?.data ?? {}), pushRenotifyAt: now } });
  }
  return notificationId;
}

/**
 * B2: lead atribuído a um membro → sino (o e-mail `leadAssigned` continua no
 * chamador). Sem ponteiro de conversa: `data.leadId` (o clique do sino ganha
 * destino no D1). Self-skip/IA/opt-out ficam com `createNotification`.
 */
export async function notifyLeadAssigned(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    leadId: Id<"leads">;
    leadTitle: string;
    memberId: Id<"teamMembers">;
    actor: Pick<Doc<"teamMembers">, "_id" | "name">;
  }
): Promise<void> {
  await createNotification(ctx, {
    organizationId: args.organizationId,
    memberId: args.memberId,
    type: "lead_assigned",
    copyFor: (locale) => notificationCopy({ type: "lead_assigned", leadTitle: args.leadTitle, actorName: args.actor.name }, { locale }),
    data: { leadId: args.leadId },
    actorId: args.actor._id,
  });
}
