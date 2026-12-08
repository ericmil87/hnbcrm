/**
 * Agenda v2 (D1) — estado da agenda POR CONVERSA (`schedConversationState`): ofertas (`h1`…), contador de
 * "horário tomado" e teto de consultas por hora. Único arquivo do D1 que ESCREVE nessa tabela. Não cita nenhuma
 * tabela de agendamento (guard `schedulingPort.test.ts`: `patch` só em arquivo que não cita `schedAppointments`).
 *
 * A linha é compartilhada com a interpretação da mensagem do humano (campo `proposal`, outro PR): toda escrita
 * aqui faz PATCH só dos campos do D1; nunca `replace`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { AppointmentId } from "./schedBookingOps";
import { markShown, type OffersState } from "./schedOffers";
import { offersShownInText } from "./schedOfferShown";
import { assertValidTimezone } from "./schedTime";

type StateDoc = Doc<"schedConversationState">;

export async function loadConversationState(ctx: { db: QueryCtx["db"] }, conversationId: Id<"conversations">): Promise<StateDoc | null> {
  return await ctx.db
    .query("schedConversationState")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .first();
}

export function offersStateOf(doc: StateDoc | null): OffersState {
  return { offerSeq: doc?.offerSeq ?? 0, offers: doc?.offers ?? [] };
}

export type StatePatch = {
  offers?: OffersState;
  slotTakenCount?: number;
  findCalls?: { windowStart: number; count: number };
  /** Instante da recusa `pedido_de_grupo` (a IA perguntou quantas pessoas são). */
  groupAskedAt?: number;
  /** Apaga `groupAskedAt`: uma busca foi ACEITA, o laço da pergunta terminou e a rede de grupo volta ao normal. */
  clearGroupAsked?: boolean;
  /** B3: intenção de cancelar/desistir emitida (substitui a anterior) e o contador de códigos `c{n}`. */
  pendingCancel?: PendingCancel;
  cancelSeq?: number;
  /** B3: apaga a intenção (consumida, vencida ou o alvo mudou). */
  clearPendingCancel?: boolean;
};

/** B3: intenção de cancelar (`cancel`) ou desistir do pedido pendente (`withdraw`), aguardando a confirmação do cliente. */
export type PendingCancel = {
  appointmentId: AppointmentId;
  at: number;
  code: string;
  kind: "cancel" | "withdraw";
  startTime: number;
  expiresAt: number;
  shownAt?: number;
};

/** A intenção completa (gravada por este PR) ou `null` (ausente, ou o formato antigo sem código). */
export function pendingCancelOf(doc: StateDoc | null): PendingCancel | null {
  const p = doc?.pendingCancel;
  if (!p || p.code === undefined || p.kind === undefined || p.startTime === undefined || p.expiresAt === undefined) return null;
  return { appointmentId: p.appointmentId, at: p.at, code: p.code, kind: p.kind, startTime: p.startTime, expiresAt: p.expiresAt, ...(p.shownAt !== undefined ? { shownAt: p.shownAt } : {}) };
}

/** Cria a linha (organização e conversa já conferidas por quem chama) ou altera só os campos do D1. */
export async function saveConversationState(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; conversationId: Id<"conversations">; existing: StateDoc | null; patch: StatePatch; now: number }
): Promise<void> {
  const { existing, patch, now } = args;
  if (existing) {
    await ctx.db.patch(existing._id, {
      ...(patch.offers ? { offerSeq: patch.offers.offerSeq, offers: patch.offers.offers as StateDoc["offers"] } : {}),
      ...(patch.slotTakenCount !== undefined ? { slotTakenCount: patch.slotTakenCount } : {}),
      ...(patch.findCalls ? { findCalls: patch.findCalls } : {}),
      ...(patch.groupAskedAt !== undefined ? { groupAskedAt: patch.groupAskedAt } : patch.clearGroupAsked ? { groupAskedAt: undefined } : {}),
      ...(patch.pendingCancel ? { pendingCancel: patch.pendingCancel } : patch.clearPendingCancel ? { pendingCancel: undefined } : {}),
      ...(patch.cancelSeq !== undefined ? { cancelSeq: patch.cancelSeq } : {}),
      updatedAt: now,
    });
    return;
  }
  await ctx.db.insert("schedConversationState", {
    organizationId: args.organizationId,
    conversationId: args.conversationId,
    offerSeq: patch.offers?.offerSeq ?? 0,
    offers: (patch.offers?.offers ?? []) as StateDoc["offers"],
    ...(patch.slotTakenCount !== undefined ? { slotTakenCount: patch.slotTakenCount } : {}),
    ...(patch.findCalls ? { findCalls: patch.findCalls } : {}),
    ...(patch.groupAskedAt !== undefined ? { groupAskedAt: patch.groupAskedAt } : {}),
    ...(patch.pendingCancel ? { pendingCancel: patch.pendingCancel } : {}),
    ...(patch.cancelSeq !== undefined ? { cancelSeq: patch.cancelSeq } : {}),
    updatedAt: now,
  });
}

