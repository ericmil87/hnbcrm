/**
 * Layouts do Painel e de Relatórios e as páginas próprias. A regra (resolução, o que pode ser salvo, o que
 * é preservado) mora em `lib/dashboardLayout.ts`; aqui ficam acesso, leitura, escrita e auditoria.
 * Toda função recusa, antes de ler, quando `REPORTS_V2` está desligado para a conta.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { buildAuditDescription } from "./lib/auditDescription";
import { requireAuth, requirePermission } from "./lib/auth";
import {
  LAYOUT_SCHEMA_VERSION,
  MAX_BASE_TEMPLATE,
  MAX_PAGE_TITLE,
  MAX_PERSONAL_PAGES,
  isBuiltinPageKey,
  normalizePageKey,
  renderableItems,
  resolveLayout,
  templateItems,
  validateLayoutItems,
  type DashboardSurface,
  type LayoutAccess,
  type LayoutItem,
} from "./lib/dashboardLayout";
import { modulesOf } from "./lib/orgModules";
import { hasPermission, resolvePermissions } from "./lib/permissions";
import { assertReportsModule, reportsV2Enabled } from "./lib/reportsAccess";
import { teamReportAccess } from "./lib/teamCredit";
import {
  MAX_PAGES_PER_ORG,
  REPORT_PAGE_KEYS,
  TEMPLATE_SEGMENTS,
  templateSegmentFor,
  type TemplateRole,
} from "./lib/widgetCatalog";

/** Documentos de um escopo numa superfície: páginas fixas + próprias, com folga. */
const SCOPE_DOCS = 30;
/** Documentos de Relatórios da conta inteira (conta + pessoas), só para apagar uma página da conta. */
const SURFACE_DOCS = 3000;

const surfaceValidator = v.union(v.literal("painel"), v.literal("relatorios"));
const sizeValidator = v.union(v.literal("P"), v.literal("M"), v.literal("G"));
const itemValidator = v.object({
  key: v.string(),
  widgetId: v.string(),
  size: sizeValidator,
  hidden: v.optional(v.boolean()),
  config: v.optional(v.object({
    metric: v.string(),
    splitBy: v.optional(v.string()),
    period: v.string(),
    view: v.string(),
    fieldKey: v.optional(v.string()),
    title: v.optional(v.string()),
  })),
});
const itemsValidator = v.array(itemValidator);
const roleValidator = v.union(v.literal("gestor"), v.literal("atendente"));

const pageValidator = v.object({
  pageKey: v.optional(v.string()),
  kind: v.union(v.literal("builtin"), v.literal("org"), v.literal("member")),
  title: v.optional(v.string()),
  source: v.union(v.literal("member"), v.literal("org"), v.literal("template")),
  items: itemsValidator,
  templateItems: itemsValidator,
  orgItems: v.optional(itemsValidator),
  orgTemplateItems: v.optional(itemsValidator),
  updatedAt: v.optional(v.number()),
  orgUpdatedAt: v.optional(v.number()),
  baseTemplate: v.optional(v.string()),
});

type Page = {
  pageKey?: string;
  kind: "builtin" | "org" | "member";
  title?: string;
  source: "member" | "org" | "template";
  items: LayoutItem[];
  templateItems: LayoutItem[];
  orgItems?: LayoutItem[];
  orgTemplateItems?: LayoutItem[];
  updatedAt?: number;
  orgUpdatedAt?: number;
  baseTemplate?: string;
};

type Layout = Doc<"dashboardLayouts">;
type Actor = {
  member: Doc<"teamMembers">;
  org: Doc<"organizations">;
  access: LayoutAccess;
  role: TemplateRole;
};

function assertEnabled(organizationId: Id<"organizations">): void {
  if (!reportsV2Enabled(organizationId)) throw new ConvexError("Recurso ainda não disponível para esta conta");
}

function can(member: Doc<"teamMembers">, category: "reports" | "settings", level: string): boolean {
  return hasPermission(resolvePermissions(member.role, member.permissions), category, level);
}

