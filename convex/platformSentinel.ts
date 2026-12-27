/**
 * Sentinela de PLATAFORMA: avisa o dono do HNBCRM por e-mail (env
 * `PLATFORM_ALERT_EMAIL`, porta `lib/platformAlert.ts`) quando uma dependência
 * externa ou uma fila crítica falha. Nada aqui muda dado de cliente: só lê e
 * grava `platformAlerts` (estado/dedupe). Nos e-mails, no máximo nome de org e
 * contagens; nunca chave, telefone, e-mail ou texto de mensagem.
 *
 * - `internalProbeTick` (cron 15 min, action): sondas HTTP — OpenRouter
 *   `/key` (+ `/credits` com chave de gestão), Whisper `/health`,
 *   LibreTranslate `/languages`, Asaas (1º tick de cada hora, por carimbo: chave +
 *   webhook deste deployment desligado/interrompido/ausente; 1º tick com hora UTC
 *   >= 12 de cada dia agenda `internalRenewalCheck`).
 * - `internalRenewalCheck` (diária, action): renovação parada (ciclo vencido há
 *   > 48 h) e pagamento do Asaas não processado. Só detecção.
 * - O mesmo carimbo diário agenda `billingCron.internalManualPaidCheck` ("pago até" manual chegando ou vencido):
 *   mora lá porque carimba o marco pela porta do plano, que este arquivo não pode usar.
 * - `internalScanTick` (cron 30 min, mutation): saída presa, transcrição presa,
 *   rajada de erros de IA, webhook do Asaas falhando, atraso com carência
 *   vencida, canais bridge caídos.
 * - `internalRecordBridgeProbeRound`: chamado pelo cron "channel health" com o
 *   placar da rodada (gateway do bridge fora do ar).
 * - `internalNoteLlmFailure`: falha REAL (401/402/403) da OpenRouter com a
 *   chave da plataforma (gancho em `lib/platformLlmFailure.ts`).
 * - Teste de entrega: `opsTranscription:internalPlatformAlertTest` (mesma porta).
 *
 * Desligada quando `CRONS_DISABLED=1` (DEV), sem `PLATFORM_ALERT_EMAIL` ou com
 * `RESEND_TEST_MODE=true` (o e-mail não sairia).
 */
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { cronsDisabled } from "./lib/cronGuard";
import { platformAlert, platformCondition } from "./lib/platformAlert";
import {
  AsaasError,
  asaasWebhookUrl,
  getAccountName,
  isAsaasEnabled,
  listSubscriptionPaymentsPage,
  listWebhooks,
  type AsaasPaymentStatusRow,
} from "./lib/asaasApi";
import { configTransport } from "./lib/channelTransport";
import { PAST_DUE_GRACE_MS, pastDueGraceExpired } from "./lib/billingPeriod";
import { manualPaidCoversEnded } from "./lib/manualPaid";
import { maskDigitRuns } from "./lib/telegramFormat";
import {
  billingWatchExcluded,
  evaluateAsaasWebhook,
  paidLongAgo,
  PAID_NOT_PROCESSED_AFTER_MS,
  pastDueSettledInAsaas,
  pickRotating,
  RENEWAL_CHECK_BREAKER,
  RENEWAL_CHECK_TIME_BUDGET_MS,
  RENEWAL_CHECK_HOUR_UTC,
  RENEWAL_CHECK_MAX_PAGES,
  RENEWAL_CHECK_MAX_SUBSCRIPTIONS,
  RENEWAL_CHECK_PAGE_SIZE,
  RENEWAL_LOOKBACK_MS,
  renewalVerdict,
  DEFAULT_LLM_ERROR_BURST,
  DEFAULT_OPENROUTER_LOW_BALANCE_USD,
  DEFAULT_STUCK_OUTBOUND_MIN,
  PROBE_TIMEOUT_MS,
  bridgeProbeRoundFailing,
  envNumber,
  evaluateOpenRouterCredits,
  evaluateOpenRouterKey,
  formatUsd,
  isStuckOutbound,
  isStuckTranscription,
  STUCK_OUTBOUND_AFTER_MS,
  summarizeNames,
} from "./lib/platformSentinel";

const HOUR = 3_600_000;
/** Lembrete de avisos (não críticos) no máximo 2× por dia. */
const WARNING_THROTTLE_MS = 12 * HOUR;
/** Mensagens recentes lidas por varredura (I/O: ~300 docs a cada 30 min). */
const SCAN_MESSAGES = 300;
/** Evento do Asaas `pending` há mais que isso: o processamento parou. */
const ASAAS_PENDING_STUCK_MS = 2 * HOUR;
/** Canal bridge caído há mais que isso sai do resumo (abandonado). */
const LOST_CHANNEL_MAX_AGE_MS = 7 * 24 * HOUR;

/** Sentinela ligada neste deployment? */
export function platformAlertsEnabled(): boolean {
  if (!process.env.PLATFORM_ALERT_EMAIL?.trim()) return false;
  return process.env.RESEND_TEST_MODE !== "true";
}

// ── Falha real de IA (gancho) ───────────────────────────────────────────────

export const internalNoteLlmFailure = internalMutation({
  args: { status: v.union(v.literal(401), v.literal(402)) },
  returns: v.null(),
  handler: async (ctx, args) => {
    // A sonda periódica já está alertando o mesmo incidente (com "resolvido"):
    // não manda um 2º crítico pelo gancho.
    const probeKind = args.status === 402 ? "openrouter_no_balance" : "openrouter_key_invalid";
    const probeRow = await ctx.db
      .query("platformAlerts")
      .withIndex("by_kind", (q) => q.eq("kind", probeKind))
      .unique();
    if (probeRow?.activeSince !== undefined) return null;
    if (args.status === 402) {
      await platformAlert(ctx, {
        kind: "openrouter_no_credit",
        severity: "critical",
        title: "OpenRouter sem crédito: a IA da plataforma está falhando",
        detail:
          "Uma chamada real de IA (atendente, copiloto, tradução, grupos ou onboarding) com a chave da plataforma recebeu HTTP 402 da OpenRouter (crédito insuficiente).",
        howToFix:
          "Recarregue o crédito em openrouter.ai/settings/credits (e confira o limite da chave em openrouter.ai/settings/keys).",
        fallback:
          "Enquanto isso o atendente IA falha e cria repasses para humanos; orgs com chave própria (BYO) não são afetadas.",
      });
    } else {
      await platformAlert(ctx, {
        kind: "openrouter_auth",
        severity: "critical",
        title: "OpenRouter recusou a chave da plataforma",
        detail: "Uma chamada real de IA com a chave da plataforma recebeu HTTP 401 da OpenRouter (chave inválida ou revogada).",
        howToFix:
          "Gere uma chave nova em openrouter.ai/settings/keys e rode: npx convex env set --prod OPENROUTER_API_KEY <chave>.",
        fallback: "Enquanto isso o atendente IA falha e cria repasses para humanos; orgs BYO não são afetadas.",
      });
    }
    return null;
  },
});

