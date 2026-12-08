/**
 * Porta única de entitlements: o plano gravado em `organizations.billing`
 * vira decisões. `resolveEntitlements` é PURA (o relógio vem do chamador).
 * Org sem `billing` ou `legacy` = `gated:false`: todo check devolve "ok" e o
 * comportamento é idêntico ao de antes do modelo de planos.
 *
 * B1: nada chama isto ainda (os gates entram no B5). Convites e exportação
 * NUNCA importam este módulo (entitlementsPort.test.ts).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  GATED_MODULES,
  PLANS,
  TRIAL,
  USAGE_WARN_PCT,
  lowestPlanWithModule,
  maxChannels,
  type BillingStatus,
  type GatedModule,
  type PlanKey,
} from "./plans";
import { overageUnitCents } from "./billingMath";

export type Entitlements = {
  /** false = legacy / sem billing: todo check devolve ok. */
  gated: boolean;
  plan: PlanKey | null;
  status: BillingStatus | "none";
  limits: { channels: number; aiAttendances: number; campaignSends: number; groupsWithAi: number };
  /** Teto de canais do plano (incluídos + extra); Infinity sem teto, em override ou sem gate. */
  maxChannels: number;
  modules: Record<GatedModule, boolean>;
  overage: { enabled: boolean; capBrlCents: number; unitBrlCents: number };
  /** false em read_only / canceled / teste vencido. */
  aiAllowed: boolean;
  /** Idem; inbound NUNCA para. */
  outboundAllowed: boolean;
  /** Literal: exportação é sempre liberada. */
  exportAllowed: true;
};

type OrgForEntitlements = Pick<Doc<"organizations">, "settings"> & { billing?: Doc<"organizations">["billing"] };

const allModules = (value: boolean): Record<GatedModule, boolean> =>
  Object.fromEntries(GATED_MODULES.map((m) => [m, value])) as Record<GatedModule, boolean>;

/**
 * Fim efetivo do teste: `max(trialEndsAt, cardGraceUntil)`. A carência (`cardGraceUntil`, cartão
 * recorrente D2) só existe quando o cartão foi cadastrado durante o teste; o cron usa a MESMA regra.
 */
export function trialEndOf(billing: { trialEndsAt?: number; cardGraceUntil?: number } | null | undefined): number | undefined {
  if (!billing || billing.trialEndsAt === undefined) return undefined;
  return Math.max(billing.trialEndsAt, billing.cardGraceUntil ?? 0);
}

export function resolveEntitlements(org: OrgForEntitlements | null | undefined, now: number): Entitlements {
  const billing = org?.billing;
  // Fail-open deliberado: status diferente de legacy SEM plano nunca deveria existir (a porta
  // recusa), mas se existir (dado antigo, escrita fora da porta) a org fica sem gate em vez
  // de perder acesso por um documento malformado.
  if (!billing || billing.status === "legacy" || !billing.plan) {
    return {
      gated: false,
      plan: billing?.plan ?? null,
      status: billing ? billing.status : "none",
      limits: { channels: Infinity, aiAttendances: Infinity, campaignSends: Infinity, groupsWithAi: Infinity },
      maxChannels: Infinity,
      modules: allModules(true),
      overage: { enabled: false, capBrlCents: 0, unitBrlCents: 0 },
      aiAllowed: true,
      outboundAllowed: true,
      exportAllowed: true,
    };
  }

  const status = billing.status;
  const trial = status === "trial";
  const trialEnd = trialEndOf(billing);
  const trialValid = trial && trialEnd !== undefined && trialEnd > now;
  const blocked = status === "read_only" || status === "canceled" || (trial && !trialValid);
  // Teste mede pelo Profissional; `past_due` é igual a `active` (avisar, não travar).
  const planKey: PlanKey = trial ? TRIAL.plan : billing.plan;
  const def = PLANS[planKey];
  const units = Math.max(1, Math.floor(billing.units ?? 1));
  const extraChannels = Math.max(0, Math.floor(billing.extraChannels ?? 0));
  const ov = billing.overrides;

  const baseChannels = def.channels === "perUnit" ? units : def.channels;
  const baseAttendances = trial
    ? TRIAL.aiAttendances
    : def.aiAttendancesPerUnit !== undefined
      ? def.aiAttendances + def.aiAttendancesPerUnit * units
      : def.aiAttendances;

  const modules = allModules(false);
  for (const m of def.modules) modules[m] = true;
  const groupsAddon = planKey === "essencial" && billing.addons?.groups === true;
  if (groupsAddon) modules.groups = true;
  // read_only / canceled / teste vencido: nenhum módulo novo pode ser ligado.
  const finalModules = blocked ? allModules(false) : modules;

  const groupsWithAi = groupsAddon ? (def.groupsAddonMax ?? 0) : modules.groups ? Infinity : 0;
  const byo = org?.settings?.aiConfig?.providerConfig?.mode === "byo";
  const overage = billing.overage;

  return {
    gated: true,
    plan: planKey,
    status,
    limits: {
      channels: ov?.channels ?? baseChannels + extraChannels,
      aiAttendances: ov?.aiAttendances ?? baseAttendances,
      campaignSends: ov?.campaignSends ?? def.campaignSends,
      groupsWithAi: ov?.groupsWithAi ?? groupsWithAi,
    },
    // Override de canais é decisão manual: vale sobre o teto do plano.
    maxChannels: ov?.channels !== undefined ? Infinity : maxChannels(planKey, units),
    modules: finalModules,
    overage: {
      enabled: overage?.enabled === true,
      capBrlCents: overage?.enabled === true ? Math.round(overage.capBrl * 100) : 0,
      unitBrlCents: overageUnitCents(planKey, byo),
    },
    aiAllowed: !blocked,
    outboundAllowed: !blocked,
    exportAllowed: true,
  };
}

