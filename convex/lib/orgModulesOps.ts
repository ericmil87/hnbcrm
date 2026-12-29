/**
 * Core do liga/desliga de módulos opcionais (antes no handler de
 * `orgModules.setOrgModules`, extraído sem mudar comportamento). Usado também
 * pela aplicação do Rascunho de Operação do onboarding (tradução). Quem chama
 * já autorizou o `member` (settings:manage); ligar a tradução exige conta com
 * e-mail AQUI (porta crítica, como os toggles de IA). Uma op interna pode passar
 * `{ systemOp }` no lugar do membro, só para o módulo Relatórios (`central`).
 */
import { seesWholeOrg } from "./memberScope";
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { requireAccountWithEmail } from "./auth";
import { MODULE_LABELS, modulesOf, type OrgModules } from "./orgModules";
import { PLANS } from "./plans";
import { checkModule, resolveEntitlements } from "./entitlements";
import { prepareCatalogActivation } from "./catalogRelease";
import type { ConfigVia } from "./attendantConfigOps";

export type OrgModulesPatch = {
  units?: boolean;
  departments?: boolean;
  attribution?: boolean;
  central?: boolean;
  metaMessaging?: boolean;
  telegram?: boolean;
  translation?: boolean;
  scheduling?: boolean;
  /** Carteira por responsável (lib/memberScope.ts). Liga/desliga por `orgModules.setOrgModules` (Configurações) e `internalSetMemberScope`. */
  memberScope?: boolean;
  catalog?: boolean;
  /** Contatos fora do CRM (lib/ignoredChats.ts). Liga/desliga por `orgModules.setOrgModules`. */
  privateContacts?: boolean;
};

/** Ato de uma op interna, sem pessoa: auditoria `system`. */
export type SystemModulesActor = { systemOp: string };

/** Por que o plano não deixa LIGAR Relatórios agora (`null` = deixa). Legacy e sem billing sempre deixam. */
export function reportsModuleRefusal(org: Doc<"organizations">, now: number): string | null {
  const entitlements = resolveEntitlements(org, now);
  const check = checkModule(entitlements, "central");
  if (check.ok) return null;
  // "Renove" só quando o plano da conta já inclui o módulo; nos demais casos o que falta é plano.
  const stopped = (entitlements.status === "read_only" || entitlements.status === "canceled")
    && entitlements.plan !== null && PLANS[entitlements.plan].modules.includes("central");
  return stopped ? `Sua conta está em modo leitura: renove o plano para ligar ${MODULE_LABELS.central}.` : check.message;
}

