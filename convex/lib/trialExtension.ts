/**
 * Prorrogação de teste pelo painel /admin (regras puras). Quem grava é `platformAdmin.extendTrial`,
 * e só pela porta do plano (`applySubscriptionChange`, `source:"ops"`).
 *
 * Quem pode: org com `billing.status` `trial` (rodando ou vencida e ainda não movida pelo cron) ou
 * `read_only` que NUNCA pagou (é o que o cron `internalBillingTick` faz com o teste vencido; reabrir
 * volta a `trial`). Nunca: sem `billing`, `legacy`, `quiet`, `active`, `past_due`, `canceled`, ou
 * `read_only` de quem já pagou (modo leitura decidido por humano, não por teste vencido).
 * Fim novo = `max(agora, fim efetivo atual) + dias`; teto de 60 dias no total por org.
 */
import type { Doc } from "../_generated/dataModel";
import { trialEndOf } from "./entitlements";

export const TRIAL_EXTENSION_DAYS = [3, 7, 14, 30] as const;
export type TrialExtensionDays = (typeof TRIAL_EXTENSION_DAYS)[number];
/** Teto de dias concedidos por org, somando todas as prorrogações. */
export const TRIAL_EXTENSION_MAX_TOTAL_DAYS = 60;
export const TRIAL_EXTENSION_REASON_MAX = 200;
export const TRIAL_NOTICE_THRESHOLDS = [7, 3, 1] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

type BillingLike = NonNullable<Doc<"organizations">["billing"]>;

export type TrialExtensionVerdict =
  | { ok: true; reopen: boolean; newEnd: number; previousEnd: number | null; totalDays: number; count: number }
  | { ok: false; code: "no_billing" | "legacy" | "quiet" | "paying" | "canceled" | "paid_read_only" | "manual_read_only" | "no_plan" | "bad_days" | "cap"; message: string };

export function isValidExtensionDays(days: number): days is TrialExtensionDays {
  return (TRIAL_EXTENSION_DAYS as readonly number[]).includes(days);
}

/** Quanto ainda dá para conceder (0 se estourou). */
export function remainingExtensionDays(b: Pick<BillingLike, "trialExtensions"> | null | undefined): number {
  return Math.max(0, TRIAL_EXTENSION_MAX_TOTAL_DAYS - (b?.trialExtensions?.totalDays ?? 0));
}

/**
 * Decide se (e como) a prorrogação vale. `everPaid`: a org tem alguma fatura paga (só importa em
 * `read_only`). Pura: o mesmo veredito alimenta o `canExtend` das listas e a mutation.
 */
export function evaluateTrialExtension(
  billing: BillingLike | null | undefined,
  args: { days: number; now: number; everPaid: boolean },
): TrialExtensionVerdict {
  if (!isValidExtensionDays(args.days)) return { ok: false, code: "bad_days", message: "Escolha 3, 7, 14 ou 30 dias." };
  if (!billing) return { ok: false, code: "no_billing", message: "Esta organização não tem plano cadastrado (conta antiga): não há teste para prorrogar." };
  if (billing.status === "legacy") return { ok: false, code: "legacy", message: "Conta legada (sem cobrança): não há teste para prorrogar." };
  if (billing.quiet === true) return { ok: false, code: "quiet", message: "Conta VIP (sem avisos de cobrança): o teste não é prorrogado por aqui." };
  if (billing.status === "active" || billing.status === "past_due") {
    return { ok: false, code: "paying", message: "A organização já é assinante: não há teste para prorrogar." };
  }
  if (billing.status === "canceled") return { ok: false, code: "canceled", message: "Assinatura cancelada: só dá para prorrogar um teste, não reativar a conta." };
  if (!billing.plan || billing.trialEndsAt === undefined) {
    return { ok: false, code: "no_plan", message: "Esta organização nunca teve um teste registrado." };
  }
  if (billing.status === "read_only" && args.everPaid) {
    return { ok: false, code: "paid_read_only", message: "Organização em modo leitura que já pagou antes: não é um teste vencido." };
  }
  // O cron só move para leitura DEPOIS do fim do teste: leitura com o fim no futuro foi posta à mão (ops).
  if (billing.status === "read_only" && (trialEndOf(billing) ?? 0) > args.now) {
    return {
      ok: false,
      code: "manual_read_only",
      message: "Organização em modo leitura definido manualmente (o teste ainda não tinha acabado): não é um teste vencido.",
    };
  }
  const total = billing.trialExtensions?.totalDays ?? 0;
  if (total + args.days > TRIAL_EXTENSION_MAX_TOTAL_DAYS) {
    const left = remainingExtensionDays(billing);
    return {
      ok: false,
      code: "cap",
      message:
        left > 0
          ? `Limite de ${TRIAL_EXTENSION_MAX_TOTAL_DAYS} dias de prorrogação por organização: já foram concedidos ${total}, restam ${left}.`
          : `Limite de ${TRIAL_EXTENSION_MAX_TOTAL_DAYS} dias de prorrogação por organização já atingido.`,
    };
  }
  const previousEnd = trialEndOf(billing) ?? null;
  const newEnd = Math.max(args.now, previousEnd ?? 0) + args.days * DAY_MS;
  return {
    ok: true,
    reopen: billing.status === "read_only",
    newEnd,
    previousEnd,
    totalDays: total + args.days,
    count: (billing.trialExtensions?.count ?? 0) + 1,
  };
}

/**
 * Carimbos `trialNotices` depois da prorrogação: os limiares que o NOVO prazo já cruzou ficam
 * marcados (não avisam de imediato), os de futuro voltam a valer (o cron avisa de novo perto do
 * fim novo; a chave de dedupe do aviso já inclui o `trialEndsAt`). Mesma regra de `dueTrialNotices`.
 */
export function noticesAfterExtension(newEnd: number, now: number): number[] {
  const daysLeft = Math.ceil((newEnd - now) / DAY_MS);
  return TRIAL_NOTICE_THRESHOLDS.filter((d) => daysLeft <= d);
}

/** Fim efetivo do teste (`trialEndOf`) e dias restantes arredondados para cima (≤ 0 = vencido). */
export function trialDaysLeft(billing: BillingLike | null | undefined, now: number): { end: number | null; daysLeft: number | null } {
  const end = billing?.status === "trial" || billing?.status === "read_only" ? (trialEndOf(billing) ?? null) : null;
  return { end, daysLeft: end === null ? null : Math.ceil((end - now) / DAY_MS) };
}

/**
 * Resumo de elegibilidade para as telas (`listTrials`, `getOrganization`): a MESMA regra de
 * `evaluateTrialExtension` (com o menor prazo permitido, 3 dias), para a UI nunca recalcular.
 * `now` ausente/inválido = `canExtend:false`.
 */
export function trialExtensionSummary(
  billing: BillingLike | null | undefined,
  args: { now: number | undefined; everPaid: boolean },
): { canExtend: boolean; extensionCount: number; extensionDays: number; extensionRemainingDays: number } {
  const now = args.now;
  const verdict =
    now !== undefined && Number.isFinite(now) && now > 0
      ? evaluateTrialExtension(billing, { days: TRIAL_EXTENSION_DAYS[0], now, everPaid: args.everPaid })
      : null;
  return {
    canExtend: verdict?.ok === true,
    extensionCount: billing?.trialExtensions?.count ?? 0,
    extensionDays: billing?.trialExtensions?.totalDays ?? 0,
    extensionRemainingDays: remainingExtensionDays(billing),
  };
}