/** Pessoa ativa da conta. Relatórios pede também `reports:view`; membro IA não tem layout. */
async function loadActor(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  surface: DashboardSurface,
  orgDefault = false
): Promise<Actor> {
  const member = orgDefault
    ? await requirePermission(ctx, organizationId, "settings", "manage")
    : await requireAuth(ctx, organizationId);
  if (member.type !== "human") throw new ConvexError("Disponível só para pessoas da equipe");
  if (surface === "relatorios" && !can(member, "reports", "view")) throw new Error("Permissão insuficiente");
  const org = await ctx.db.get(organizationId);
  if (!org) throw new ConvexError("Organização não encontrada");
  const canSeeTeam = teamReportAccess(member) === "team";
  return {
    member,
    org,
    access: { canSeeTeam, reportsModuleOn: modulesOf(org).central },
    role: canSeeTeam ? "gestor" : "atendente",
  };
}

/** Documentos de um escopo: `memberId` ausente = os da conta. */
async function scopeDocs(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  surface: DashboardSurface,
  memberId: Id<"teamMembers"> | undefined
): Promise<Layout[]> {
  return await ctx.db
    .query("dashboardLayouts")
    .withIndex("by_organization_and_surface_and_member", (q) =>
      q.eq("organizationId", organizationId).eq("surface", surface).eq("memberId", memberId)
    )
    .take(SCOPE_DOCS);
}

/** A conta já tem padrão salvo na "Visão geral" de Relatórios? */
export async function hasReportsOverviewDefault(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<boolean> {
  return (await scopeDocs(ctx, organizationId, "relatorios", undefined)).some((d) => d.pageKey === undefined);
}

/**
 * Só para a migração (`opsReportsMigration`): grava o modelo de um ramo como padrão da conta na "Visão geral" de
 * Relatórios, quando ainda não há um. Sem pessoa no ato (auditoria `system`); `updatedBy` é um membro da conta porque
 * o campo é obrigatório. Não confere `REPORTS_V2`: roda antes da estreia.
 */
export async function insertReportsOverviewDefault(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; segment: string; updatedBy: Id<"teamMembers">; systemOp: string; now: number }
): Promise<boolean> {
  const member = await ctx.db.get(args.updatedBy);
  if (!member || member.organizationId !== args.organizationId) throw new ConvexError("Membro não encontrado nesta organização");
  if (await hasReportsOverviewDefault(ctx, args.organizationId)) return false;
  const items = checkedItems(
    templateItems({ industry: args.segment, role: "gestor", surface: "relatorios" }),
    { canSeeTeam: true, reportsModuleOn: true },
    "relatorios",
    []
  );
  const layoutId = await ctx.db.insert("dashboardLayouts", {
    organizationId: args.organizationId,
    surface: "relatorios",
    scope: "org",
    schemaVersion: LAYOUT_SCHEMA_VERSION,
    baseTemplate: args.segment,
    items,
    updatedAt: args.now,
    updatedBy: args.updatedBy,
  });
  const metadata = { surface: "relatorios" as const, scope: "org" as const, op: args.systemOp };
  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "dashboardLayout",
    entityId: layoutId,
    action: "create",
    actorType: "system",
    metadata,
    description: buildAuditDescription({ action: "create", entityType: "dashboardLayout", metadata }),
    severity: "low",
    createdAt: args.now,
  });
  return true;
}

const findPage = (docs: Layout[], pageKey: string | undefined) => docs.find((d) => d.pageKey === pageKey);

/**
 * Padrão da conta de uma página. No Painel há um por papel (documento antigo, sem `role`, é o do gestor);
 * em Relatórios, um por página.
 */
function orgDefaults(docs: Layout[], surface: DashboardSurface, pageKey: string | undefined, role: TemplateRole) {
  return docs.filter((d) => d.pageKey === pageKey && (surface !== "painel" || (d.role ?? "gestor") === role));
}

/** O que o papel do padrão pode ver: o do atendente nunca leva cartão de equipe. Relatórios não tem papel. */
function accessForRole(actor: Actor, surface: DashboardSurface, role: TemplateRole): LayoutAccess {
  if (surface !== "painel") return actor.access;
  return { ...actor.access, canSeeTeam: actor.access.canSeeTeam && role === "gestor" };
}