export async function loadEntitlements(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  now: number
): Promise<Entitlements & { org: Doc<"organizations"> | null }> {
  const org = await ctx.db.get(organizationId);
  return { ...resolveEntitlements(org, now), org };
}

// ── Checks puros (nunca lançam; quem chama decide avisar × recusar) ─────────

const MODULE_NAMES: Record<GatedModule, string> = {
  groups: "Grupos",
  departments: "Setores e filas",
  translation: "Tradução automática",
  api: "API e webhooks",
  central: "Painel da Central",
  units: "Unidades",
  attribution: "Atribuição de mídia",
  scheduling: "Agendamento",
};

export function checkModule(
  e: Entitlements,
  m: GatedModule
): { ok: true } | { ok: false; reason: "plan"; upgradeTo: PlanKey; message: string } {
  if (!e.gated || e.modules[m]) return { ok: true };
  const upgradeTo = lowestPlanWithModule(m);
  const message =
    m === "groups" && e.plan === "essencial"
      ? "Grupos no Essencial é um add-on (R$ 99/mês, até 3 grupos com IA). Fale com a gente para ativar."
      : `${MODULE_NAMES[m]} faz parte do plano ${PLANS[upgradeTo].label}.`;
  return { ok: false, reason: "plan", upgradeTo, message };
}

export function checkChannelSlot(
  e: Entitlements,
  activeChannels: number
):
  | { ok: true }
  | { ok: false; needsExtraAck: true; message: string }
  | { ok: false; needsExtraAck: false; atPlanCeiling: true; message: string } {
  if (!e.gated || activeChannels < e.limits.channels) return { ok: true };
  // No teto do plano não há canal extra a comprar: precisa de um plano maior.
  if (activeChannels >= e.maxChannels) {
    return {
      ok: false,
      needsExtraAck: false,
      atPlanCeiling: true,
      message: `O seu plano comporta até ${e.maxChannels} canais. Para conectar mais, mude para um plano maior. Fale com a gente.`,
    };
  }
  return {
    ok: false,
    needsExtraAck: true,
    message: `Seu plano inclui ${e.limits.channels} ${e.limits.channels === 1 ? "canal" : "canais"}. Adicionar um canal extra por R$ 79/mês?`,
  };
}

/**
 * Mesma regra de `spendCrossings`: cruzar 100% de uma vez dispara SÓ o de
 * "atingido"; o carimbo (`warnedAt`/`reachedAt`) é do chamador.
 */
export function usageCrossings(args: {
  used: number;
  limit: number;
  warnedAt?: number;
  reachedAt?: number;
}): { warn: boolean; reached: boolean } {
  if (!Number.isFinite(args.limit) || args.limit <= 0) return { warn: false, reached: false };
  const pct = (args.used / args.limit) * 100;
  if (pct >= 100) return { warn: false, reached: args.reachedAt === undefined };
  if (pct >= USAGE_WARN_PCT) return { warn: args.warnedAt === undefined, reached: false };
  return { warn: false, reached: false };
}

// ── Classificação de atendimento novo (B6) ──────────────────────────────────

export type NewAttendanceDecision = {
  billingClass: "included" | "credit" | "overage" | "suggest_only";
  /** Só em `overage`: centavos por atendimento (plano ou BYO), gravado na run. */
  unitPriceBrlCents?: number;
};

/**
 * Início do período em que a franquia conta (A2). Teste: o início do teste (a franquia
 * vale para os 30 dias, não para o mês civil). Plano pago: `periodStart` da cobrança.
 * `undefined` = sem corte (vale o mês inteiro).
 */
export function attendancePeriodStart(billing: Doc<"organizations">["billing"]): number | undefined {
  if (!billing) return undefined;
  if (billing.status === "trial") {
    return (
      billing.periodStart ??
      (billing.trialEndsAt !== undefined ? billing.trialEndsAt - TRIAL.days * 86_400_000 : undefined)
    );
  }
  return billing.periodStart;
}

/**
 * Pura. Só para contato NOVO no mês de uma org com plano (`e.gated`).
 *  1. cabe na franquia -> `included`;
 *  2. senão, crédito válido -> `credit`;
 *  3. senão, excedente ligado (active/past_due) e `acumulado + unitário <= teto` -> `overage`;
 *  4. senão -> `suggest_only` (o claim força rascunho).
 * Nunca `credit`/`overage`: turno com `forceSuggest` (qualquer motivo), pedido humano
 * (coach, "pedir rascunho", Copiloto) e teste.
 */
export function classifyNewAttendance(args: {
  e: Entitlements;
  /** Atendimentos do período já contados (linhas diferentes de legacy). */
  used: number;
  overageBrlCents: number;
  hasCredit: boolean;
  origin: "ai" | "human_request";
  forceSuggest: boolean;
}): NewAttendanceDecision {
  const { e } = args;
  if (args.used < e.limits.aiAttendances) return { billingClass: "included" };
  if (args.forceSuggest || args.origin === "human_request" || e.status === "trial") {
    return { billingClass: "suggest_only" };
  }
  if (args.hasCredit) return { billingClass: "credit" };
  const unit = e.overage.unitBrlCents;
  const payingStatus = e.status === "active" || e.status === "past_due";
  if (e.overage.enabled && payingStatus && args.overageBrlCents + unit <= e.overage.capBrlCents) {
    return { billingClass: "overage", unitPriceBrlCents: unit };
  }
  return { billingClass: "suggest_only" };
}
