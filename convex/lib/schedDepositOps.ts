/**
 * Agenda: prazo do sinal (`schedSettings.deposit`, desligado por padrão). O pedido que a IA registra para pessoa NOVA segura a vaga por N
 * minutos; sem comprovante na conversa, a vaga é solta. Pedido da equipe e de cliente da casa nunca entra aqui (não ganha `deposit`).
 *
 * "Comprovante" = chegou imagem ou arquivo do contato, desde 15 min antes do pedido. É critério de propósito burro: não depende do modelo e
 * erra para o lado de NÃO soltar a vaga. Quem confere se é mesmo um pagamento é a equipe, ao aprovar. "Paguei" em texto não segura.
 *
 * Quem dispara: tarefas agendadas pela porta na criação (`internalRemind`, `internalDue`), o job horário como rede e a entrada de mídia
 * (`maybeRecordDepositReceipt`). Tudo é relido no disparo; repetir não muda nada. As escritas do agendamento são da porta.
 */
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { modulesOf } from "./orgModules";
import { notifyDepositReceipt, notifyProposalsExpired, professionalMemberIds } from "./schedApprovalNotify";
import { recordAppointmentAudit } from "./schedBookingEffects";
import { type AppointmentDoc, type AppointmentId, expireProposalCore, isDepositOpen, isDepositOverdue, patchDepositCore } from "./schedBookingOps";
import { DEPOSIT_RECEIPT_LOOKBACK_MS } from "./schedConstants";
import { enqueueAgendaCustomerMessage } from "./schedCustomerNoticeQueue";
import { readContactAppointmentsFrom } from "./schedRead";
import { type ResolvedDeposit, resolveSchedSettings } from "./schedSettingsDefaults";
import { safeTimezone } from "./promptDateTime";

type ReadCtx = { db: QueryCtx["db"] };
const RECEIPT_SCAN = 200;
/** Comprovante atrasado: até isto depois de a vaga ser solta a equipe ainda é avisada. */
const LATE_RECEIPT_MS = 24 * 60 * 60_000;

/** Imagem ou arquivo que pode ser um comprovante (figurinha, áudio, vídeo e mensagem importada do histórico não são). */
export function isReceiptMedia(m: { contentType: string; metadata?: Record<string, unknown> }): boolean {
  if (m.contentType !== "image" && m.contentType !== "file") return false;
  const kind = m.metadata?.bridgeType;
  return kind !== "sticker" && kind !== "video" && kind !== "audio" && m.metadata?.importedFromHistory !== true;
}

/** A mídia mais recente do cliente nesta conversa desde `since`. */
export async function findDepositReceipt(ctx: ReadCtx, conversationId: Id<"conversations"> | undefined, since: number): Promise<{ at: number; messageId: Id<"messages"> } | null> {
  if (!conversationId) return null;
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).gte("createdAt", since))
    .order("desc")
    .take(RECEIPT_SCAN);
  const hit = rows.find((m) => m.direction === "inbound" && !m.isInternal && isReceiptMedia(m));
  return hit ? { at: hit.createdAt, messageId: hit._id } : null;
}

/** O prazo do sinal vale para este pedido agora? (ligado, e o pedido nasceu depois de ligar) */
export const depositApplies = (a: Pick<AppointmentDoc, "createdAt">, d: ResolvedDeposit | undefined): d is ResolvedDeposit => d !== undefined && a.createdAt >= d.from;

async function load(ctx: MutationCtx, appointmentId: AppointmentId): Promise<{ a: AppointmentDoc; org: Doc<"organizations">; deposit: ResolvedDeposit | undefined } | null> {
  const a = await ctx.db.get(appointmentId);
  if (!a || !a.deposit) return null;
  const org = await ctx.db.get(a.organizationId);
  if (!org || !modulesOf(org).scheduling) return null;
  const doc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId)).first();
  return { a, org, deposit: resolveSchedSettings(doc).deposit };
}

/** Grava "comprovante a conferir" (no prazo) ou "chegou depois de solta" (`late`) e avisa a equipe uma vez. */
async function recordReceipt(ctx: MutationCtx, a: AppointmentDoc, org: Doc<"organizations">, receipt: { at: number; messageId: Id<"messages"> }, late: boolean, now: number): Promise<void> {
  await patchDepositCore(ctx, a, late ? { lateReceiptAt: receipt.at, lateReceiptMessageId: receipt.messageId } : { receiptAt: receipt.at, receiptMessageId: receipt.messageId }, now);
  await recordAppointmentAudit(ctx, {
    appointment: a,
    action: "update",
    actor: { type: "system", via: "job" },
    severity: "low",
    description: late ? "Comprovante chegou depois de a vaga ser liberada: responda ao cliente e marque de novo" : "Chegou uma imagem ou arquivo do cliente: comprovante a conferir",
    metadata: { statusChange: false, depositReceipt: late ? "late" : "arrived", messageId: receipt.messageId },
    now,
  });
  await notifyDepositReceipt(ctx, { appointment: a, tz: safeTimezone(org.settings.timezone), late });
}