/** Cartão de equipe, ou cartão criado com o módulo desligado. O que ninguém desenha (id de outra versão) não conta. */
function hidesItems(items: LayoutItem[], access: LayoutAccess): boolean {
  const everything: LayoutAccess = { ...access, canSeeTeam: true, reportsModuleOn: true };
  return renderableItems(items, access).length < renderableItems(items, everything).length;
}

/**
 * O padrão dos gestores é só de quem vê a equipe: os demais não recebem os cartões de equipe, e salvar (ou
 * apagar) o padrão os tiraria de todos os gestores sem que a pessoa soubesse. Idem a página Equipe de Relatórios,
 * que `get` nem entrega a eles.
 */
function assertCanChangeOrgDefault(actor: Actor, role: TemplateRole | undefined, pageKey: string | undefined): void {
  if (actor.access.canSeeTeam) return;
  if (role === "gestor") throw new ConvexError("Só quem vê a equipe pode mudar o padrão dos gestores");
  if (pageKey === "team") throw new ConvexError("Só quem vê a equipe pode mudar o padrão desta página");
}

/** `expected` ausente = bundle antigo, sem conferência; 0 = "não havia documento salvo". */
function assertUnchanged(doc: Layout | undefined, expected: number | undefined): void {
  if (expected !== undefined && expected !== (doc?.updatedAt ?? 0)) {
    throw new ConvexError("Esta página mudou em outra aba. Atualize e tente de novo.");
  }
}
/** Só a definição de uma página própria tem `title` (o ajuste pessoal de uma página da conta não tem). */
const isPageDefinition = (doc: Layout) => doc.title !== undefined;

/** `pageKey` do argumento: o Painel não tem páginas; em Relatórios `overview` é a ausência. */
function pageKeyArg(surface: DashboardSurface, pageKey: string | undefined): string | undefined {
  if (surface === "painel" && pageKey !== undefined) throw new ConvexError("O Painel não tem páginas");
  return normalizePageKey(pageKey);
}

function cleanTitle(title: string): string {
  const clean = title.trim();
  if (!clean) throw new ConvexError("Dê um nome à página");
  if (clean.length > MAX_PAGE_TITLE) throw new ConvexError(`O nome da página aceita até ${MAX_PAGE_TITLE} caracteres`);
  return clean;
}

function checkedItems(
  items: LayoutItem[],
  access: LayoutAccess,
  surface: DashboardSurface,
  existingItems: LayoutItem[]
): LayoutItem[] {
  const result = validateLayoutItems(items, { ...access, surface, existingItems });
  if (!result.ok) throw new ConvexError(result.error);
  return result.items;
}

/** Grava o layout de uma página num escopo (cria ou atualiza o documento). */
async function writeLayout(
  ctx: MutationCtx,
  actor: Actor,
  args: { surface: DashboardSurface; pageKey?: string; items: LayoutItem[]; baseTemplate?: string; role?: TemplateRole },
  scope: "org" | "member",
  doc: Layout | undefined,
  now: number
): Promise<Id<"dashboardLayouts">> {
  const baseTemplate = args.baseTemplate?.slice(0, MAX_BASE_TEMPLATE);
  const values = {
    items: args.items,
    schemaVersion: LAYOUT_SCHEMA_VERSION,
    // Sempre cresce, mesmo com duas escritas no mesmo milissegundo: é o que `expectedUpdatedAt` compara.
    updatedAt: Math.max(now, (doc?.updatedAt ?? 0) + 1),
    updatedBy: actor.member._id,
    ...(args.role !== undefined ? { role: args.role } : {}),
    ...(baseTemplate !== undefined ? { baseTemplate } : {}),
  };
  if (doc) {
    await ctx.db.patch(doc._id, values);
    return doc._id;
  }
  return await ctx.db.insert("dashboardLayouts", {
    organizationId: actor.org._id,
    surface: args.surface,
    scope,
    ...(scope === "member" ? { memberId: actor.member._id } : {}),
    ...(args.pageKey !== undefined ? { pageKey: args.pageKey } : {}),
    ...values,
  });
}

