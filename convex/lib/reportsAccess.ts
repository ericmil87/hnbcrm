/**
 * Relatórios: o interruptor `REPORTS_V2` e o retrato de acesso que tela, REST e Copiloto consultam.
 * A regra de QUEM vê é `teamReportAccess` (`lib/teamCredit.ts`). Ver docs/architecture/dashboard.md.
 */
import { lostReasonsForSegment, type LostReasonKey } from "./lostReasons";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import { checkModule, resolveEntitlements } from "./entitlements";
import { parseMetricsRollupFlag } from "./metricsRules";
import { assertModule, modulesOf, type OrgModules } from "./orgModules";
import { hasPermission, resolvePermissions } from "./permissions";
import { PLANS, type PlanKey } from "./plans";
import { teamReportAccess, type TeamReportAccess } from "./teamCredit";

/**
 * Estado do módulo Relatórios (`central`) para quem pergunta. CONTRATO: `"on"` diz só que o módulo está
 * ligado na conta, NÃO que o ator pode ver os relatórios (atendente e IA também recebem `"on"`). Quem consome
 * confere também `access`.
 */
export type ReportsModuleState = "on" | "can_enable" | "needs_plan" | "hidden";

export type ReportsAccessInfo = {
  /** `REPORTS_V2` ligado para a conta: só então as telas novas aparecem. */
  enabled: boolean;
  /** Regra de permissão, independente do interruptor. */
  access: TeamReportAccess;
  canSeeTeam: boolean;
  reports: ReportsModuleState;
  /** Só em `needs_plan`. */
  upgradeTo?: PlanKey;
  memberId: Id<"teamMembers">;
  /** A conta usava a Central antes da migração: a tela avisa, na primeira abertura, que a conversão é por coorte. */
  cohortNote?: boolean;
};

/** Env `REPORTS_V2`, mesmo formato de `METRICS_ROLLUP` (`on`, `orgs:<ids>`, `except:<ids>`). */
export function reportsV2Enabled(organizationId: string): boolean {
  return parseMetricsRollupFlag(process.env.REPORTS_V2, organizationId);
}

/** Motivos de perda (os do ramo) que as tools da IA oferecem; `undefined` = env desligada, tools de sempre. Não lê nada. */
export function lossReasonsOffered(org: Pick<Doc<"organizations">, "_id" | "onboardingMeta">): readonly LostReasonKey[] | undefined {
  return reportsV2Enabled(org._id) ? lostReasonsForSegment(org.onboardingMeta?.industry) : undefined;
}

/**
 * Com o interruptor desligado não lê a conta (nem o membro, se quem chama já o trouxe de `requireAuth`).
 * Ligado, lê no máximo a conta e o membro; sem relógio (serve a query). Quem chama já autenticou o ator: este
 * resolvedor só confere que o membro é da organização.
 */
export async function resolveReportsAccess(
  ctx: { db: QueryCtx["db"] },
  args: { organizationId: Id<"organizations">; actorMemberId: Id<"teamMembers">; member?: Doc<"teamMembers"> }
): Promise<ReportsAccessInfo> {
  const enabled = reportsV2Enabled(args.organizationId);
  const [org, member] = await Promise.all([
    enabled ? ctx.db.get(args.organizationId) : null,
    args.member?._id === args.actorMemberId ? args.member : ctx.db.get(args.actorMemberId),
  ]);
  if (enabled && !org) throw new ConvexError("Organização não encontrada");
  if (!member || member.organizationId !== args.organizationId) {
    throw new ConvexError("Membro não encontrado nesta organização");
  }
  const access = teamReportAccess(member);
  const base = {
    enabled,
    access,
    canSeeTeam: access === "team",
    memberId: member._id,
    // `org` só existe com o interruptor ligado.
    ...(org?.reportsCohortNoteFrom !== undefined && !isMembershipRevoked(member) ? { cohortNote: true } : {}),
  };

  // `!org` = desligado (ligado sem conta já lançou acima).
  if (!org || isMembershipRevoked(member)) return { ...base, reports: "hidden" };
  if (modulesOf(org).central) return { ...base, reports: "on" };
  if (!hasPermission(resolvePermissions(member.role, member.permissions), "settings", "manage")) {
    return { ...base, reports: "hidden" };
  }
  // `now = 0`: query não lê o relógio. Só o teste grátis depende dele (com 0, nunca aparece como vencido).
  // A resposta só bate com a do gate de ligar ENQUANTO o plano do teste (`TRIAL.plan`) não incluir `central`;
  // se passar a incluir, teste vencido ainda não marcado `read_only` veria `can_enable` e seria recusado.
  const entitlements = resolveEntitlements(org, 0);
  const check = checkModule(entitlements, "central");
  if (check.ok) return { ...base, reports: "can_enable" };
  // Conta parada (modo leitura/cancelada) cujo plano já inclui o módulo: não há plano a oferecer.
  if (entitlements.plan && PLANS[entitlements.plan].modules.includes("central")) {
    return { ...base, reports: "hidden" };
  }
  // Conta fora dos avisos de plano (`quiet`, com ou sem `legacy`) nunca vê oferta.
  if (org.billing?.quiet === true) return { ...base, reports: "hidden" };
  return { ...base, reports: "needs_plan", upgradeTo: check.upgradeTo };
}

/**
 * Gate das consultas de Relatórios e da escrita de páginas/cartões: exige o módulo LIGADO, sem reconferir o
 * plano (quem já ligou continua). O plano só é conferido ao ligar (`setOrgModulesCore`).
 * CONTRATO: passar aqui não autoriza o ator. O consumidor confere também `access` (`teamReportAccess` ou
 * `resolveReportsAccess`): o módulo ligado vale para a conta inteira, atendente e IA inclusive.
 */
export async function assertReportsModule(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">
): Promise<OrgModules> {
  return await assertModule(ctx, organizationId, "central");
}