/**
 * Marca que a recusa `pedido_de_grupo` foi emitida nesta conversa (revisão do PR #217: saída do laço). Sem a marca, a pergunta da IA
 * que não casa com `ASKED_HOW_MANY` ("A Carla também vai fazer a aula com você?") fazia a busca seguinte com `people: 1` ser recusada
 * de novo até o repasse. Com a marca (6 h), a busca seguinte vale como vier e só conta o que o cliente disse DEPOIS da pergunta.
 */
export async function markGroupAsked(ctx: MutationCtx, args: { organizationId: Id<"organizations">; conversationId: Id<"conversations">; now: number }): Promise<void> {
  const conversation = await ctx.db.get(args.conversationId);
  if (!conversation || conversation.organizationId !== args.organizationId) return;
  const existing = await loadConversationState(ctx, args.conversationId);
  if (existing && existing.organizationId !== args.organizationId) return;
  await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing, patch: { groupAskedAt: args.now }, now: args.now });
}

/**
 * Registra que o cliente VIU as ofertas citadas em `text`: chamada SÓ quando a mensagem sai de fato (commit da resposta
 * do atendente em autopilot, aprovação do rascunho). Grava `shownAt = now` nas ofertas ainda não mostradas cujo dia e
 * hora aparecem no texto (`offersShownInText`). Turno que falhou e rascunho descartado nunca passam por aqui, então suas
 * ofertas nunca valem. Custo para quem não usa agenda: 1 leitura indexada (`by_conversation`).
 */
export async function markOffersShownFromText(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; conversationId: Id<"conversations">; text: string; now: number }
): Promise<number> {
  const state = await loadConversationState(ctx, args.conversationId);
  if (!state || state.organizationId !== args.organizationId) return 0;
  const pending = state.offers.filter((o) => o.shownAt === undefined && args.now < o.expiresAt);
  // B3: a pergunta "você confirma o cancelamento do horário de X?" também precisa ter SAÍDO (mesma prova da oferta).
  const intent = pendingCancelOf(state);
  const intentPending = intent !== null && intent.shownAt === undefined && args.now < intent.expiresAt;
  if (pending.length === 0 && !intentPending) return 0;
  const org = await ctx.db.get(args.organizationId);
  if (!org) return 0;
  let tz = "America/Sao_Paulo";
  try {
    tz = assertValidTimezone(org.settings.timezone);
  } catch {
    // fuso inválido: segue no padrão do produto
  }
  const shown = pending.length > 0 ? offersShownInText(offersStateOf(state), args.text, { now: args.now, tz }) : new Set<string>();
  // A intenção vira "oferta" de um horário só (o horário do agendamento a cancelar): o mesmo leitor diz se a mensagem o cita.
  const intentShown =
    intentPending &&
    offersShownInText({ offerSeq: 0, offers: [{ code: intent.code, batch: 0, serviceId: "" as never, startTime: intent.startTime, resourceIds: [], issuedAt: intent.at, expiresAt: intent.expiresAt }] }, args.text, { now: args.now, tz }).size > 0;
  if (shown.size === 0 && !intentShown) return 0;
  await saveConversationState(ctx, {
    organizationId: args.organizationId,
    conversationId: args.conversationId,
    existing: state,
    patch: {
      ...(shown.size > 0 ? { offers: markShown(offersStateOf(state), shown, args.now) } : {}),
      ...(intentShown ? { pendingCancel: { ...intent, shownAt: args.now } } : {}),
    },
    now: args.now,
  });
  return shown.size + (intentShown ? 1 : 0);
}
