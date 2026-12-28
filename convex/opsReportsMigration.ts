/**
 * Relatórios: migração das contas que JÁ EXISTEM na estreia. Só `internal*`, paginadas por conta (`pageSize` 25, máximo
 * 100), idempotentes; as que escrevem têm `dryRun` padrão TRUE e, na execução real, se reagendam pelo `cursor`. Saída
 * e log só com ids de conta e contagens. Nada aqui envia e-mail, notificação, webhook ou cobrança. Nenhuma lê leads.
 *
 * ORDEM NA VIRADA (dry run de cada passo antes do real; PROD só com `--prod`; `pageSize` 50 para a lista de ids caber):
 *   1. npx convex run opsReportsMigration:internalPlanReportsMigration '{"pageSize":50}'          (nunca escreve)
 *   2. npx convex run opsReportsMigration:internalEnableReportsModule '{"pageSize":50}'
 *      npx convex run opsReportsMigration:internalEnableReportsModule '{"dryRun":false}'
 *   3. npx convex run opsReportsMigration:internalApplyReportsDefaults '{"pageSize":50}'
 *      npx convex run opsReportsMigration:internalApplyReportsDefaults '{"dryRun":false}'
 *   4. npx convex run opsReportsMigration:internalMarkCentralUsers '{"pageSize":50}'
 *      npx convex run opsReportsMigration:internalMarkCentralUsers '{"dryRun":false}'
 *   5. por conta, o passado: `opsTeamBackfill:internalBackfillAssignments`, `internalBackfillMemberDaily`,
 *      `internalVerifyMemberDaily` e `opsImportedLeads:internalBackfillImportedLeads` (cabeçalhos de lá).
 *   6. ligar a env `REPORTS_V2`.
 * O passo 2 já muda a tela ANTES do passo 6: o módulo `central` ligado mostra a Central atual (com textos de
 * hotelaria) no menu e o atalho dela no Painel. Rode 2 a 6 na mesma janela.
 *
 * CONVERSA (`lib/hospitalityInbox.ts`): os textos de hotel (tipo "Lead de reserva", "Convertido / Não convertido" com
 * check-in, check-out e hóspedes, estadia) dependem de: central ligado E (módulo `units` ligado OU ramo da conta =
 * hotelaria OU a conta usava a Central antes da migração (`reportsCohortNoteFrom` definido) OU (a op NÃO ligou o módulo
 * (`reportsEnabledByMigrationAt` indefinido) E a conta não está em REPORTS_V2)). A última parte preserva o
 * comportamento de hoje até a estreia. Conta ligada pela op não ganha os textos; quem já usava continua igual; depois
 * da estreia, conta nova que liga Relatórios sem ser hotel não ganha.
 *
 * O DONO PRECISA SABER ANTES:
 *  - cada conta ligada ganha no Histórico "Alterou os módulos da organização (Relatórios: ligado)", ator de sistema
 *    (o desfazer grava a linha de "desligado");
 *  - no `/admin`, o uso de "Central" passa a contar todas as contas migradas;
 *  - `opsBilling:internalSetOrgPlan` passa a listar `central` em `outOfPlanModules` para legacy que mudar para um plano
 *    sem o módulo (só informativo);
 *  - quem DESLIGOU Relatórios antes deste código é religado (decisão: todas as contas recebem). O plano e o passo 2
 *    contam essas contas em `explicitly_off`. Um desfazer também grava o módulo como desligado, então depois dele a
 *    contagem inclui as contas que a op havia ligado.
 *
 * DESFAZER: `REPORTS_V2` vazia (telas) e, para o módulo, só nas contas que o passo 2 ligou e ninguém mexeu depois:
 *   npx convex run opsReportsMigration:internalDisableReportsModuleFromMigration '{"pageSize":50}'
 *   npx convex run opsReportsMigration:internalDisableReportsModuleFromMigration '{"dryRun":false}'
 * O padrão de página do passo 3 e a marca do passo 4 ficam (só aparecem com o módulo e a env ligados).
 *
 * O dry run devolve UMA página, com os totais dela: siga com `cursor` = `nextCursor` até `isDone`. No real, os totais
 * acumulados saem no log por página (`npx convex logs`).
 *
 * CONTA PULADA pelos passos 2 a 4: sem nenhuma pessoa ativa (`skipped_no_team`). Só o passo 2 pula a parada
 * (`skipped_inactive`: com plano e em modo leitura, cancelada ou com teste vencido; legacy nunca é parada): os passos 3
 * e 4 a tratam, porque quem usava a Central continua abrindo os Relatórios. Conta apagada não tem documento e não
 * aparece. Rodar de novo depois que ela voltar migra. O desfazer não pula ninguém.
 *
 * O QUE NÃO SE GRAVA, de propósito:
 *  - vocabulário: `resolveLabels` resolve o padrão do ramo (ou o geral) na leitura; gravar congelaria o padrão. A Central
 *    antiga diz "reservas" em texto fixo; conta sem ramo passa a ler "vendas" nas telas novas;
 *  - modelo de Painel e de Relatórios: `dashboardLayouts.get` entrega o modelo do ramo a quem não salvou nada.
 * A ÚNICA exceção: conta que USAVA a Central e não tem ramo (vazio ou "outro") cairia no modelo `servicos`, sem os blocos
 * que a Central mostra. Hotelaria não é ramo do cadastro, então o passo 3 grava o modelo `hotelaria` como padrão da conta
 * só na "Visão geral" de Relatórios (as outras páginas e o Painel são iguais em todo ramo). O ramo da conta não muda (ele
 * mexeria no vocabulário e na IA).
 *
 * "USAVA A CENTRAL" = módulo `central` ligado, sem ter sido a migração que ligou E sem ninguém da conta ter ligado ou
 * desligado depois deste código (`reportsModuleChangedByOrgAt`): senão, numa reexecução, quem ligou à mão depois
 * passaria por usuário antigo. O custo: quem usava e desligou e religou entre o deploy e os passos 3 e 4 fica sem a
 * marca. A Central só lê, então não há registro de uso confiável além do módulo.
 *
 * O passo 3 carimba `reportsDefaultsAppliedAt` na conta que tratou e não volta nela: "restaurar padrão" do admin vale.
 *
 * O padrão gravado pelo passo 3 leva um admin da conta em `updatedBy` (campo obrigatório), e `opsMemberPurge` conta isso
 * como rastro dele. Se a purga de um vínculo errado travar aí, outra pessoa salva ou restaura o padrão da "Visão geral"
 * (salvar troca o `updatedBy`, restaurar apaga o documento).
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { hasReportsOverviewDefault, insertReportsOverviewDefault } from "./dashboardLayouts";
import { isMembershipRevoked } from "./lib/auth";
import { resolveEntitlements } from "./lib/entitlements";
import { modulesOf } from "./lib/orgModules";
import { reportsModuleRefusal, setOrgModulesCore } from "./lib/orgModulesOps";
import { HOSPITALITY_SEGMENT } from "./lib/orgLabels";

const DEFAULT_PAGE = 25;
const MAX_PAGE = 100;
/** Ids devolvidos por categoria numa página; acima disso a categoria aparece em `truncated`. */
export const IDS_PER_CATEGORY = 50;
const MEMBERS_SCAN = 200;

