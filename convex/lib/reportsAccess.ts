/**
 * Relatórios: o interruptor `REPORTS_V2` e o retrato de acesso que tela, REST e Copiloto consultam.
 * A regra de QUEM vê é `teamReportAccess` (`lib/teamCredit.ts`). Ver docs/architecture/dashboard.md.
 */
import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import { checkModule, resolveEntitlements } from "./entitlements";
import { parseMetricsRollupFlag } from "./metricsRules";
import { assertModule, modulesOf, type OrgModules } from "./orgModules";
import { hasPermission, resolvePermissions } from "./permissions";
import { PLANS, type PlanKey } from "./plans";
import { teamReportAccess, type TeamReportAccess } from "./teamCredit";

/** Estado do módulo Relatórios (`central`) para quem pergunta. */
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
};

/** Env `REPORTS_V2`, mesmo formato de `METRICS_ROLLUP` (`on`, `orgs:<ids>`, `except:<ids>`). */
export function reportsV2Enabled(organizationId: string): boolean {
  return parseMetricsRollupFlag(process.env.REPORTS_V2, organizationId);
}

/**
 * Lê no máximo a conta e o membro; sem relógio (serve a query). Quem chama já autenticou o ator: este
 * resolvedor só confere que o membro é da organização.
 */
export async function resolveReportsAccess(
  ctx: { db: QueryCtx["db"] },
  args: { organizationId: Id<"organizations">; actorMemberId: Id<"teamMembers"> }
): Promise<ReportsAccessInfo> {
  const [org, member] = await Promise.all([ctx.db.get(args.organizationId), ctx.db.get(args.actorMemberId)]);
  if (!org) throw new ConvexError("Organização não encontrada");
  if (!member || member.organizationId !== org._id) {
    throw new ConvexError("Membro não encontrado nesta organização");
  }
  const enabled = reportsV2Enabled(org._id);
  const access = teamReportAccess(member);
  const base = { enabled, access, canSeeTeam: access === "team", memberId: member._id };

  if (!enabled || isMembershipRevoked(member)) return { ...base, reports: "hidden" };
  if (modulesOf(org).central) return { ...base, reports: "on" };
  if (!hasPermission(resolvePermissions(member.role, member.permissions), "settings", "manage")) {
    return { ...base, reports: "hidden" };
  }
  // `now = 0`: query não lê o relógio. Só o teste depende dele, e teste vencido ou não mede pelo mesmo plano.
  const entitlements = resolveEntitlements(org, 0);
  const check = checkModule(entitlements, "central");
  if (check.ok) return { ...base, reports: "can_enable" };
  // Conta parada (modo leitura/cancelada) cujo plano já inclui o módulo: não há plano a oferecer.
  if (entitlements.plan && PLANS[entitlements.plan].modules.includes("central")) {
    return { ...base, reports: "hidden" };
  }
  return { ...base, reports: "needs_plan", upgradeTo: check.upgradeTo };
}

/**
 * Gate das consultas de Relatórios e da escrita de páginas/cartões: exige o módulo LIGADO, sem reconferir o
 * plano (quem já ligou continua). O plano só é conferido ao ligar (`setOrgModulesCore`).
 */
export async function assertReportsModule(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">
): Promise<OrgModules> {
  return await assertModule(ctx, organizationId, "central");
}