async function audit(
  ctx: MutationCtx,
  actor: Actor,
  entry: {
    layoutId: Id<"dashboardLayouts">;
    action: "create" | "update" | "delete";
    metadata: { surface: DashboardSurface; pageKey?: string; title?: string; scope: "org" | "member"; role?: TemplateRole };
    changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
  },
  now: number
): Promise<void> {
  // O nome de página pessoal é só de quem a criou: não vai para a auditoria da conta.
  const { title, ...rest } = entry.metadata;
  const metadata = entry.metadata.scope === "org" && title !== undefined ? { ...rest, title } : rest;
  await ctx.db.insert("auditLogs", {
    organizationId: actor.org._id,
    entityType: "dashboardLayout",
    entityId: entry.layoutId,
    action: entry.action,
    actorId: actor.member._id,
    actorType: "human",
    metadata,
    ...(entry.changes ? { changes: entry.changes } : {}),
    description: buildAuditDescription({ action: entry.action, entityType: "dashboardLayout", metadata }),
    severity: entry.action === "delete" ? "medium" : "low",
    createdAt: now,
  });
}

const cardCount = (items: LayoutItem[]) => (items.length === 1 ? "1 cartão" : `${items.length} cartões`);

/**
 * Layouts da pessoa e da conta numa superfície, já resolvidos e filtrados pelo que ela pode ver. Feita para
 * ser assinada: lê só os documentos de layout, a conta e o membro.
 */
export const get = query({
  args: {
    organizationId: v.id("organizations"),
    surface: surfaceValidator,
    /** Painel: de qual papel devolver o padrão da conta (`orgItems`). Só com `settings:manage`. */
    role: v.optional(roleValidator),
  },
  returns: v.object({
    surface: surfaceValidator,
    canSeeTeam: v.boolean(),
    canSaveOrgDefault: v.boolean(),
    /** Só no Painel: de qual papel a pessoa pode salvar ou apagar o padrão. */
    canSaveOrgDefaultByRole: v.optional(v.object({ gestor: v.boolean(), atendente: v.boolean() })),
    reportsModuleOn: v.boolean(),
    template: v.object({ segment: v.union(...TEMPLATE_SEGMENTS.map((s) => v.literal(s))), role: roleValidator }),
    orgRole: roleValidator,
    pages: v.array(pageValidator),
  }),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface);
    const { access, role, member, org } = actor;
    const industry = org.onboardingMeta?.industry;
    if (args.role !== undefined && !can(member, "settings", "manage")) throw new Error("Permissão insuficiente");
    const orgRole = args.role ?? role;
    const orgAccess = accessForRole(actor, args.surface, orgRole);
    const manages = can(member, "settings", "manage");
    const header = {
      surface: args.surface,
      canSeeTeam: access.canSeeTeam,
      canSaveOrgDefault: manages,
      ...(args.surface === "painel"
        ? { canSaveOrgDefaultByRole: { gestor: manages && access.canSeeTeam, atendente: manages } }
        : {}),
      reportsModuleOn: access.reportsModuleOn,
      template: { segment: templateSegmentFor(industry), role },
      orgRole,
    };
    // Módulo desligado esconde as páginas de Relatórios, sem apagar nada.
    if (args.surface === "relatorios" && !access.reportsModuleOn) return { ...header, pages: [] as Page[] };

    const orgDocs = await scopeDocs(ctx, org._id, args.surface, undefined);
    const mine = await scopeDocs(ctx, org._id, args.surface, member._id);
    const keys: (string | undefined)[] =
      args.surface === "painel"
        ? [undefined]
        : [
            ...REPORT_PAGE_KEYS.filter((k) => k !== "team" || access.canSeeTeam).map(normalizePageKey),
            ...[...orgDocs, ...mine].filter(isPageDefinition).map((d) => d.pageKey),
          ];

    const pages = keys.map((pageKey): Page => {
      // A definição de uma página da conta vale para qualquer papel; o padrão a editar é o do papel pedido.
      const definition = findPage(orgDocs, pageKey);
      const own = orgDefaults(orgDocs, args.surface, pageKey, role)[0];
      const target = orgDefaults(orgDocs, args.surface, pageKey, orgRole)[0];
      const personal = findPage(mine, pageKey);
      const resolved = resolveLayout({ personal, org: own, industry, role, surface: args.surface, pageKey, access });
      const builtin = isBuiltinPageKey(pageKey);
      const title = definition?.title ?? personal?.title;
      const used = resolved.source === "member" ? personal : resolved.source === "org" ? own : undefined;
      return {
        ...(pageKey !== undefined ? { pageKey } : {}),
        kind: builtin ? "builtin" : definition ? "org" : "member",
        ...(title !== undefined ? { title } : {}),
        source: resolved.source,
        items: renderableItems(resolved.items, access),
        templateItems: renderableItems(templateItems({ industry, role, surface: args.surface, pageKey }), access),
        ...(target ? { orgItems: renderableItems(target.items, orgAccess), orgUpdatedAt: target.updatedAt } : {}),
        ...(args.role !== undefined
          ? {
              orgTemplateItems: renderableItems(
                templateItems({ industry, role: orgRole, surface: args.surface, pageKey }),
                orgAccess
              ),
            }
          : {}),
        // Cada `updatedAt` é o do documento que a respectiva escrita altera (`expectedUpdatedAt`).
        ...(personal ? { updatedAt: personal.updatedAt } : {}),
        ...(used?.baseTemplate !== undefined ? { baseTemplate: used.baseTemplate } : {}),
      };
    });
    return { ...header, pages };
  },
});