/** Fim do prazo: com comprovante na conversa não solta (e avisa a equipe); sem, a vaga cai pela porta, com o grupo junto. */
export async function depositDueCore(ctx: MutationCtx, args: { appointmentId: AppointmentId; now: number }): Promise<"expired" | "receipt" | "noop"> {
  const loaded = await load(ctx, args.appointmentId);
  if (!loaded || !isDepositOverdue(loaded.a, args.now) || !depositApplies(loaded.a, loaded.deposit)) return "noop";
  const { a, org } = loaded;
  const receipt = await findDepositReceipt(ctx, a.conversationId, a.createdAt - DEPOSIT_RECEIPT_LOOKBACK_MS);
  if (receipt) {
    await recordReceipt(ctx, a, org, receipt, false, args.now);
    return "receipt";
  }
  if (!(await expireProposalCore(ctx, { organizationId: a.organizationId, appointmentId: a._id, now: args.now, noReceipt: true }))) return "noop";
  await notifyProposalsExpired(ctx, { organizationId: a.organizationId, count: 1, professionalIds: await professionalMemberIds(ctx, a) });
  return "expired";
}

/** Lembrete ao cliente antes do fim do prazo: pela porta única dos avisos, com o aceite da organização. */
export async function depositRemindCore(ctx: MutationCtx, args: { appointmentId: AppointmentId; now: number }): Promise<"queued" | "receipt" | "noop"> {
  const loaded = await load(ctx, args.appointmentId);
  if (!loaded || !isDepositOpen(loaded.a) || !depositApplies(loaded.a, loaded.deposit) || loaded.deposit.remindMin === undefined) return "noop";
  const { a, org } = loaded;
  if (a.deposit!.remindedAt !== undefined || a.deposit!.dueAt <= args.now) return "noop";
  const receipt = await findDepositReceipt(ctx, a.conversationId, a.createdAt - DEPOSIT_RECEIPT_LOOKBACK_MS);
  if (receipt) {
    await recordReceipt(ctx, a, org, receipt, false, args.now);
    return "receipt";
  }
  const queued = await enqueueAgendaCustomerMessage(ctx, {
    appointment: a,
    classification: { event: "deposit_reminder", proposal: false, fromPending: false },
    actorVia: "job",
    now: args.now,
    delayMs: 0,
  });
  if (!queued) return "noop";
  await patchDepositCore(ctx, a, { remindedAt: args.now }, args.now);
  return "queued";
}

/** Mídia do cliente: vale para todo pedido dele que espera o sinal; e, se a vaga já foi solta, chama a equipe (nunca remarca sozinha). */
export async function depositReceiptCore(ctx: MutationCtx, args: { appointmentId: AppointmentId; messageId: Id<"messages">; now: number }): Promise<"arrived" | "late" | "noop"> {
  const loaded = await load(ctx, args.appointmentId);
  const m = await ctx.db.get(args.messageId);
  if (!loaded || !m || m.organizationId !== loaded.a.organizationId) return "noop";
  const { a, org } = loaded;
  const receipt = { at: m.createdAt, messageId: m._id };
  if (isDepositOpen(a)) {
    await recordReceipt(ctx, a, org, receipt, false, args.now);
    return "arrived";
  }
  if (!isLateCandidate(a, args.now)) return "noop";
  await recordReceipt(ctx, a, org, receipt, true, args.now);
  return "late";
}

const isLateCandidate = (a: AppointmentDoc, now: number): boolean =>
  a.deposit?.expiredAt !== undefined &&
  a.deposit.lateReceiptAt === undefined &&
  now - a.deposit.expiredAt <= LATE_RECEIPT_MS &&
  (a.status === "pending_approval" || a.status === "cancelled");

/**
 * Gancho da ENTRADA (`conversations.internalReceiveMessage`). Fora de imagem/arquivo não lê nada; senão, uma leitura indexada dos
 * agendamentos do contato. Só agenda (`internalReceipt`): nunca derruba nem atrasa o recebimento da mensagem.
 */
export async function maybeRecordDepositReceipt(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; contactId: Id<"contacts"> | undefined; messageId: Id<"messages">; contentType: string; metadata?: Record<string, unknown>; now: number }
): Promise<void> {
  if (!args.contactId || !isReceiptMedia(args)) return;
  try {
    const org = await ctx.db.get(args.organizationId);
    if (!org || !modulesOf(org).scheduling) return;
    const rows = await readContactAppointmentsFrom(ctx, args.organizationId, args.contactId, args.now - LATE_RECEIPT_MS, ["pending_approval", "cancelled"], 50);
    for (const a of rows) {
      if (!a.deposit || !(isDepositOpen(a) || isLateCandidate(a, args.now))) continue;
      await ctx.scheduler.runAfter(0, internal.schedulingDeposit.internalReceipt, { appointmentId: a._id, messageId: args.messageId });
    }
  } catch (e) {
    console.error(`[sched-deposit] receipt hook failed org=${args.organizationId} error=${e instanceof Error ? e.name : typeof e}`);
  }
}