export async function setOrgModulesCore(
  ctx: MutationCtx,
  params: {
    org: Doc<"organizations">;
    member: Doc<"teamMembers"> | SystemModulesActor;
    modules: OrgModulesPatch;
    via?: ConfigVia;
  },
): Promise<OrgModules> {
  const { modules, via } = params;
  const member = "systemOp" in params.member ? null : params.member;
  const systemOp = "systemOp" in params.member ? params.member.systemOp : null;
  let org = params.org;
  if (member && member.organizationId !== org._id) throw new Error("Organização não encontrada");
  if (!member && Object.keys(modules).some((key) => key !== "central")) {
    throw new Error("Op interna só liga ou desliga Relatórios");
  }
  const before = modulesOf(org);
  // Tradução automática: o texto do cliente passa a ir a um provedor de
  // tradução — porta crítica, como os toggles de IA (conta com e-mail).
  if (modules.translation === true && !before.translation) {
    await requireAccountWithEmail(ctx, member?.userId);
  }
  // Agendamento: gate de plano SÓ na transição desligado → ligado (desligar e reenviar `true`
  // com o módulo já ligado nunca recusa). Org legacy/sem billing passa (`gated: false`);
  // conta em modo leitura/cancelada/teste vencido tem `modules` zerado e também recusa.
  if (modules.scheduling === true && !before.scheduling) {
    const now0 = Date.now();
    const entitlements = resolveEntitlements(org, now0);
    const check = checkModule(entitlements, "scheduling");
    if (!check.ok) {
      const blocked = entitlements.gated && entitlements.plan !== null && entitlements.modules.scheduling === false
        && (entitlements.status === "read_only" || entitlements.status === "canceled" || entitlements.status === "trial");
      throw new ConvexError(
        blocked ? "Sua conta está em modo leitura: renove o plano para ligar o Agendamento." : check.message,
      );
    }
  }
  // Relatórios (`central`): mesmo recorte do Agendamento (só desligado → ligado; desligar nunca recusa;
  // legacy passa). O uso do módulo já ligado não reconfere o plano (`lib/reportsAccess.ts`).
  if (modules.central === true && !before.central) {
    const refusal = reportsModuleRefusal(org, Date.now());
    if (refusal) throw new ConvexError(refusal);
  }
  // Carteira por responsável: muda QUEM vê os dados dos clientes. Ligar exige conta com e-mail
  // e o mesmo gate de plano de Setores (só na transição desligado → ligado; desligar nunca recusa).
  // Quem liga ou desliga não pode ser alguém que a carteira restringe: um `agent` com
  // `settings:manage` explícito desligaria o módulo e passaria a ver a org inteira (mesma regra
  // de `channelConfigs.setChannelOwners`). Só na mudança de valor: reenviar o valor atual passa.
  if (modules.memberScope !== undefined && modules.memberScope !== before.memberScope && (!member || !seesWholeOrg(member))) {
    throw new ConvexError("Só administradores e gerentes ligam ou desligam a Carteira por responsável.");
  }
  if (modules.memberScope === true && !before.memberScope) {
    await requireAccountWithEmail(ctx, member?.userId);
    const entitlements = resolveEntitlements(org, Date.now());
    const check = checkModule(entitlements, "departments");
    if (!check.ok) {
      throw new ConvexError(`${MODULE_LABELS.memberScope} faz parte do plano ${PLANS[check.upgradeTo].label}.`);
    }
  }
  // Contatos fora do CRM: decide o que o CRM deixa de guardar. Mesmas regras da Carteira: só
  // admin/gerente muda; ligar exige conta com e-mail e o gate de plano de Setores (só na transição
  // desligado → ligado; desligar nunca recusa).
  if (modules.privateContacts !== undefined && modules.privateContacts !== before.privateContacts && (!member || !seesWholeOrg(member))) {
    throw new ConvexError(`Só administradores e gerentes ligam ou desligam ${MODULE_LABELS.privateContacts}.`);
  }
  if (modules.privateContacts === true && !before.privateContacts) {
    await requireAccountWithEmail(ctx, member?.userId);
    const entitlements = resolveEntitlements(org, Date.now());
    const check = checkModule(entitlements, "departments");
    if (!check.ok) {
      throw new ConvexError(`${MODULE_LABELS.privateContacts} faz parte do plano ${PLANS[check.upgradeTo].label}.`);
    }
  }
  // Catálogo: só liga quem a plataforma deixa (D-I), e só na transição desligado → ligado (quem já está ligado continua;
  // desligar nunca recusa). Sem gate de plano. `org` passa a ser o documento atual: a liberação pode ter sido gravada nele.
  const turnsCatalogOn = modules.catalog === true && !before.catalog;
  if (turnsCatalogOn) {
    const ready = await prepareCatalogActivation(ctx, org);
    if (!ready) throw new ConvexError(`${MODULE_LABELS.catalog} ainda não está liberado para esta organização.`);
    org = ready;
  }
  const current = org.settings.modules ?? {};
  const next = { ...current };
  for (const key of ["units", "departments", "attribution", "central", "metaMessaging", "telegram", "translation", "scheduling", "memberScope", "privateContacts", "catalog"] as const) {
    const value = modules[key];
    if (value !== undefined) next[key] = value;
  }
  // Org liberada ligando o catálogo sem ter escolhido: a extensão Loja nasce desligada, gravada (o padrão muda com a liberação).
  const catalog = org.settings.catalog;
  const shopChoice =
    turnsCatalogOn && catalog?.extensions?.shop === undefined ? { catalog: { ...catalog, extensions: { shop: false } } } : {};
  const now = Date.now();
  await ctx.db.patch(org._id, {
    settings: { ...org.settings, ...shopChoice, modules: next },
    // A conta mexeu em Relatórios: a migração não religa nem desliga por cima (`opsReportsMigration`).
    ...(member && modules.central !== undefined && modules.central !== before.central
      ? { reportsModuleChangedByOrgAt: now }
      : {}),
    updatedAt: now,
  });

  const after = modulesOf({ settings: { ...org.settings, modules: next } });

  // Meta Messaging (D12): desligar desativa os configs Instagram/Messenger ativos na MESMA
  // mutação; religar reativa só os marcados com disabledByModuleAt cuja conexão está "ok".
  let metaToggle: { action: "disabled" | "reenabled"; configIds: string[] } | null = null;
  if (before.metaMessaging !== after.metaMessaging) {
    const configs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
      .take(200);
    const touched: string[] = [];
    for (const c of configs) {
      if (c.channel !== "instagram" && c.channel !== "messenger") continue;
      if (!after.metaMessaging) {
        if (c.status !== "active") continue;
        await ctx.db.patch(c._id, { status: "disabled", disabledByModuleAt: now, updatedAt: now });
        touched.push(c._id);
      } else {
        if (c.disabledByModuleAt === undefined) continue;
        const conn = c.metaConnectionId ? await ctx.db.get(c.metaConnectionId) : null;
        if (conn && conn.authState === "ok") {
          await ctx.db.patch(c._id, { status: "active", disabledByModuleAt: undefined, updatedAt: now });
          touched.push(c._id);
        }
      }
    }
    metaToggle = { action: after.metaMessaging ? "reenabled" : "disabled", configIds: touched };
  }
  // Carteira por responsável ligada: carimba o número nos leads legados a partir das conversas
  // (ops paginado, re-agenda por cursor; ver opsMemberScope.ts).
  if (!before.memberScope && after.memberScope) {
    await ctx.scheduler.runAfter(0, internal.opsMemberScope.internalBackfillLeadChannel, {
      organizationId: org._id,
      dryRun: false,
    });
  }
  await ctx.db.insert("auditLogs", {
    organizationId: org._id,
    entityType: "organization",
    entityId: org._id,
    action: "update",
    ...(member ? { actorId: member._id, actorType: "human" as const } : { actorType: "system" as const }),
    changes: {
      before: {
        units: before.units,
        departments: before.departments,
        attribution: before.attribution,
        central: before.central,
        metaMessaging: before.metaMessaging,
        telegram: before.telegram,
        translation: before.translation,
        scheduling: before.scheduling,
        memberScope: before.memberScope,
        catalog: before.catalog,
        privateContacts: before.privateContacts,
      },
      after: {
        units: after.units,
        departments: after.departments,
        attribution: after.attribution,
        central: after.central,
        metaMessaging: after.metaMessaging,
        telegram: after.telegram,
        translation: after.translation,
        scheduling: after.scheduling,
        memberScope: after.memberScope,
        catalog: after.catalog,
        privateContacts: after.privateContacts,
      },
    },
    metadata: { modules: true, ...(via ? { via } : {}), ...(systemOp ? { op: systemOp } : {}) },
    description: describeModuleChange(before, after),
    // Carteira por responsável muda quem vê os dados dos clientes: troca dela é ato de segurança.
    severity: before.memberScope !== after.memberScope || before.privateContacts !== after.privateContacts ? "high" : "medium",
    createdAt: now,
  });
  if (metaToggle && metaToggle.configIds.length > 0) {
    await ctx.db.insert("auditLogs", {
      organizationId: org._id,
      entityType: "organization",
      entityId: org._id,
      action: "update",
      ...(member ? { actorId: member._id, actorType: "human" as const } : { actorType: "system" as const }),
      metadata: { metaMessaging: metaToggle.action, configIds: metaToggle.configIds },
      description:
        metaToggle.action === "disabled"
          ? "Desligou Instagram e Messenger: canais desativados junto com o módulo"
          : "Religou Instagram e Messenger: canais reativados",
      severity: "high",
      createdAt: now,
    });
  }
  return after;
}

const MODULE_AUDIT_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["units", "Unidades"],
  ["departments", "Setores"],
  ["attribution", "Atribuição"],
  ["central", "Relatórios"],
  ["metaMessaging", "Instagram e Messenger"],
  ["telegram", "Telegram"],
  ["translation", "Tradução automática"],
  ["scheduling", "Agendamento"],
  ["memberScope", "Carteira por responsável"],
  ["catalog", "Catálogo de produtos"],
  ["privateContacts", "Contatos fora do CRM"],
];

/** Texto do histórico: diz qual módulo mudou e para qual estado (quem lê não abre o antes/depois). */
export function describeModuleChange(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): string {
  const parts: string[] = [];
  for (const [key, label] of MODULE_AUDIT_LABELS) {
    const was = before[key] === true;
    const is = after[key] === true;
    if (was !== is) parts.push(`${label}: ${is ? "ligado" : "desligado"}`);
  }
  return parts.length > 0
    ? `Alterou os módulos da organização (${parts.join("; ")})`
    : "Alterou os módulos da organização";
}