const saveArgs = {
  organizationId: v.id("organizations"),
  surface: surfaceValidator,
  pageKey: v.optional(v.string()),
  items: itemsValidator,
  baseTemplate: v.optional(v.string()),
  /** O `updatedAt` (ou `orgUpdatedAt`) que a tela leu; 0 = não havia documento. */
  expectedUpdatedAt: v.optional(v.number()),
};

/** Layout pessoal. Página própria que não existe (ou é de outra pessoa) é recusada. */
export const saveMine = mutation({
  args: saveArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface);
    if (args.surface === "relatorios") await assertReportsModule(ctx, args.organizationId);
    const pageKey = pageKeyArg(args.surface, args.pageKey);
    const orgDocs = await scopeDocs(ctx, args.organizationId, args.surface, undefined);
    const personal = findPage(await scopeDocs(ctx, args.organizationId, args.surface, actor.member._id), pageKey);
    if (!isBuiltinPageKey(pageKey) && !findPage(orgDocs, pageKey) && !personal) {
      throw new ConvexError("Página não encontrada");
    }
    assertUnchanged(personal, args.expectedUpdatedAt);
    // No primeiro salvar pessoal, o que se preserva vem do padrão da conta do papel da pessoa.
    const source = personal ?? orgDefaults(orgDocs, args.surface, pageKey, actor.role)[0];
    const items = checkedItems(args.items, actor.access, args.surface, source?.items ?? []);
    const { expectedUpdatedAt: _expected, ...values } = args;
    await writeLayout(ctx, actor, { ...values, pageKey, items }, "member", personal, Date.now());
    return null;
  },
});

/** "Usar como padrão da equipe": vale para quem não personalizou. */
export const saveOrgDefault = mutation({
  /** `role` só vale no Painel (ausente = o papel de quem salva); em Relatórios é ignorado. */
  args: { ...saveArgs, role: v.optional(roleValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface, true);
    if (args.surface === "relatorios") await assertReportsModule(ctx, args.organizationId);
    const pageKey = pageKeyArg(args.surface, args.pageKey);
    const role = args.surface === "painel" ? (args.role ?? actor.role) : undefined;
    assertCanChangeOrgDefault(actor, role, pageKey);
    const orgDocs = await scopeDocs(ctx, args.organizationId, args.surface, undefined);
    const orgDoc = orgDefaults(orgDocs, args.surface, pageKey, role ?? actor.role)[0];
    if (!isBuiltinPageKey(pageKey) && !orgDoc) throw new ConvexError("Página não encontrada");
    assertUnchanged(orgDoc, args.expectedUpdatedAt);
    let existing: LayoutItem[] | undefined = orgDoc?.items;
    if (!existing && args.surface === "relatorios" && !actor.access.canSeeTeam) {
      // O padrão de Relatórios vale também para os gestores: o primeiro, salvo por quem não vê a equipe, parte
      // do modelo do gestor, para os cartões de equipe (que a pessoa não recebeu) ficarem onde estavam.
      // Página criada pela conta não passa aqui: sempre tem documento.
      const industry = actor.org.onboardingMeta?.industry;
      existing = templateItems({ industry, role: "gestor", surface: args.surface, pageKey });
    } else if (!existing && (role === undefined || role === actor.role)) {
      // Sem padrão ainda, preserva-se o do layout de quem salva, se for do mesmo papel.
      existing = findPage(await scopeDocs(ctx, args.organizationId, args.surface, actor.member._id), pageKey)?.items;
    }
    const access = accessForRole(actor, args.surface, role ?? actor.role);
    const items = checkedItems(args.items, access, args.surface, existing ?? []);
    const now = Date.now();
    const { expectedUpdatedAt: _expected, role: _role, ...values } = args;
    const layoutId = await writeLayout(ctx, actor, { ...values, role, pageKey, items }, "org", orgDoc, now);
    await audit(
      ctx,
      actor,
      {
        layoutId,
        action: orgDoc ? "update" : "create",
        metadata: { surface: args.surface, pageKey, title: orgDoc?.title, scope: "org", role },
        changes: {
          ...(orgDoc ? { before: { cards: cardCount(orgDoc.items) } } : {}),
          after: { cards: cardCount(items) },
        },
      },
      now
    );
    return null;
  },
});