type Org = Doc<"organizations">;
type Totals = Record<string, number>;
type Ids = Record<string, Id<"organizations">[]>;

const totalsValidator = v.record(v.string(), v.number());
const PAGE_ARGS = {
  cursor: v.optional(v.union(v.string(), v.null())),
  /** Contas por execução, de 1 a 100 (padrão 25). */
  pageSize: v.optional(v.number()),
};
const OP_ARGS = {
  ...PAGE_ARGS,
  dryRun: v.optional(v.boolean()),
  /** Interno: a soma das páginas anteriores da mesma execução real. */
  totals: v.optional(totalsValidator),
};
const pageReturns = {
  totals: totalsValidator,
  ids: v.record(v.string(), v.array(v.id("organizations"))),
  /** Categorias cuja lista de ids foi cortada (o total segue certo). */
  truncated: v.array(v.string()),
  isDone: v.boolean(),
  nextCursor: v.union(v.string(), v.null()),
};
const opReturns = v.object({ dryRun: v.boolean(), ...pageReturns });

function tally(totals: Totals) {
  const ids: Ids = {};
  const truncated = new Set<string>();
  const add = (category: string, organizationId?: Id<"organizations">) => {
    totals[category] = (totals[category] ?? 0) + 1;
    if (!organizationId) return;
    const list = (ids[category] ??= []);
    if (list.length < IDS_PER_CATEGORY) list.push(organizationId);
    else truncated.add(category);
  };
  return { add, result: () => ({ totals, ids, truncated: [...truncated] }) };
}

async function pageOfOrgs(ctx: MutationCtx, args: { cursor?: string | null; pageSize?: number }) {
  const pageSize = args.pageSize ?? DEFAULT_PAGE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE) {
    throw new ConvexError(`pageSize deve ser um inteiro de 1 a ${MAX_PAGE}`);
  }
  const page = await ctx.db.query("organizations").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
  return { orgs: page.page, pageSize, isDone: page.isDone, nextCursor: page.isDone ? null : page.continueCursor };
}