// ── Sondas externas (cron 15 min) ───────────────────────────────────────────

const verdictValidator = v.union(v.literal("ok"), v.literal("invalid"), v.literal("unknown"));

async function probe(
  url: string,
  init?: RequestInit
): Promise<{ status: number; body: unknown } | { status: 0; body: null }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

export const internalProbeTick = internalAction({
  args: {},
  returns: v.object({ skipped: v.boolean() }),
  handler: async (ctx) => {
    if (cronsDisabled() || !platformAlertsEnabled()) return { skipped: true };
    // Relógio lido no INÍCIO (as sondas abaixo levam até 10 s cada) e carimbo por hora/dia: o cron de
    // 15 min tem fase fixa desde o deploy, então "minuto < 15" ou "hora == 12" lidos depois poderiam
    // nunca bater. O 1º tick de cada hora faz a sonda do Asaas; o 1º tick com hora UTC >= 12 de um dia
    // ainda não carimbado agenda a verificação de renovação (carimbo e agendamento na mesma mutation).
    const startedAt = Date.now();
    const asaasSlots: { hourly: boolean; daily: boolean } = isAsaasEnabled()
      ? await ctx.runMutation(internal.platformSentinel.internalClaimAsaasSlots, { now: startedAt })
      : { hourly: false, daily: false };
    const obs: {
      openrouterKey?: "ok" | "invalid" | "unknown";
      openrouterKeyRemainingUsd?: number | null;
      openrouterKeyStatus?: number;
      credits?: "ok" | "invalid" | "unknown";
      creditsBalanceUsd?: number;
      whisperOk?: boolean;
      libreOk?: boolean;
      asaas?: "ok" | "invalid" | "unknown";
      asaasWebhook?: "ok" | "missing" | "disabled" | "interrupted" | "unknown";
    } = {};

    const orKey = process.env.OPENROUTER_API_KEY?.trim();
    if (orKey) {
      const r = await probe("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${orKey}` } });
      const verdict = evaluateOpenRouterKey(r.status, r.body);
      obs.openrouterKey = verdict.kind;
      if (verdict.kind === "ok") obs.openrouterKeyRemainingUsd = verdict.remainingUsd;
      if (verdict.kind === "invalid") obs.openrouterKeyStatus = verdict.status;
    }
    const mgmtKey = process.env.OPENROUTER_MANAGEMENT_KEY?.trim();
    if (mgmtKey) {
      const r = await probe("https://openrouter.ai/api/v1/credits", { headers: { Authorization: `Bearer ${mgmtKey}` } });
      const verdict = evaluateOpenRouterCredits(r.status, r.body);
      obs.credits = verdict.kind;
      if (verdict.kind === "ok") obs.creditsBalanceUsd = verdict.balanceUsd;
    }
    const whisperUrl = process.env.WHISPER_SERVICE_URL?.trim();
    if (whisperUrl) {
      const r = await probe(`${whisperUrl.replace(/\/$/, "")}/health`);
      // Só rede/timeout/5xx contam como "fora" (404/401 seria config, não queda).
      obs.whisperOk = !(r.status === 0 || r.status >= 500);
    }
    const libreUrl = process.env.LIBRETRANSLATE_URL?.trim();
    if (libreUrl) {
      const r = await probe(`${libreUrl.replace(/\/$/, "")}/languages`);
      obs.libreOk = !(r.status === 0 || r.status >= 500);
    }
    // Asaas: 1×/hora (1º tick da hora, pelo carimbo) — a chave raramente muda.
    if (asaasSlots.hourly) {
      try {
        await getAccountName();
        obs.asaas = "ok";
      } catch (e) {
        obs.asaas = e instanceof AsaasError && (e.status === 401 || e.status === 403) ? "invalid" : "unknown";
      }
      // Webhook deste deployment: some, desligado ou com a fila interrompida = nada chega do Asaas.
      // Falha de leitura (rede, 5xx, chave recusada) = desconhecido: não abre nem fecha.
      const site = process.env.CONVEX_SITE_URL?.trim();
      if (site) {
        try {
          obs.asaasWebhook = evaluateAsaasWebhook(await listWebhooks(), asaasWebhookUrl(site));
        } catch {
          obs.asaasWebhook = "unknown";
        }
      }
    }
    await ctx.runMutation(internal.platformSentinel.internalApplyProbes, obs);
    return { skipped: false };
  },
});

/** Linhas de carimbo em `platformAlerts` (só `lastObservedAt`; nunca viram e-mail). */
const STAMP_ASAAS_HOUR = "stamp_asaas_probe_hour";
const STAMP_RENEWAL_DAY = "stamp_asaas_renewal_day";

async function claimStamp(ctx: MutationCtx, kind: string, slot: number, now: number): Promise<boolean> {
  const row = await ctx.db
    .query("platformAlerts")
    .withIndex("by_kind", (q) => q.eq("kind", kind))
    .unique();
  if (row?.lastObservedAt !== undefined && row.lastObservedAt >= slot) return false;
  if (row) await ctx.db.patch(row._id, { lastObservedAt: slot, updatedAt: now });
  else await ctx.db.insert("platformAlerts", { kind, suppressedCount: 0, lastObservedAt: slot, updatedAt: now });
  return true;
}

/**
 * Carimbo da sonda horária do Asaas e da verificação diária de renovação. A diária é AGENDADA aqui,
 * na mesma transação do carimbo: dois ticks concorrentes nunca agendam duas vezes.
 */
export const internalClaimAsaasSlots = internalMutation({
  args: { now: v.number() },
  returns: v.object({ hourly: v.boolean(), daily: v.boolean() }),
  handler: async (ctx, { now }) => {
    const hourly = await claimStamp(ctx, STAMP_ASAAS_HOUR, Math.floor(now / HOUR) * HOUR, now);
    let daily = false;
    if (new Date(now).getUTCHours() >= RENEWAL_CHECK_HOUR_UTC) {
      daily = await claimStamp(ctx, STAMP_RENEWAL_DAY, Math.floor(now / (24 * HOUR)) * 24 * HOUR, now);
      // Verificação de renovação (só detecção) em ação própria: falha dela não derruba as sondas.
      if (daily) await ctx.scheduler.runAfter(0, internal.platformSentinel.internalRenewalCheck, {});
      // "Pago até" manual: mutation própria (só leitura local, sem Asaas); falha dela não derruba as outras.
      if (daily) await ctx.scheduler.runAfter(0, internal.billingCron.internalManualPaidCheck, {});
    }
    return { hourly, daily };
  },
});

export const internalApplyProbes = internalMutation({
  args: {
    openrouterKey: v.optional(verdictValidator),
    openrouterKeyRemainingUsd: v.optional(v.union(v.number(), v.null())),
    openrouterKeyStatus: v.optional(v.number()),
    credits: v.optional(verdictValidator),
    creditsBalanceUsd: v.optional(v.number()),
    whisperOk: v.optional(v.boolean()),
    libreOk: v.optional(v.boolean()),
    asaas: v.optional(verdictValidator),
    asaasWebhook: v.optional(
      v.union(v.literal("ok"), v.literal("missing"), v.literal("disabled"), v.literal("interrupted"), v.literal("unknown"))
    ),
  },
  returns: v.null(),
  handler: async (ctx, a) => {
    if (a.openrouterKey && a.openrouterKey !== "unknown") {
      await platformCondition(ctx, {
        kind: "openrouter_key_invalid",
        severity: "critical",
        failing: a.openrouterKey === "invalid",
        title: "OpenRouter recusou a chave da plataforma",
        detail: `A verificação periódica (GET /api/v1/key) recebeu HTTP ${a.openrouterKeyStatus ?? "401"}: a chave OPENROUTER_API_KEY não é aceita.`,
        howToFix:
          "Gere uma chave nova em openrouter.ai/settings/keys e rode: npx convex env set --prod OPENROUTER_API_KEY <chave>.",
        fallback: "O atendente, o copiloto, a visão e a tradução por IA da plataforma param; orgs BYO seguem.",
        recoveredDetail: "A chave da OpenRouter voltou a ser aceita.",
      });
    }

    // Saldo: o menor entre o restante da chave e o saldo da conta (se medido).
    const balances: { value: number; label: string }[] = [];
    if (a.openrouterKey === "ok" && typeof a.openrouterKeyRemainingUsd === "number") {
      balances.push({ value: a.openrouterKeyRemainingUsd, label: "limite restante da chave" });
    }
    if (a.credits === "ok" && typeof a.creditsBalanceUsd === "number") {
      balances.push({ value: a.creditsBalanceUsd, label: "saldo da conta" });
    }
    if (balances.length > 0) {
      const threshold = envNumber(process.env.OPENROUTER_LOW_BALANCE_USD, DEFAULT_OPENROUTER_LOW_BALANCE_USD, { max: 100_000 });
      const lowest = balances.reduce((m, b) => (b.value < m.value ? b : m));
      const howToFix = "Recarregue em openrouter.ai/settings/credits ou aumente o limite da chave em openrouter.ai/settings/keys.";
      // Dois kinds: o aviso de saldo baixo (12 h) não pode segurar o crítico de saldo zerado.
      await platformCondition(ctx, {
        kind: "openrouter_low_balance",
        severity: "warning",
        failing: lowest.value < threshold,
        title: "OpenRouter com saldo baixo",
        detail: `OpenRouter: ${lowest.label} = ${formatUsd(lowest.value)} (aviso abaixo de ${formatUsd(threshold)}).`,
        howToFix,
        throttleMs: WARNING_THROTTLE_MS,
        recoveredDetail: `O saldo da OpenRouter voltou a ficar acima de ${formatUsd(threshold)}.`,
      });
      await platformCondition(ctx, {
        kind: "openrouter_no_balance",
        severity: "critical",
        failing: lowest.value <= 0,
        title: "OpenRouter sem saldo: a IA da plataforma vai parar",
        detail: `OpenRouter: ${lowest.label} = ${formatUsd(lowest.value)}. Chamadas com a chave da plataforma recebem HTTP 402.`,
        howToFix,
        fallback: "O atendente IA falha e cria repasses para humanos; orgs com chave própria (BYO) não são afetadas.",
        recoveredDetail: "A OpenRouter voltou a ter saldo.",
      });
    }
    if (a.credits && a.credits !== "unknown") {
      await platformCondition(ctx, {
        kind: "openrouter_management_key_invalid",
        severity: "warning",
        failing: a.credits === "invalid",
        title: "Chave de gestão da OpenRouter recusada",
        detail: "GET /api/v1/credits recusou OPENROUTER_MANAGEMENT_KEY: o saldo da conta não está sendo vigiado.",
        howToFix: "Crie uma chave de gestão (Management key) em openrouter.ai/settings/management-keys e atualize a env.",
        throttleMs: WARNING_THROTTLE_MS,
      });
    }
    if (a.whisperOk !== undefined) {
      await platformCondition(ctx, {
        kind: "whisper_down",
        severity: "critical",
        failing: !a.whisperOk,
        minStreak: 2,
        title: "Whisper da VPS fora do ar: notas de voz sem transcrição",
        detail: "O serviço Whisper (WHISPER_SERVICE_URL /health) não respondeu em duas verificações seguidas (15 min de intervalo).",
        howToFix: "Na VPS: docker ps / docker logs do container whisper; reinicie o serviço e confira rede e disco.",
        fallback: "Áudios longos ainda vão para a Groq (se configurada); os curtos ficam sem transcrição e o atendente responde sem entender o áudio.",
        recoveredDetail: "O Whisper da VPS voltou a responder.",
      });
    }
    if (a.libreOk !== undefined) {
      await platformCondition(ctx, {
        kind: "libretranslate_down",
        severity: "warning",
        failing: !a.libreOk,
        minStreak: 2,
        title: "LibreTranslate fora do ar",
        detail: "O LibreTranslate (LIBRETRANSLATE_URL /languages) não respondeu em duas verificações seguidas.",
        howToFix: "Na VPS: confira o container do LibreTranslate e o proxy/certificado de lt.hnbcrm.com.",
        fallback: "A tradução automática cai para a IA (mais cara) nas orgs com IA ligada; nas outras, fica sem tradução.",
        throttleMs: WARNING_THROTTLE_MS,
        recoveredDetail: "O LibreTranslate voltou a responder.",
      });
    }
    if (a.asaas && a.asaas !== "unknown") {
      await platformCondition(ctx, {
        kind: "asaas_key_invalid",
        severity: "critical",
        failing: a.asaas === "invalid",
        title: "Asaas recusou a chave da API: cobrança automática parada",
        detail: "A verificação horária da chave da API do Asaas recebeu 401/403.",
        howToFix: "Gere uma chave nova no painel do Asaas (Integrações) e atualize a env da chave do Asaas no PROD (npx convex env set --prod).",
        fallback: "Assinaturas, upgrades e webhooks de pagamento não são processados até a chave voltar.",
        recoveredDetail: "A chave do Asaas voltou a ser aceita.",
      });
    }
    if (a.asaasWebhook && a.asaasWebhook !== "unknown") {
      const why =
        a.asaasWebhook === "missing"
          ? "não existe webhook com a URL deste deployment (/webhooks/asaas)"
          : a.asaasWebhook === "disabled"
            ? "o webhook deste deployment está desligado"
            : "a fila do webhook deste deployment está interrompida (o Asaas parou de enviar depois de falhas seguidas)";
      await platformCondition(ctx, {
        kind: "asaas_webhook_interrupted",
        severity: "critical",
        failing: a.asaasWebhook !== "ok",
        title: "Webhook do Asaas parado: pagamentos não chegam ao app",
        detail: `A verificação horária da configuração no Asaas mostra que ${why}.`,
        howToFix:
          a.asaasWebhook === "missing"
            ? "Recrie o webhook: npx convex run --prod opsBilling:internalAsaasConfigureWebhook (dry run primeiro; para criar de verdade, dryRun false + email). Depois rode opsBilling:internalReconcileInvoices para as faturas do período."
            : "No painel do Asaas › Integrações › Webhooks, abra o webhook do HNBCRM, ligue-o e reative a fila (os eventos parados são reenviados). Depois rode opsBilling:internalReconcileInvoices (dry run primeiro) e confira o internalBillingReport.",
        fallback: "Enquanto isso, pagamentos, renovações e atrasos não mudam nada no app; nenhuma org é cortada por isso.",
        recoveredDetail: "O webhook do Asaas deste deployment voltou a estar ligado e com a fila ativa.",
      });
    }
    return null;
  },
});

// ── Renovação no Asaas (diária, só detecção) ────────────────────────────────
//
// Agendada pelo carimbo diário (`internalClaimAsaasSlots`). Abre `asaas_renewal_missed` quando:
// (1) org `active` com assinatura, sem `cancelAt`, tem o ciclo vencido há mais de 48 h (silêncio do Asaas);
// (2) cobrança CONFIRMED/RECEIVED no Asaas há mais de 48 h está sem a fatura `paid` aqui; ou org em atraso
// já quitou no Asaas a cobrança que a deixou em atraso (fatura local pode estar `paid` pelo PAYMENT_UPDATED).
// O caso 2 relê um conjunto limitado de assinaturas (a vinculada e a de `pendingUpgrade`): as do caso 1,
// toda org em atraso, as com fatura de assinatura aberta já vencida e as com troca pendente há mais de 48 h.
// Só lê e grava `platformAlerts`: NUNCA escreve org, assinatura ou fatura. legacy/quiet ficam fora.

/** Assinaturas vinculadas lidas por rodada (trava de leitura; hoje são dezenas). Bater nela = não verificado. */
const RENEWAL_SCAN_SUBSCRIPTIONS = 500;

const renewalCandidateValidator = v.object({
  organizationId: v.id("organizations"),
  /** A vinculada primeiro; depois a de `pendingUpgrade`, se houver. */
  subscriptionIds: v.array(v.string()),
  /** Org `past_due` ou `paymentStatus:"overdue"`: confere se já quitou no Asaas. */
  pastDue: v.boolean(),
  /** Vencimento da cobrança que a deixou em atraso (`graceUntil` − carência). */
  causeDue: v.optional(v.number()),
  /** Fila de prioridade (active/past_due, troca pendente): não lida = a rodada não pode fechar o alerta. */
  priority: v.boolean(),
});
type RenewalCandidate = {
  organizationId: Id<"organizations">;
  subscriptionIds: string[];
  pastDue: boolean;
  causeDue?: number;
  priority: boolean;
};

export const internalRenewalCandidates = internalQuery({
  args: { now: v.number() },
  returns: v.object({
    missedOrgs: v.array(v.string()),
    noDate: v.number(),
    candidates: v.array(renewalCandidateValidator),
    notChecked: v.number(),
    /** Prioritárias fora do teto + varredura truncada: impedem o "Resolvido". */
    blockingNotChecked: v.number(),
  }),
  handler: async (ctx, { now }) => {
    const missed: Array<{ c: RenewalCandidate; name: string; end: number }> = [];
    const pastDue: Array<{ c: RenewalCandidate; due: number }> = [];
    const open: Array<{ c: RenewalCandidate; due: number; priority: boolean }> = [];
    let noDate = 0;
    // Range "qualquer string" no índice: só as assinaturas vinculadas (id ausente fica antes de "").
    const subs = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_provider_subscription", (q) => q.gte("providerSubscriptionId", ""))
      .take(RENEWAL_SCAN_SUBSCRIPTIONS);
    for (const sub of subs) {
      const subscriptionId = sub.providerSubscriptionId;
      if (!subscriptionId) continue;
      // Plano pago por fora e assinatura já conferida como apagada: nada a reler no Asaas.
      if (manualPaidCoversEnded(sub)) continue;
      const org = await ctx.db.get(sub.organizationId);
      if (!org || billingWatchExcluded(org.billing)) continue;
      const status = org.billing?.status;
      const subscriptionIds = [subscriptionId];
      const upgradeId = sub.pendingUpgrade?.subscriptionId;
      if (upgradeId && upgradeId !== subscriptionId) subscriptionIds.push(upgradeId);
      const isPastDue = status === "past_due" || sub.paymentStatus === "overdue";
      const staleUpgrade = sub.pendingUpgrade !== undefined && sub.pendingUpgrade.at < now - PAID_NOT_PROCESSED_AFTER_MS;
      const c: RenewalCandidate = {
        organizationId: org._id,
        subscriptionIds,
        pastDue: isPastDue,
        priority: status === "active" || status === "past_due" || isPastDue || staleUpgrade,
        ...(isPastDue && sub.graceUntil !== undefined ? { causeDue: sub.graceUntil - PAST_DUE_GRACE_MS } : {}),
      };
      const verdict = renewalVerdict({ status, linked: true, cancelAt: sub.cancelAt, currentPeriodEnd: sub.currentPeriodEnd, now });
      if (verdict === "no_date") noDate++;
      if (verdict === "missed") {
        missed.push({ c, name: maskDigitRuns(org.name), end: sub.currentPeriodEnd! });
        continue;
      }
      // Em atraso: SEMPRE candidata (o RECEIVED perdido não aparece na fatura local).
      if (isPastDue) {
        pastDue.push({ c, due: c.causeDue ?? 0 });
        continue;
      }
      // Fatura de assinatura aberta e já vencida nos últimos 45 dias (inclui teste que pagou por fatura),
      // ou troca/upgrade pendente há mais de 48 h: candidata a "paga no Asaas e não processada aqui".
      const recent = await ctx.db
        .query("billingInvoices")
        .withIndex("by_organization_and_due_date", (q) =>
          q.eq("organizationId", org._id).gte("dueDate", now - RENEWAL_LOOKBACK_MS).lt("dueDate", now)
        )
        .order("desc")
        .take(12);
      const openDue = recent.find((i) => i.kind === "subscription" && (i.status === "pending" || i.status === "overdue"));
      if (openDue || staleUpgrade) {
        open.push({ c, due: openDue?.dueDate ?? sub.pendingUpgrade!.at, priority: c.priority });
      }
    }
    // Prioridade: active/past_due (caso 1 do mais antigo, atraso, fatura aberta mais recente); depois teste e
    // demais. O que passa do teto roda por dia.
    missed.sort((a, b) => a.end - b.end);
    pastDue.sort((a, b) => b.due - a.due);
    open.sort((a, b) => b.due - a.due);
    const priority = [...missed.map((m) => m.c), ...pastDue.map((p) => p.c), ...open.filter((o) => o.priority).map((o) => o.c)];
    const rest = open.filter((o) => !o.priority).map((o) => o.c);
    const { picked, notChecked } = pickRotating(priority, rest, RENEWAL_CHECK_MAX_SUBSCRIPTIONS, Math.floor(now / (24 * HOUR)));
    // Varredura truncada: pode haver assinatura (prioritária ou não) que nem foi lida.
    const truncated = subs.length >= RENEWAL_SCAN_SUBSCRIPTIONS ? 1 : 0;
    return {
      missedOrgs: missed.map((m) => m.name),
      noDate,
      candidates: picked,
      notChecked: notChecked + truncated,
      // Menor prioridade (teste etc.) fora do teto só roda no rodízio: não prende o alerta aberto.
      blockingNotChecked: Math.max(0, priority.length - RENEWAL_CHECK_MAX_SUBSCRIPTIONS) + truncated,
    };
  },
});

const renewalCheckResult = v.object({
  skipped: v.boolean(),
  missed: v.number(),
  noDate: v.number(),
  checked: v.number(),
  unknown: v.number(),
  notChecked: v.number(),
  paidNotProcessed: v.number(),
  pastDueSettled: v.number(),
});

export const internalRenewalCheck = internalAction({
  args: {},
  returns: renewalCheckResult,
  handler: async (ctx) => {
    const zero = { missed: 0, noDate: 0, checked: 0, unknown: 0, notChecked: 0, paidNotProcessed: 0, pastDueSettled: 0 };
    if (cronsDisabled() || !platformAlertsEnabled() || !isAsaasEnabled()) return { skipped: true, ...zero };
    const now = Date.now();
    const plan: {
      missedOrgs: string[];
      noDate: number;
      candidates: RenewalCandidate[];
      notChecked: number;
      blockingNotChecked: number;
    } = await ctx.runQuery(internal.platformSentinel.internalRenewalCandidates, { now });
    const paid: Array<{ organizationId: Id<"organizations">; paymentIds: string[] }> = [];
    const settledPastDue: Id<"organizations">[] = [];
    let checked = 0;
    let unknown = 0;
    let notChecked = plan.notChecked;
    let blockingUnread = plan.blockingNotChecked;
    let outageStreak = 0;
    for (let i = 0; i < plan.candidates.length; i++) {
      // Disjuntor (o Asaas fora do ar não vira 80 chamadas falhando) e orçamento de relógio (a action tem
      // 10 min): o resto conta como não verificado; prioritária não lida impede o "Resolvido".
      if (outageStreak >= RENEWAL_CHECK_BREAKER || Date.now() - now > RENEWAL_CHECK_TIME_BUDGET_MS) {
        const left = plan.candidates.slice(i);
        notChecked += left.length;
        blockingUnread += left.filter((x) => x.priority).length;
        break;
      }
      const c = plan.candidates[i]!;
      try {
        const ids: string[] = [];
        let settled = false;
        for (const [k, subscriptionId] of c.subscriptionIds.entries()) {
          const payments: AsaasPaymentStatusRow[] = [];
          try {
            for (let page = 0; page < RENEWAL_CHECK_MAX_PAGES; page++) {
              const r = await listSubscriptionPaymentsPage(subscriptionId, {
                offset: page * RENEWAL_CHECK_PAGE_SIZE,
                limit: RENEWAL_CHECK_PAGE_SIZE,
              });
              payments.push(...r.payments);
              if (!r.hasMore) break;
            }
          } catch (e) {
            // Assinatura apagada no Asaas (404): nada pago a comparar nela.
            if (e instanceof AsaasError && e.status === 404) continue;
            throw e;
          }
          for (const p of payments) if (paidLongAgo(p, now)) ids.push(p.id);
          if (k === 0 && c.pastDue && pastDueSettledInAsaas(payments, c.causeDue, now)) settled = true;
        }
        checked++;
        outageStreak = 0;
        if (ids.length > 0) paid.push({ organizationId: c.organizationId, paymentIds: ids });
        if (settled) settledPastDue.push(c.organizationId);
      } catch (e) {
        unknown++;
        if (c.priority) blockingUnread++;
        if (!(e instanceof AsaasError) || e.status === 0 || e.status >= 500) outageStreak++;
      }
    }
    const applied: { paidNotProcessed: number; pastDueSettled: number } = await ctx.runMutation(
      internal.platformSentinel.internalApplyRenewalCheck,
      { missedOrgs: plan.missedOrgs, noDate: plan.noDate, checked, unknown, notChecked, blockingUnread, paid, settledPastDue }
    );
    return {
      skipped: false,
      missed: plan.missedOrgs.length,
      noDate: plan.noDate,
      checked,
      unknown,
      notChecked,
      paidNotProcessed: applied.paidNotProcessed,
      pastDueSettled: applied.pastDueSettled,
    };
  },
});

export const internalApplyRenewalCheck = internalMutation({
  args: {
    missedOrgs: v.array(v.string()),
    noDate: v.number(),
    checked: v.number(),
    unknown: v.number(),
    notChecked: v.number(),
    /** Prioritárias não lidas (teto, falha, disjuntor, relógio) + varredura truncada; ausente = unknown + notChecked. */
    blockingUnread: v.optional(v.number()),
    paid: v.array(v.object({ organizationId: v.id("organizations"), paymentIds: v.array(v.string()) })),
    settledPastDue: v.optional(v.array(v.id("organizations"))),
  },
  returns: v.object({ observed: v.boolean(), failing: v.boolean(), paidNotProcessed: v.number(), pastDueSettled: v.number() }),
  handler: async (ctx, a) => {
    const paidOrgs: string[] = [];
    let paidNotProcessed = 0;
    for (const p of a.paid) {
      const org = await ctx.db.get(p.organizationId);
      // Releitura: a org pode ter virado legacy/quiet entre a query e aqui.
      if (!org || billingWatchExcluded(org.billing)) continue;
      for (const paymentId of p.paymentIds) {
        const invoice = await ctx.db
          .query("billingInvoices")
          .withIndex("by_provider_payment_id", (q) => q.eq("providerPaymentId", paymentId))
          .first();
        if (invoice && (invoice.status === "paid" || invoice.status === "refunded")) continue;
        paidNotProcessed++;
        paidOrgs.push(maskDigitRuns(org.name));
      }
    }
    const settledOrgs: string[] = [];
    for (const orgId of a.settledPastDue ?? []) {
      const org = await ctx.db.get(orgId);
      if (!org || billingWatchExcluded(org.billing)) continue;
      const sub = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_organization", (q) => q.eq("organizationId", orgId))
        .first();
      // Ainda em atraso aqui (um webhook tardio pode ter resolvido entre a leitura e agora).
      if (org.billing?.status !== "past_due" && sub?.paymentStatus !== "overdue") continue;
      settledOrgs.push(maskDigitRuns(org.name));
    }
    const failing = a.missedOrgs.length > 0 || paidNotProcessed > 0 || settledOrgs.length > 0;
    const result = { failing, paidNotProcessed, pastDueSettled: settledOrgs.length };
    // Sem problema visto, mas alguma prioritária não foi lida (falha da API, teto, disjuntor, relógio, varredura
    // truncada): não dá para dizer "resolvido". Também não abre. Teste etc. fora do teto não prende o alerta.
    const blocking = a.blockingUnread ?? a.unknown + a.notChecked;
    if (!failing && blocking > 0) return { observed: false, ...result };
    await platformCondition(ctx, {
      kind: "asaas_renewal_missed",
      severity: "critical",
      failing,
      // Observação diária: um dia bom (e completo) já fecha (o padrão de 2 levaria 48 h).
      minOkStreak: 1,
      title: "Renovação do Asaas não processada",
      detail:
        `${a.missedOrgs.length} org(s) ativa(s) com o ciclo vencido há mais de 48 h sem pagamento processado` +
        `${a.missedOrgs.length ? ` (${summarizeNames(a.missedOrgs)})` : ""}; ` +
        `${paidNotProcessed} pagamento(s) confirmado(s) no Asaas há mais de 48 h sem a fatura paga aqui` +
        `${paidOrgs.length ? ` (${summarizeNames(paidOrgs)})` : ""}; ` +
        `${settledOrgs.length} org(s) em atraso aqui que já quitaram no Asaas` +
        `${settledOrgs.length ? ` (${summarizeNames(settledOrgs)})` : ""}. ` +
        `Sem fim de ciclo gravado (não julgadas): ${a.noDate}. Assinaturas relidas: ${a.checked}; ` +
        `leitura falhou: ${a.unknown}; não verificadas nesta rodada: ${a.notChecked}.`,
      howToFix:
        "1) Confira o webhook no painel do Asaas › Integrações › Webhooks (ligado, fila sem interrupção) e os eventos com falha em billingWebhookEvents. " +
        "2) Rode npx convex run --prod opsBilling:internalReconcileInvoices (dry run primeiro): corrige só as faturas e lista em paidNotProcessed o que foi pago e não processado. " +
        "3) Fatura que nem existe aqui, ou org em atraso que já pagou: reenvie os eventos pelo painel do Asaas. O estado da org (renovar, tirar do atraso) é decisão sua pelas ops de billing; " +
        "ciclo vencido sem cobrança nenhuma no Asaas: confira a assinatura no painel.",
      fallback: "Nada foi mudado em nenhuma org: o alerta só detecta.",
      recoveredDetail: "A verificação diária não encontrou mais renovação parada nem pagamento do Asaas sem processar.",
    });
    return { observed: true, ...result };
  },
});

// ── Gateway do bridge (placar do cron "channel health") ─────────────────────

export const internalRecordBridgeProbeRound = internalMutation({
  args: { checked: v.number(), probeErrors: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!platformAlertsEnabled()) return null;
    await platformCondition(ctx, {
      kind: "bridge_gateway_unreachable",
      severity: "critical",
      failing: bridgeProbeRoundFailing(args.checked, args.probeErrors),
      minStreak: 2,
      title: "Gateway do WhatsApp (bridge) inalcançável",
      detail: `Na última rodada completa do monitor de canais, ${args.probeErrors} de ${args.checked + args.probeErrors} sondas ao gateway falharam por rede, timeout ou erro 5xx, pela 2ª rodada seguida.`,
      howToFix: "Confira a VPS do wuzapi (container, rede, certificado do domínio do gateway) e os logs do Convex do cron \"channel health\".",
      fallback: "Mensagens de WhatsApp via bridge não entram nem saem enquanto isso; os clientes não são avisados automaticamente.",
      recoveredDetail: "As sondas ao gateway do bridge voltaram a responder.",
    });
    return null;
  },
});