/** Apaga o padrão da conta: volta a valer o modelo do ramo para quem não personalizou. */
export const resetOrgDefault = mutation({
  args: {
    organizationId: v.id("organizations"),
    surface: surfaceValidator,
    pageKey: v.optional(v.string()),
    role: v.optional(roleValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface, true);
    if (args.surface === "relatorios") await assertReportsModule(ctx, args.organizationId);
    const pageKey = pageKeyArg(args.surface, args.pageKey);
    const role = args.surface === "painel" ? (args.role ?? actor.role) : undefined;
    assertCanChangeOrgDefault(actor, role, pageKey);
    const orgDocs = await scopeDocs(ctx, args.organizationId, args.surface, undefined);
    const docs = orgDefaults(orgDocs, args.surface, pageKey, role ?? actor.role);
    if (docs.some(isPageDefinition)) {
      throw new ConvexError("Esta é uma página criada pela conta: não há modelo para restaurar");
    }
    if (docs.some((doc) => hidesItems(doc.items, actor.access))) {
      throw new ConvexError("Este padrão tem cartões que você não vê. Só quem vê todos eles pode restaurar.");
    }
    for (const doc of docs) await ctx.db.delete(doc._id);
    if (docs.length > 0) {
      await audit(
        ctx,
        actor,
        {
          layoutId: docs[0]._id,
          action: "delete",
          metadata: { surface: args.surface, pageKey, scope: "org", role },
          changes: { before: { cards: cardCount(docs[0].items) } },
        },
        Date.now()
      );
    }
    return null;
  },
});

/** Restaurar: apaga o ajuste pessoal; volta a valer o padrão da conta ou o modelo do ramo. */
export const resetMine = mutation({
  args: { organizationId: v.id("organizations"), surface: surfaceValidator, pageKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface);
    if (args.surface === "relatorios") await assertReportsModule(ctx, args.organizationId);
    const pageKey = pageKeyArg(args.surface, args.pageKey);
    const personal = findPage(await scopeDocs(ctx, args.organizationId, args.surface, actor.member._id), pageKey);
    if (!personal) return null;
    if (isPageDefinition(personal)) throw new ConvexError("Esta página é só sua: não há padrão para restaurar");
    await ctx.db.delete(personal._id);
    return null;
  },
});