/** Uma pessoa ativa da conta (admin, se houver); `null` = sem equipe. */
async function activePerson(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<Doc<"teamMembers"> | null> {
  let first: Doc<"teamMembers"> | null = null;
  let seen = 0;
  const people = ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"));
  for await (const member of people) {
    if (!isMembershipRevoked(member)) {
      if (member.role === "admin") return member;
      first ??= member;
    }
    if (++seen >= MEMBERS_SCAN) break;
  }
  return first;
}

/** Conta parada: tem plano e está em modo leitura, cancelada ou com o teste vencido. */
function isStopped(org: Org, now: number): boolean {
  const entitlements = resolveEntitlements(org, now);
  return entitlements.gated && !entitlements.aiAllowed;
}

function enableVerdict(org: Org, now: number): "already_on" | "turned_off_by_org" | "can_enable" | "blocked_by_plan" {
  if (modulesOf(org).central) return "already_on";
  if (org.reportsModuleChangedByOrgAt !== undefined) return "turned_off_by_org";
  return reportsModuleRefusal(org, now) === null ? "can_enable" : "blocked_by_plan";
}

const usedCentralBefore = (org: Org) =>
  modulesOf(org).central && org.reportsEnabledByMigrationAt === undefined && org.reportsModuleChangedByOrgAt === undefined;

/** Desligado gravado sem marca de quem: desligou antes deste código (ou foi um desfazer). O passo 2 religa. */
const explicitlyOff = (org: Org) => org.settings.modules?.central === false;

function hasSegment(org: Org): boolean {
  const industry = (org.onboardingMeta?.industry ?? "").trim().toLowerCase();
  return industry !== "" && industry !== "outro";
}

/** Candidata ao modelo de hotelaria: usava a Central sem ramo. */
const isHotelCandidate = (org: Org) => usedCentralBefore(org) && !hasSegment(org);

type Step = "internalEnableReportsModule" | "internalApplyReportsDefaults" | "internalMarkCentralUsers"
  | "internalDisableReportsModuleFromMigration";

/** Percorre uma página de contas; na execução real loga e reagenda a mesma op. */
async function runStep(
  ctx: MutationCtx,
  step: Step,
  args: { dryRun?: boolean; cursor?: string | null; pageSize?: number; totals?: Totals },
  visit: (org: Org, run: { dryRun: boolean; now: number; add: ReturnType<typeof tally>["add"] }) => Promise<void>,
): Promise<typeof opReturns.type> {
  const dryRun = args.dryRun ?? true;
  const page = await pageOfOrgs(ctx, args);
  const { add, result } = tally({ ...(args.totals ?? {}) });
  const now = Date.now();
  for (const org of page.orgs) {
    add("scanned");
    await visit(org, { dryRun, now, add });
  }
  const out = { dryRun, ...result(), isDone: page.isDone, nextCursor: page.nextCursor };
  if (!dryRun) {
    console.log(`[opsReportsMigration] ${JSON.stringify({ step, cursor: args.cursor ?? null, pageSize: page.pageSize, ...out })}`);
    if (page.nextCursor) {
      await ctx.scheduler.runAfter(0, internal.opsReportsMigration[step], {
        dryRun, pageSize: page.pageSize, cursor: page.nextCursor, totals: out.totals,
      });
    }
  }
  return out;
}

/**
 * O que a migração faria, conta a conta. NUNCA escreve; é mutation só para ter o relógio (teste vencido). Cada conta
 * sem equipe sai só em `skipped_no_team`; as demais, numa categoria do passo 2 (`skipped_inactive`, `already_on`,
 * `turned_off_by_org`, `can_enable`, `blocked_by_plan`; `explicitly_off` acompanha `can_enable`) e nas marcas de
 * Central, ramo, vocabulário e layout.
 */
export const internalPlanReportsMigration = internalMutation({
  args: PAGE_ARGS,
  returns: v.object(pageReturns),
  handler: async (ctx, args) => {
    const page = await pageOfOrgs(ctx, args);
    const { add, result } = tally({});
    const now = Date.now();
    for (const org of page.orgs) {
      add("scanned");
      if (!(await activePerson(ctx, org._id))) {
        add("skipped_no_team", org._id);
        continue;
      }
      const verdict = isStopped(org, now) ? "skipped_inactive" : enableVerdict(org, now);
      add(verdict, org._id);
      if (verdict === "can_enable" && explicitlyOff(org)) add("explicitly_off", org._id);
      if (usedCentralBefore(org)) add("uses_central", org._id);
      add(hasSegment(org) ? "with_segment" : "without_segment", org._id);
      add(org.settings.labels ? "labels_saved" : "labels_default", org._id);
      const layout = await ctx.db
        .query("dashboardLayouts")
        .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
        .first();
      add(layout ? "layout_saved" : "layout_none", org._id);
      if (
        isHotelCandidate(org) && org.reportsDefaultsAppliedAt === undefined && !(await hasReportsOverviewDefault(ctx, org._id))
      ) {
        add("needs_hotel_template", org._id);
      }
    }
    return { ...result(), isDone: page.isDone, nextCursor: page.nextCursor };
  },
});

/**
 * Liga Relatórios em quem pode (legacy sempre; os demais só com o plano incluindo), pela porta `setOrgModulesCore`
 * (auditoria `system`) e marca a conta. Quem a conta desligou DEPOIS deste código não é religado; o que já estava
 * desligado antes é, e sai também em `explicitly_off`.
 */
export const internalEnableReportsModule = internalMutation({
  args: OP_ARGS,
  returns: opReturns,
  handler: async (ctx, args): Promise<typeof opReturns.type> =>
    await runStep(ctx, "internalEnableReportsModule", args, async (org, { dryRun, now, add }) => {
      if (!(await activePerson(ctx, org._id))) return add("skipped_no_team", org._id);
      if (isStopped(org, now)) return add("skipped_inactive", org._id);
      const verdict = enableVerdict(org, now);
      if (verdict !== "can_enable") return add(verdict, org._id);
      add("enabled", org._id);
      if (explicitlyOff(org)) add("explicitly_off", org._id);
      if (dryRun) return;
      await setOrgModulesCore(ctx, { org, member: { systemOp: "opsReportsMigration" }, modules: { central: true } });
      await ctx.db.patch(org._id, { reportsEnabledByMigrationAt: now });
    }),
});

/** Desfaz o passo 2: só as contas com a marca da op e que não ligaram nem desligaram o módulo depois. */
export const internalDisableReportsModuleFromMigration = internalMutation({
  args: OP_ARGS,
  returns: opReturns,
  handler: async (ctx, args): Promise<typeof opReturns.type> =>
    await runStep(ctx, "internalDisableReportsModuleFromMigration", args, async (org, { dryRun, add }) => {
      if (org.reportsEnabledByMigrationAt === undefined) return;
      if (org.reportsModuleChangedByOrgAt !== undefined) return add("kept_changed_by_org", org._id);
      add("disabled", org._id);
      if (dryRun) return;
      if (modulesOf(org).central) {
        await setOrgModulesCore(ctx, { org, member: { systemOp: "opsReportsMigration" }, modules: { central: false } });
      }
      await ctx.db.patch(org._id, { reportsEnabledByMigrationAt: undefined });
    }),
});

/** Grava só o que a leitura não resolve: o modelo de hotelaria de quem usava a Central sem ramo (cabeçalho). */
export const internalApplyReportsDefaults = internalMutation({
  args: OP_ARGS,
  returns: opReturns,
  handler: async (ctx, args): Promise<typeof opReturns.type> =>
    await runStep(ctx, "internalApplyReportsDefaults", args, async (org, { dryRun, now, add }) => {
      const person = await activePerson(ctx, org._id);
      if (!person) return add("skipped_no_team", org._id);
      if (org.reportsDefaultsAppliedAt !== undefined) return add("already_applied", org._id);
      if (!isHotelCandidate(org)) return add("resolved_on_read", org._id);
      const saved = await hasReportsOverviewDefault(ctx, org._id);
      add(saved ? "resolved_on_read" : "hotel_template", org._id);
      if (dryRun) return;
      if (!saved) {
        await insertReportsOverviewDefault(ctx, {
          organizationId: org._id,
          segment: HOSPITALITY_SEGMENT,
          updatedBy: person._id,
          systemOp: "opsReportsMigration",
          now,
        });
      }
      await ctx.db.patch(org._id, { reportsDefaultsAppliedAt: now });
    }),
});

/** Marca quem usava a Central: `reports.getAccess` devolve `cohortNote` para a nota de primeira abertura. */
export const internalMarkCentralUsers = internalMutation({
  args: OP_ARGS,
  returns: opReturns,
  handler: async (ctx, args): Promise<typeof opReturns.type> =>
    await runStep(ctx, "internalMarkCentralUsers", args, async (org, { dryRun, now, add }) => {
      if (!(await activePerson(ctx, org._id))) return add("skipped_no_team", org._id);
      if (!usedCentralBefore(org)) return add("not_central_user", org._id);
      if (org.reportsCohortNoteFrom !== undefined) return add("already_marked", org._id);
      add("marked", org._id);
      if (!dryRun) await ctx.db.patch(org._id, { reportsCohortNoteFrom: now });
    }),
});
