/**
 * Layouts do Painel e de Relatórios e as páginas próprias. A regra (resolução, o que pode ser salvo, o que
 * é preservado) mora em `lib/dashboardLayout.ts`; aqui ficam acesso, leitura, escrita e auditoria.
 * Toda função recusa, antes de ler, quando `REPORTS_V2` está desligado para a conta.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { buildAuditDescription } from "./lib/auditDescription";
import { isMembershipRevoked, requireAuth, requirePermission } from "./lib/auth";
import {
  LAYOUT_SCHEMA_VERSION,
  MAX_BASE_TEMPLATE,
  MAX_PAGE_TITLE,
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
/** Documentos de Relatórios da conta inteira (conta + pessoas), para contar e apagar páginas. */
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

const pageValidator = v.object({
  pageKey: v.optional(v.string()),
  kind: v.union(v.literal("builtin"), v.literal("org"), v.literal("member")),
  title: v.optional(v.string()),
  source: v.union(v.literal("member"), v.literal("org"), v.literal("template")),
  items: itemsValidator,
  templateItems: itemsValidator,
  orgItems: v.optional(itemsValidator),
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

const findPage = (docs: Layout[], pageKey: string | undefined) => docs.find((d) => d.pageKey === pageKey);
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
  actor: Actor,
  surface: DashboardSurface,
  existingItems: LayoutItem[]
): LayoutItem[] {
  const result = validateLayoutItems(items, { ...actor.access, surface, existingItems });
  if (!result.ok) throw new ConvexError(result.error);
  return result.items;
}

/** Grava o layout de uma página num escopo (cria ou atualiza o documento). */
async function writeLayout(
  ctx: MutationCtx,
  actor: Actor,
  args: { surface: DashboardSurface; pageKey?: string; items: LayoutItem[]; baseTemplate?: string },
  scope: "org" | "member",
  doc: Layout | undefined,
  now: number
): Promise<Id<"dashboardLayouts">> {
  const baseTemplate = args.baseTemplate?.slice(0, MAX_BASE_TEMPLATE);
  const values = {
    items: args.items,
    schemaVersion: LAYOUT_SCHEMA_VERSION,
    updatedAt: now,
    updatedBy: actor.member._id,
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
    metadata: { surface: DashboardSurface; pageKey?: string; title?: string; scope: "org" | "member" };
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

/**
 * Layouts da pessoa e da conta numa superfície, já resolvidos e filtrados pelo que ela pode ver. Feita para
 * ser assinada: lê só os documentos de layout, a conta e o membro.
 */
export const get = query({
  args: { organizationId: v.id("organizations"), surface: surfaceValidator },
  returns: v.object({
    surface: surfaceValidator,
    canSeeTeam: v.boolean(),
    canSaveOrgDefault: v.boolean(),
    reportsModuleOn: v.boolean(),
    template: v.object({
      segment: v.union(...TEMPLATE_SEGMENTS.map((s) => v.literal(s))),
      role: v.union(v.literal("gestor"), v.literal("atendente")),
    }),
    pages: v.array(pageValidator),
  }),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface);
    const { access, role, member, org } = actor;
    const industry = org.onboardingMeta?.industry;
    const header = {
      surface: args.surface,
      canSeeTeam: access.canSeeTeam,
      canSaveOrgDefault: can(member, "settings", "manage"),
      reportsModuleOn: access.reportsModuleOn,
      template: { segment: templateSegmentFor(industry), role },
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
      const orgDoc = findPage(orgDocs, pageKey);
      const personal = findPage(mine, pageKey);
      const resolved = resolveLayout({ personal, org: orgDoc, industry, role, surface: args.surface, pageKey });
      const builtin = isBuiltinPageKey(pageKey);
      const title = orgDoc?.title ?? personal?.title;
      const used = personal ?? orgDoc;
      return {
        ...(pageKey !== undefined ? { pageKey } : {}),
        kind: builtin ? "builtin" : orgDoc ? "org" : "member",
        ...(title !== undefined ? { title } : {}),
        source: resolved.source,
        items: renderableItems(resolved.items, access),
        templateItems: renderableItems(templateItems({ industry, role, surface: args.surface, pageKey }), access),
        ...(orgDoc ? { orgItems: renderableItems(orgDoc.items, access), orgUpdatedAt: orgDoc.updatedAt } : {}),
        ...(used ? { updatedAt: used.updatedAt } : {}),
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
    const orgDoc = findPage(await scopeDocs(ctx, args.organizationId, args.surface, undefined), pageKey);
    const personal = findPage(await scopeDocs(ctx, args.organizationId, args.surface, actor.member._id), pageKey);
    if (!isBuiltinPageKey(pageKey) && !orgDoc && !personal) throw new ConvexError("Página não encontrada");
    // No primeiro salvar pessoal, o que se preserva vem do padrão da conta que a pessoa estava vendo.
    const items = checkedItems(args.items, actor, args.surface, (personal ?? orgDoc)?.items ?? []);
    await writeLayout(ctx, actor, { ...args, pageKey, items }, "member", personal, Date.now());
    return null;
  },
});

/** "Usar como padrão da equipe": vale para quem não personalizou. */
export const saveOrgDefault = mutation({
  args: saveArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    assertEnabled(args.organizationId);
    const actor = await loadActor(ctx, args.organizationId, args.surface, true);
    if (args.surface === "relatorios") await assertReportsModule(ctx, args.organizationId);
    const pageKey = pageKeyArg(args.surface, args.pageKey);
    const orgDoc = findPage(await scopeDocs(ctx, args.organizationId, args.surface, undefined), pageKey);
    if (!isBuiltinPageKey(pageKey) && !orgDoc) throw new ConvexError("Página não encontrada");
    const source =
      orgDoc ?? findPage(await scopeDocs(ctx, args.organizationId, args.surface, actor.member._id), pageKey);
    const items = checkedItems(args.items, actor, args.surface, source?.items ?? []);
    const now = Date.now();
    const layoutId = await writeLayout(ctx, actor, { ...args, pageKey, items }, "org", orgDoc, now);
    await audit(
      ctx,
      actor,
      {
        layoutId,
        action: orgDoc ? "update" : "create",
        metadata: { surface: args.surface, pageKey, title: orgDoc?.title, scope: "org" },
        changes: {
          ...(orgDoc ? { before: { cards: orgDoc.items.map((i) => i.widgetId) } } : {}),
          after: { cards: items.map((i) => i.widgetId) },
        },
      },
      now
    );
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

async function reportDocs(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<Layout[]> {
  return await ctx.db
    .query("dashboardLayouts")
    .withIndex("by_organization_and_surface_and_member", (q) =>
      q.eq("organizationId", organizationId).eq("surface", "relatorios")
    )
    .take(SURFACE_DOCS);
}

/** Páginas próprias que contam para o teto: as da conta e as pessoais de quem ainda está na equipe. */
async function countPages(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<number> {
  let count = 0;
  for (const doc of (await reportDocs(ctx, organizationId)).filter(isPageDefinition)) {
    if (doc.memberId) {
      const owner = await ctx.db.get(doc.memberId);
      if (!owner || isMembershipRevoked(owner)) continue;
    }
    count++;
  }
  return count;
}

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
    if ((await countPages(ctx, args.organizationId)) >= MAX_PAGES_PER_ORG) {
      throw new ConvexError(`Cada conta pode ter até ${MAX_PAGES_PER_ORG} páginas próprias`);
    }
    const items = checkedItems(args.items ?? [], actor, "relatorios", []);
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
    await ctx.db.patch(page._id, { title, updatedAt: now, updatedBy: actor.member._id });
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