// ── Varreduras do banco (cron 30 min) ───────────────────────────────────────

async function orgName(
  ctx: MutationCtx,
  cache: Map<Id<"organizations">, Doc<"organizations"> | null>,
  id: Id<"organizations">
): Promise<{ name: string; demo: boolean; byo: boolean }> {
  let org = cache.get(id);
  if (org === undefined) {
    org = await ctx.db.get(id);
    cache.set(id, org);
  }
  const settings = org?.settings as
    | { demoMode?: boolean; aiConfig?: { providerConfig?: { mode?: string } } }
    | undefined;
  return {
    name: org?.name ?? "org removida",
    demo: settings?.demoMode === true,
    byo: settings?.aiConfig?.providerConfig?.mode === "byo",
  };
}

export const internalScanTick = internalMutation({
  args: {},
  returns: v.object({
    skipped: v.boolean(),
    stuckOutbound: v.number(),
    stuckTranscriptions: v.number(),
    llmErrors: v.number(),
    asaasProblems: v.number(),
    pastDueGraceExpired: v.number(),
    bridgeChannelsLost: v.number(),
  }),
  handler: async (ctx) => {
    const zero = { stuckOutbound: 0, stuckTranscriptions: 0, llmErrors: 0, asaasProblems: 0, pastDueGraceExpired: 0, bridgeChannelsLost: 0 };
    if (cronsDisabled() || !platformAlertsEnabled()) return { skipped: true, ...zero };
    const now = Date.now();
    const orgs = new Map<Id<"organizations">, Doc<"organizations"> | null>();

    // 1) Mensagens recentes: saída presa e transcrição presa.
    // Começa já fora da janela de graça: num pico, as 300 mais novas cobririam
    // menos de 15 min e um incidente em curso pareceria resolvido.
    const recent = await ctx.db
      .query("messages")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", now - STUCK_OUTBOUND_AFTER_MS))
      .order("desc")
      .take(SCAN_MESSAGES);
    const stuckOrgs: string[] = [];
    let stuckOutbound = 0;
    let stuckTranscriptions = 0;
    for (const m of recent) {
      if (isStuckTranscription(m, now)) stuckTranscriptions++;
      if (!isStuckOutbound(m, now)) continue;
      const conversation = await ctx.db.get(m.conversationId);
      if (!conversation || !["whatsapp", "instagram", "messenger"].includes(conversation.channel)) continue;
      const org = await orgName(ctx, orgs, conversation.organizationId);
      if (org.demo) continue;
      stuckOutbound++;
      stuckOrgs.push(org.name);
    }
    const stuckMin = envNumber(process.env.PLATFORM_ALERT_STUCK_OUTBOUND_MIN, DEFAULT_STUCK_OUTBOUND_MIN, { min: 1, max: 1000 });
    await platformCondition(ctx, {
      kind: "outbound_stuck",
      severity: "critical",
      failing: stuckOutbound >= stuckMin,
      title: "Mensagens de saída presas (não enviadas)",
      detail: `${stuckOutbound} mensagem(ns) de saída sem envio há mais de 15 min (últimas 6 h). Orgs: ${summarizeNames(stuckOrgs) || "-"}.`,
      howToFix:
        "Veja os logs do Convex (whatsapp:internalDispatchMessage) e o estado do canal. Para reenviar: npx convex run --prod opsMigration:internalRedispatchStuckOutbound '{\"sinceMs\":21600000}' (dryRun primeiro).",
      recoveredDetail: "Não aparecem mais mensagens de saída presas nas últimas 6 h (enviadas, falhadas de forma visível ou fora da janela).",
    });
    await platformCondition(ctx, {
      kind: "transcription_stuck",
      severity: "warning",
      failing: stuckTranscriptions >= 2,
      title: "Fila de transcrição de áudio parada",
      detail: `${stuckTranscriptions} nota(s) de voz com transcrição pendente há mais de 20 min.`,
      howToFix: "Confira o Whisper da VPS e os logs de transcription:autoTranscribe no Convex.",
      throttleMs: WARNING_THROTTLE_MS,
      recoveredDetail: "Não aparecem mais transcrições pendentes antigas nas últimas 6 h.",
    });

    // 2) Rajada de erros de IA na última hora (qualquer causa).
    const burst = envNumber(process.env.PLATFORM_ALERT_LLM_ERROR_BURST, DEFAULT_LLM_ERROR_BURST, { min: 1, max: 1000 });
    const errors = await ctx.db
      .query("agentRuns")
      .withIndex("by_status_and_started", (q) => q.eq("status", "error").gte("startedAt", now - HOUR))
      // Amostra larga: as runs de orgs BYO são descartadas DEPOIS da leitura.
      .take(Math.min(500, burst * 10));
    const byKind = new Map<string, number>();
    const errorOrgs = new Set<string>();
    let platformErrors = 0;
    for (const r of errors) {
      // Org com chave própria (BYO) paga e resolve a própria conta: fora da contagem.
      if ((await orgName(ctx, orgs, r.organizationId)).byo) continue;
      // O juiz de afirmação (timeout, JSON inválido) falha de propósito sem travar a conversa: não é falha de IA do produto.
      // Idem o classificador da confirmação pelo WhatsApp (`sched_interpret`): falha vira sugestão, nunca trava a conversa.
      if (r.kind === "sched_claim_judge" || r.kind === "sched_interpret") continue;
      platformErrors++;
      byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
      errorOrgs.add(r.organizationId);
    }
    const kinds = [...byKind.entries()].map(([k, n]) => `${k} ${n}`).join(", ");
    await platformCondition(ctx, {
      kind: "llm_error_burst",
      severity: "warning",
      failing: platformErrors >= burst,
      title: "Muitas falhas de IA na última hora",
      detail: `${platformErrors}${errors.length >= Math.min(500, burst * 10) ? "+" : ""} execuções de IA com erro na última hora (${kinds || "-"}), em ${errorOrgs.size} org(s) sem chave própria.`,
      howToFix:
        "Rode npx convex run --prod aiDiagnostics:pingChain para ver o erro de cada rota (429 sustentado, provedor fora, modelo removido).",
      throttleMs: WARNING_THROTTLE_MS,
      recoveredDetail: "As falhas de IA voltaram ao normal.",
    });

    // 3) Asaas: evento falhado nas últimas 24 h ou pendente há mais de 2 h.
    const failed = await ctx.db
      .query("billingWebhookEvents")
      .withIndex("by_status_and_received_at", (q) => q.eq("status", "failed").gte("receivedAt", now - 24 * HOUR))
      .take(20);
    const pending = await ctx.db
      .query("billingWebhookEvents")
      .withIndex("by_status_and_received_at", (q) => q.eq("status", "pending").lt("receivedAt", now - ASAAS_PENDING_STUCK_MS))
      .take(20);
    const asaasProblems = failed.length + pending.length;
    await platformCondition(ctx, {
      kind: "asaas_webhook_failing",
      severity: "critical",
      failing: asaasProblems > 0,
      title: "Webhooks do Asaas falhando: pagamentos não processados",
      detail: `${failed.length} evento(s) do Asaas falharam nas últimas 24 h e ${pending.length} estão pendentes há mais de 2 h.`,
      howToFix:
        "Veja billingWebhookEvents (status failed, campo error) e os logs de billingAsaas no Convex; depois do conserto, reprocesse pelas ops de billing.",
      fallback: "Planos pagos podem não ser liberados nem renovados até o reprocessamento.",
      recoveredDetail: "Não há mais eventos do Asaas falhados ou presos.",
    });

    // 3b) Atraso com a carência vencida (P1.1: só aviso + relatório; o corte é decisão manual).
    // `past_due` nasce com `paymentStatus:"overdue"`, mas estorno e assinatura apagada no Asaas gravam
    // `"pending"` sem tirar a org do atraso: lê os dois e quem decide é o status da org.
    const GRACE_SCAN = 500;
    const overdueRows = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_payment_status", (q) => q.eq("paymentStatus", "overdue"))
      .take(GRACE_SCAN);
    const pendingRows = await ctx.db
      .query("orgSubscriptions")
      .withIndex("by_payment_status", (q) => q.eq("paymentStatus", "pending"))
      .take(GRACE_SCAN);
    const overdueSubs = [...overdueRows, ...pendingRows];
    const graceTruncated = overdueRows.length >= GRACE_SCAN || pendingRows.length >= GRACE_SCAN;
    const graceOrgs: string[] = [];
    for (const s of overdueSubs) {
      let org = orgs.get(s.organizationId);
      if (org === undefined) {
        org = await ctx.db.get(s.organizationId);
        orgs.set(s.organizationId, org);
      }
      if (!org || billingWatchExcluded(org.billing)) continue;
      if (!pastDueGraceExpired(org.billing?.status, s.graceUntil, now)) continue;
      graceOrgs.push(maskDigitRuns(org.name));
    }
    await platformCondition(ctx, {
      kind: "asaas_past_due_grace_expired",
      severity: "warning",
      failing: graceOrgs.length > 0,
      title: "Pagamento em atraso há mais de 7 dias",
      detail: `${graceOrgs.length} org(s) em atraso com a carência de 7 dias vencida: ${summarizeNames(graceOrgs) || "-"}. Nada foi cortado: a conta segue funcionando.${graceTruncated ? ` Leitura truncada em ${GRACE_SCAN} assinaturas por estado: pode haver mais.` : ""}`,
      howToFix:
        "Antes de qualquer corte, confira no painel do Asaas se a cobrança não foi paga (um pagamento cujo webhook se perdeu deixa a org em atraso aqui). Depois veja graceExpired no npx convex run --prod opsBilling:internalBillingReport e fale com o cliente. Passar para modo leitura é decisão sua, caso a caso (opsBilling:internalSetOrgPlan com status read_only, dry run primeiro); nada é automático.",
      throttleMs: 24 * HOUR,
      recoveredDetail: "Nenhuma org está mais em atraso com a carência vencida.",
    });

    // 4) Canais bridge armados que caíram (admins da org já foram avisados).
    const configs = await ctx.db.query("channelConfigs").take(500);
    const lostOrgs: string[] = [];
    for (const c of configs) {
      if (c.status !== "active" || c.bridgeSessionAlertedAt === undefined) continue;
      // Canal largado há mais de 7 dias: o cliente já sabe; não repetir para sempre.
      if (now - c.bridgeSessionAlertedAt > LOST_CHANNEL_MAX_AGE_MS) continue;
      if (c.bridgeSessionState === "connected") continue;
      try {
        if (configTransport(c) !== "bridge") continue;
      } catch {
        continue;
      }
      const org = await orgName(ctx, orgs, c.organizationId);
      if (org.demo) continue;
      lostOrgs.push(org.name);
    }
    await platformCondition(ctx, {
      kind: "bridge_channels_lost",
      severity: "warning",
      failing: lostOrgs.length > 0,
      title: "Canais de WhatsApp (bridge) desconectados",
      detail: `${lostOrgs.length} canal(is) ativos sem sessão (caídos nos últimos 7 dias): ${summarizeNames(lostOrgs)}. Os admins dessas orgs já foram avisados pelo app.`,
      howToFix: "Combine com o cliente a reconexão (QR ou código em Configurações > Canais, ou pelo Telegram).",
      throttleMs: 24 * HOUR,
      recoveredDetail: "Todos os canais bridge ativos voltaram a ter sessão.",
    });

    return {
      skipped: false,
      stuckOutbound,
      stuckTranscriptions,
      llmErrors: platformErrors,
      asaasProblems,
      pastDueGraceExpired: graceOrgs.length,
      bridgeChannelsLost: lostOrgs.length,
    };
  },
});