export const createPage = mutation({
  args: {
    organizationId: v.id("organizations"),
    title: v.string(),
    /** `org`: "quem pode ver relatórios"; `member`: "só eu". */
    visibility: v.union(v.literal("org"), v.literal("member")),
    /** Cartões de partida (cópia de outra página). Ausente = vazia. */
    items: v.optional(itemsValidator),
  },
  returns: v.object({ pageKey: v.string() }),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, "relatorios", args.visibility === "org");
    await assertReportsModule(ctx, args.organizationId);
    const title = cleanTitle(args.title);
    // Duas cotas: a da conta e a de cada pessoa. Cada uma lê só os documentos do próprio escopo.
    const mine = args.visibility === "member";
    const scoped = await scopeDocs(ctx, args.organizationId, "relatorios", mine ? actor.member._id : undefined);
    if (scoped.filter(isPageDefinition).length >= (mine ? MAX_PERSONAL_PAGES : MAX_PAGES_PER_ORG)) {
      throw new ConvexError(
        mine
          ? `Cada pessoa pode ter até ${MAX_PERSONAL_PAGES} páginas próprias`
          : `Cada conta pode ter até ${MAX_PAGES_PER_ORG} páginas compartilhadas`
      );
    }
    const items = checkedItems(args.items ?? [], actor.access, "relatorios", []);
    const pageKey = `p_${Math.random().toString(36).slice(2, 12)}`;
    const now = Date.now();
    const layoutId = await ctx.db.insert("dashboardLayouts", {
      organizationId: args.organizationId,
      surface: "relatorios",
      scope: args.visibility,
      ...(args.visibility === "member" ? { memberId: actor.member._id } : {}),
      pageKey,
      title,
      schemaVersion: LAYOUT_SCHEMA_VERSION,
      items,
      updatedAt: now,
      updatedBy: actor.member._id,
    });
    await audit(
      ctx,
      actor,
      { layoutId, action: "create", metadata: { surface: "relatorios", pageKey, title, scope: args.visibility } },
      now
    );
    return { pageKey };
  },
});

async function reportDocs(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<Layout[]> {
  return await ctx.db
    .query("dashboardLayouts")
    .withIndex("by_organization_and_surface_and_member", (q) =>
      q.eq("organizationId", organizationId).eq("surface", "relatorios")
    )
    .take(SURFACE_DOCS);
}

/** A página própria que o ator pode alterar: a dele, ou a da conta com `settings:manage`. */
async function loadOwnPage(ctx: MutationCtx, organizationId: Id<"organizations">, pageKey: string) {
  const actor = await loadActor(ctx, organizationId, "relatorios");
  await assertReportsModule(ctx, organizationId);
  const docs = [
    ...(await scopeDocs(ctx, organizationId, "relatorios", undefined)),
    ...(await scopeDocs(ctx, organizationId, "relatorios", actor.member._id)),
  ];
  const page = docs.find((d) => d.pageKey === pageKey && isPageDefinition(d));
  if (!page) throw new ConvexError("Página não encontrada");
  if (page.scope === "org" && !can(actor.member, "settings", "manage")) throw new Error("Permissão insuficiente");
  return { actor, page };
}

export const renamePage = mutation({
  args: { organizationId: v.id("organizations"), pageKey: v.string(), title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const { actor, page } = await loadOwnPage(ctx, args.organizationId, args.pageKey);
    const title = cleanTitle(args.title);
    if (title === page.title) return null;
    const now = Date.now();
    // Sem tocar em `updatedAt`: renomear não é "novo padrão da equipe" nem invalida a aba que edita cartões.
    await ctx.db.patch(page._id, { title, updatedBy: actor.member._id });
    await audit(
      ctx,
      actor,
      {
        layoutId: page._id,
        action: "update",
        metadata: { surface: "relatorios", pageKey: args.pageKey, title, scope: page.scope },
        ...(page.scope === "org" ? { changes: { before: { title: page.title }, after: { title } } } : {}),
      },
      now
    );
    return null;
  },
});

/** Apaga a página e, se for da conta, os ajustes pessoais feitos sobre ela. */
export const deletePage = mutation({
  args: { organizationId: v.id("organizations"), pageKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const { actor, page } = await loadOwnPage(ctx, args.organizationId, args.pageKey);
    const docs =
      page.scope === "org"
        ? (await reportDocs(ctx, args.organizationId)).filter((d) => d.pageKey === args.pageKey)
        : [page];
    for (const doc of docs) await ctx.db.delete(doc._id);
    await audit(
      ctx,
      actor,
      {
        layoutId: page._id,
        action: "delete",
        metadata: { surface: "relatorios", pageKey: args.pageKey, title: page.title, scope: page.scope },
      },
      Date.now()
    );
    return null;
  },
});
