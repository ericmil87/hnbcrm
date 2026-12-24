/**
 * Catálogo — PORTA ÚNICA de "quem vê e quem edita cada item" (modelo: `memberScopeDb.ts`).
 *
 * Toda função que lê ou grava `catalogItems` em nome de alguém carrega o visitante UMA vez e pergunta aqui:
 *  - pessoa no app: `requireAuth` → `loadCatalogViewer(ctx, member)`;
 *  - REST/MCP: `restCatalogViewer(ctx, organizationId, actorMemberId, actorPermissions)` (a chave age como o membro
 *    dela, com permissões chave ∩ membro);
 *  - atendente de IA: `aiCatalogViewer(organizationId)`.
 *
 * Ver exige `catalog: view`; quem tem `none` não vê nada. Além disso, por item:
 *
 * | Visibilidade | Quem vê | A IA usa |
 * |---|---|---|
 * | `team` (ou ausente) | todos da organização | se `visible` |
 * | `admins` | o dono e a gestão (administrador ou gerente, pessoa) | nunca |
 * | `private` (Entrega 2) | só o dono | nunca |
 *
 * Escrita (pessoa; IA nunca):
 *
 * | `catalog` | Editar | Cadastrar |
 * |---|---|---|
 * | `edit_own` + `memberItems.enabled` | só item em que é o dono | só em nome próprio, nos níveis de `allowTeam`/`allowAdmins` |
 * | `edit_all` | todo item que vê | da empresa ou em nome de qualquer pessoa, `team`; `admins`, só a gestão ou em nome próprio; importa e exporta |
 * | `manage` | idem | idem, e configura o módulo |
 *
 * `admins` vale para o item RESULTANTE (cadastrar, mudar dono ou visibilidade): ninguém grava um item que deixaria de ver.
 * Só disponibilidade: quem edita o item e, com `teamUpdatesAvailability`, toda pessoa que o vê NO APP, em item `team`
 * (membro IA e chave de API, não).
 *
 * Planilha: `edit_all` importa tudo; `edit_own` com `memberItems.enabled` importa SÓ os próprios (`importProducts` recusa
 * a linha que casa com item de outra pessoa). A tela nunca refaz estas contas: lê `viewerCapabilities` e `itemAccessFor`.
 *
 * Item invisível: query devolve `null`/lista sem ele; mutation lança o MESMO "não encontrado" de item de outra
 * organização. "Sem permissão" só para quem já vê o item.
 */
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { PaginationOptions, PaginationResult } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { agentActorOf, type ApiKeyActsAs } from "./agentActor";
import { effectiveKeyPermissions } from "./apiKeyModel";
import { assertAssignableMember, isActiveMemberOf, isMembershipRevoked, requireAuth } from "./auth";
import { autoCodeBase, autoCodeWithSuffix, canCorrect, closestWords, isNumberedAutoCode, matchedTerms, rankProducts, searchTokens, type SpellingAlternatives } from "./catalog";
import { catalogSettingsOf, type CatalogSettings } from "./catalogSettings";
import { scopeKeyFor, visibilityOf } from "./catalogScope";
import { WRITABLE_VISIBILITIES, type CatalogAvailability, type CatalogVisibility } from "./catalogTypes";
import { wordReader } from "./catalogWords";
import { searchFormBudget } from "./wordForms";
import { assertModule, modulesOf } from "./orgModules";
import { hasPermission, resolvePermissions, type CatalogLevel, type Permissions, type Role } from "./permissions";

type ReadCtx = { db: QueryCtx["db"] };

export const ITEM_NOT_FOUND = "Produto não encontrado";
export const ITEM_EDIT_DENIED = "Você não tem permissão para alterar este item";
export const ITEM_AVAILABILITY_DENIED = "Você não tem permissão para alterar a disponibilidade deste item";
export const PRIVATE_NOT_AVAILABLE = "Item privado ainda não está disponível";
export const VISIBILITY_DENIED = "Você não pode usar esta visibilidade neste item";
export const ITEM_CREATE_DENIED = "Você não tem permissão para cadastrar este item";
export const ITEM_OWNER_DENIED = "Você não tem permissão para mudar o responsável deste item";
export const CATALOG_WRITE_DENIED = "Você não tem permissão para alterar o catálogo";
export const CATALOG_MANAGE_DENIED = "Você não tem permissão para configurar o catálogo";
export const CATALOG_EXPORT_DENIED = "Você não tem permissão para exportar o catálogo";
export const CATALOG_IMPORT_DENIED = "Você não tem permissão para importar no catálogo";

export type CatalogMemberViewer = {
  kind: "member";
  organizationId: Id<"organizations">;
  member: Doc<"teamMembers">;
  /** Efetivas: as do membro ou, pela API, chave ∩ membro. */
  permissions: Permissions;
  /** Pela REST/MCP. A chave só de leitura não chega até aqui, então o atalho `teamUpdatesAvailability` recusa toda chave. */
  viaApiKey?: true;
  /** Chave de agente (`agentActor.ts`). Não muda o que pode: a pessoa liberou a chave para isso; só assina a auditoria. */
  agentKey?: true;
  /** Administrador ou gerente (pessoa): vê os itens de gestão de todos. Membro IA nunca. */
  seesManagement: boolean;
  settings: CatalogSettings;
};
export type CatalogAiViewer = { kind: "ai"; organizationId: Id<"organizations"> };
export type CatalogViewer = CatalogMemberViewer | CatalogAiViewer;

type AccessItem = Pick<Doc<"catalogItems">, "organizationId" | "ownerMemberId" | "visibility" | "visible">;

// ── Visitante ─────────────────────────────────────────────────────────────

/** Gestão: administrador ou gerente, pessoa. */
const isManagement = (member: Pick<Doc<"teamMembers">, "type" | "role">): boolean =>
  member.type === "human" && (member.role === "admin" || member.role === "manager");

/**
 * Arquivo de exportação de itens já concluído: o que saiu com a visão da gestão só a gestão de HOJE baixa (quem a deixou, não,
 * mesmo tendo pedido). Sem o carimbo (tarefa antiga), conta como da gestão.
 */
export const canReadItemExport = (
  member: Pick<Doc<"teamMembers">, "type" | "role">,
  job: Pick<Doc<"exportJobs">, "status" | "managementView">,
): boolean => isManagement(member) || job.managementView === false || (job.status !== "completed" && job.status !== "expired");

/**
 * `member` já autenticado. `actorPermissions` = permissões da chave de API (cruzadas de novo com as do membro: nunca
 * ampliam). `org` = o documento, quando quem chama já o leu.
 */
export async function loadCatalogViewer(
  ctx: ReadCtx,
  member: Doc<"teamMembers">,
  opts: { actorPermissions?: Permissions; actsAs?: ApiKeyActsAs; org?: Doc<"organizations"> | null } = {},
): Promise<CatalogMemberViewer> {
  const org = opts.org ?? (await ctx.db.get(member.organizationId));
  return {
    kind: "member",
    organizationId: member.organizationId,
    member,
    permissions: opts.actorPermissions
      ? effectiveKeyPermissions(member, opts.actorPermissions)
      : resolvePermissions(member.role as Role, member.permissions as Permissions | undefined),
    ...(opts.actorPermissions ? { viaApiKey: true as const } : {}),
    ...(opts.actorPermissions && agentActorOf(member, opts.actsAs) ? { agentKey: true as const } : {}),
    seesManagement: isManagement(member),
    settings: catalogSettingsOf(org),
  };
}

/** Visitante das `internal*` da REST/MCP. Membro inexistente, de outra organização ou removido: recusa. */
export async function restCatalogViewer(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  actorMemberId: Id<"teamMembers">,
  actorPermissions: Permissions,
  actsAs?: ApiKeyActsAs,
): Promise<CatalogMemberViewer> {
  const member = await ctx.db.get(actorMemberId);
  if (!member || member.organizationId !== organizationId || isMembershipRevoked(member)) {
    throw new Error("Team member not found");
  }
  return await loadCatalogViewer(ctx, member, { actorPermissions, actsAs });
}

export function aiCatalogViewer(organizationId: Id<"organizations">): CatalogAiViewer {
  return { kind: "ai", organizationId };
}

/**
 * Nível efetivo de `catalog`. Todo o resto da porta pergunta aqui. Membro IA para em `view`, mesmo com permissão maior
 * gravada: a IA nunca edita.
 */
function hasLevel(viewer: CatalogViewer, level: Exclude<CatalogLevel, "none">): boolean {
  if (viewer.kind === "ai" || !hasPermission(viewer.permissions, "catalog", level)) return false;
  return level === "view" || viewer.member.type === "human";
}

/** Abertura das queries do app. `null` = módulo desligado ou `catalog: none`: devolva o vazio da função. */
export async function requireCatalogReader(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
): Promise<CatalogMemberViewer | null> {
  const member = await requireAuth(ctx, organizationId);
  const org = await ctx.db.get(organizationId);
  if (!modulesOf(org).catalog) return null;
  const viewer = await loadCatalogViewer(ctx, member, { org });
  return canViewCatalog(viewer) ? viewer : null;
}

/** Abertura das mutations do app. NÃO autoriza nada além de "membro, com o módulo ligado": siga com um `assert*`. */
export async function requireCatalogMember(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
): Promise<CatalogMemberViewer> {
  const member = await requireAuth(ctx, organizationId);
  await assertModule(ctx, organizationId, "catalog");
  return await loadCatalogViewer(ctx, member);
}

/** Organização do item em nome de quem está logado; `null` = o item não existe ou é de organização em que ela não está. */
async function organizationOfItem(ctx: QueryCtx | MutationCtx, itemId: Id<"catalogItems">): Promise<Id<"organizations"> | null> {
  if (!(await getAuthUserId(ctx))) throw new Error("Not authenticated");
  const item = await ctx.db.get(itemId);
  return item && (await isActiveMemberOf(ctx, item.organizationId)) ? item.organizationId : null;
}

/** `requireCatalogReader` de quem recebe só o id do item. NÃO diz que a pessoa vê o item: siga com `getVisibleItem`. */
export async function requireItemReader(
  ctx: QueryCtx | MutationCtx,
  itemId: Id<"catalogItems">,
): Promise<CatalogMemberViewer | null> {
  const organizationId = await organizationOfItem(ctx, itemId);
  return organizationId ? await requireCatalogReader(ctx, organizationId) : null;
}

/** `requireCatalogMember` de quem recebe só o id do item. NÃO autoriza nada: siga com um `assert*` ou `getVisibleItem`. */
export async function requireItemMember(
  ctx: QueryCtx | MutationCtx,
  itemId: Id<"catalogItems">,
): Promise<CatalogMemberViewer> {
  const organizationId = await organizationOfItem(ctx, itemId);
  if (!organizationId) throw new ConvexError(ITEM_NOT_FOUND);
  return await requireCatalogMember(ctx, organizationId);
}

// ── Capacidades da pessoa (sem olhar um item) ─────────────────────────────

export const canViewCatalog = (viewer: CatalogViewer): boolean => viewer.kind === "ai" || hasLevel(viewer, "view");

/** Campos do ramo, modelo, regras da equipe, perfil, combinações. */
export const canManageCatalog = (viewer: CatalogViewer): boolean => hasLevel(viewer, "manage");

/** O arquivo só leva o que o exportador vê. */
export const canExportCatalog = (viewer: CatalogViewer): boolean => hasLevel(viewer, "edit_all");

/** Planilha: quem edita tudo e, com `memberItems`, quem pode cadastrar em nome próprio (só os itens dele, linha a linha). */
export const canImportCatalog = (viewer: CatalogViewer): boolean =>
  hasLevel(viewer, "edit_all") ||
  (viewer.kind === "member" && allowedVisibilitiesFor(viewer, { ownerMemberId: viewer.member._id }).length > 0);

/** `edit_all`: alcança o item de qualquer pessoa. Falso em quem importa só os próprios. */
export const canEditAnyItem = (viewer: CatalogViewer): boolean => hasLevel(viewer, "edit_all");

/** Edita ao menos os próprios itens (fotos soltas, entrada das mutations em lote). Cada item ainda é conferido. */
export function canWriteSomeItem(viewer: CatalogViewer): boolean {
  if (viewer.kind === "ai") return false;
  return hasLevel(viewer, "edit_all") || (hasLevel(viewer, "edit_own") && viewer.settings.memberItems.enabled);
}

export function assertCanManageCatalog(viewer: CatalogViewer): void {
  if (!canManageCatalog(viewer)) throw new ConvexError(CATALOG_MANAGE_DENIED);
}
export function assertCanExportCatalog(viewer: CatalogViewer): void {
  if (!canExportCatalog(viewer)) throw new ConvexError(CATALOG_EXPORT_DENIED);
}
export function assertCanImportCatalog(viewer: CatalogViewer): void {
  if (!canImportCatalog(viewer)) throw new ConvexError(CATALOG_IMPORT_DENIED);
}
export function assertCanWriteSomeItem(viewer: CatalogViewer): void {
  if (!canWriteSomeItem(viewer)) throw new ConvexError(CATALOG_WRITE_DENIED);
}

// ── Leitura ───────────────────────────────────────────────────────────────

const isOwner = (viewer: CatalogMemberViewer, item: { ownerMemberId?: Id<"teamMembers"> }) =>
  item.ownerMemberId !== undefined && item.ownerMemberId === viewer.member._id;

export function canSeeItem(viewer: CatalogViewer, item: AccessItem): boolean {
  if (item.organizationId !== viewer.organizationId) return false;
  const visibility = visibilityOf(item);
  if (viewer.kind === "ai") return visibility === "team" && item.visible;
  if (!hasLevel(viewer, "view")) return false;
  if (visibility === "team") return true;
  if (isOwner(viewer, item)) return true;
  return visibility === "admins" && viewer.seesManagement;
}

/** Abas da lista: tudo o que vê, sem dono, os próprios, os de gestão. */
export type CatalogView = "all" | "company" | "mine" | "management";

/**
 * Uma faixa de índice. Sem `ownerMemberId` → `by_organization_and_scope_and_sort_name`. Com ele →
 * `by_organization_and_owner_and_scope_and_sort_name` (`null` = item sem dono: `q.eq("ownerMemberId", undefined)`).
 * Na busca, os mesmos valores vão nos filtros de `search_catalog`.
 */
export type ScopeRange = { scopeKey: string; ownerMemberId?: Id<"teamMembers"> | null };

/**
 * Faixas que o visitante pode ler, sem sobreposição e cada uma já em ordem de nome (juntar = intercalar). NUNCA ignore
 * o `ownerMemberId` de uma faixa: `admins` sem dono é a lista da gestão inteira. Para a IA some `visible: true`.
 */
export function visibleScopeRanges(viewer: CatalogViewer, view: CatalogView = "all"): ScopeRange[] {
  if (viewer.kind === "ai") return view === "all" ? [{ scopeKey: "team" }] : [];
  if (!hasLevel(viewer, "view")) return [];
  const me = viewer.member._id;
  // Entrega 2: `{ scopeKey: scopeKeyFor({ visibility: "private", ownerMemberId: me }) }` entra em `all` e `mine`.
  switch (view) {
    case "all":
      return [{ scopeKey: "team" }, viewer.seesManagement ? { scopeKey: "admins" } : { scopeKey: "admins", ownerMemberId: me }];
    case "company":
      return [
        { scopeKey: "team", ownerMemberId: null },
        ...(viewer.seesManagement ? [{ scopeKey: "admins", ownerMemberId: null }] : []),
      ];
    case "mine":
      return [
        { scopeKey: "team", ownerMemberId: me },
        { scopeKey: "admins", ownerMemberId: me },
      ];
    case "management":
      return [viewer.seesManagement ? { scopeKey: "admins" } : { scopeKey: "admins", ownerMemberId: me }];
  }
}

/** O item, ou `null` se não existe, é de outra organização ou o visitante não vê. */
export async function getVisibleItem(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  itemId: Id<"catalogItems">,
): Promise<Doc<"catalogItems"> | null> {
  const item = await ctx.db.get(itemId);
  return item && canSeeItem(viewer, item) ? item : null;
}

/** Pelo código exato (único por organização). Código de item invisível = `null`, como se não existisse. */
export async function getVisibleItemByCode(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  code: string,
): Promise<Doc<"catalogItems"> | null> {
  const item = await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_code", (q) => q.eq("organizationId", viewer.organizationId).eq("code", code))
    .first();
  return item && canSeeItem(viewer, item) ? item : null;
}

/** Itens com o mesmo código derivado que um cadastro sem código confere. */
const SAME_AUTO_CODE = 100;

/** O item que o cadastro encontrou, ou o código livre a usar (`item: null`); `refusal` = o texto da recusa. */
export type AutoCodeMatch = { code: string; item: Doc<"catalogItems"> | null; refusal?: undefined } | { refusal: string };

export const AUTO_CODE_AMBIGUOUS = "Há mais de um item com este nome e marca; informe o código";
export const AUTO_CODE_UNKNOWN = "Não encontrei o item deste código automático; confira o código ou informe outro";

const itemByCode = (ctx: ReadCtx, viewer: CatalogViewer, code: string) =>
  ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_code", (q) => q.eq("organizationId", viewer.organizationId).eq("code", code))
    .first();

/** Algum item da organização, visível ou não, usa este código? A resposta não pode chegar à pessoa. */
export async function codeInUse(ctx: ReadCtx, organizationId: Id<"organizations">, code: string): Promise<boolean> {
  const taken = await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_code", (q) => q.eq("organizationId", organizationId).eq("code", code))
    .first();
  return taken !== null;
}

/** `base` com sufixo aleatório que nenhum item da organização usa. */
export async function freeAutoCode(ctx: ReadCtx, organizationId: Id<"organizations">, base: string): Promise<string> {
  for (;;) {
    const code = autoCodeWithSuffix(base);
    if (!(await codeInUse(ctx, organizationId, code))) return code;
  }
}

/**
 * Cadastro SEM código digitado: o item que este visitante já tem com o código derivado `base` (com ou sem sufixo), ou um
 * código livre. Quem VÊ mais de um é recusado (escolher sobrescreveria o item errado); a recusa só depende do que ele vê.
 *
 * O código não pode dizer que existe um item que a pessoa não vê: item de gestão NUNCA ocupa o derivado puro, sempre leva
 * sufixo aleatório (`openItemWrites`, em toda escrita), então um item da equipe não colide com ele. Item de gestão gravado
 * antes desta regra ainda pode ocupar o derivado, e aí o item novo ganha sufixo (o que o denuncia a quem conhece a regra):
 * depois de `opsCatalog.internalRecodeManagementAutoCodes` essa colisão não existe mais.
 */
export async function resolveAutoCode(ctx: ReadCtx, viewer: CatalogViewer, base: string): Promise<AutoCodeMatch> {
  const first = await itemByCode(ctx, viewer, base);
  const suffixed = await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_code", (q) =>
      q.eq("organizationId", viewer.organizationId).gt("code", `${base}~`).lt("code", `${base}~{`),
    )
    .take(SAME_AUTO_CODE);
  const own = [...(first ? [first] : []), ...suffixed.filter((item) => autoCodeBase(item.code) === base)].filter((item) => canSeeItem(viewer, item));
  if (own.length > 1) return { refusal: AUTO_CODE_AMBIGUOUS };
  if (own.length === 1) return { code: own[0].code, item: own[0] };
  return { code: first ? await freeAutoCode(ctx, viewer.organizationId, base) : base, item: null };
}

/**
 * Código `auto:…` DIGITADO (planilha exportada, ou alguém testando nomes). O item visível com o código exato vale; sem
 * ele, a resposta é a mesma com o código livre ou de um item invisível, senão digitar o código derivado de um nome diria
 * se o item existe: sem sufixo, é um cadastro sem código; com sufixo, é item novo, ou recusa se o visitante já vê outro
 * do mesmo nome (atualizar esse seria adivinhar). A gestão vê tudo: para ela, código com sufixo e sem item é código livre.
 * O sufixo numérico (`~2`) é de antes da recodificação: nenhum item novo o recebe, então sem o código exato a linha vale
 * como sem código, para todos.
 */
export async function resolveTypedAutoCode(ctx: ReadCtx, viewer: CatalogViewer, code: string): Promise<AutoCodeMatch> {
  const exact = await itemByCode(ctx, viewer, code);
  if (exact && canSeeItem(viewer, exact)) return { code, item: exact };
  const base = autoCodeBase(code);
  if (isNumberedAutoCode(code)) return await resolveAutoCode(ctx, viewer, base);
  // Sem sufixo, vale também para a gestão: a planilha antiga traz o código que o item tinha antes de virar de gestão.
  if (!exact && code !== base && viewer.kind === "member" && viewer.seesManagement) return { code, item: null };
  const match = await resolveAutoCode(ctx, viewer, base);
  if (code === base || match.refusal !== undefined) return match;
  if (match.item) return { refusal: AUTO_CODE_UNKNOWN };
  return exact ? match : { code, item: null };
}

/** Pelo código no sistema externo (único por organização quando preenchido). */
export async function getVisibleItemByExternalCode(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  externalCode: string,
): Promise<Doc<"catalogItems"> | null> {
  const item = await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_external_code", (q) =>
      q.eq("organizationId", viewer.organizationId).eq("externalCode", externalCode),
    )
    .first();
  return item && canSeeItem(viewer, item) ? item : null;
}

/** Filtros que têm índice dentro do escopo. `category: null` = sem categoria. */
export type ItemNarrow = { category?: string | null; availability?: CatalogAvailability; visible?: boolean };
/** Seleção já validada (`resolveItemFilters`): o que o índice resolve e o que se confere em cada item lido. */
export type ItemSelection = { narrow?: ItemNarrow; accept?: (item: Doc<"catalogItems">) => boolean };

/**
 * `"org"` = o índice da organização inteira, atalho de quem vê `team` + toda a gestão (uma leitura em vez de duas, e em
 * ordem de nome). Entrega 2: com item privado o atalho deixa de valer e sai daqui; até lá, `canSeeItem` no resultado
 * segura um privado que apareça. Com filtro de índice (`narrow`) valem as faixas por escopo.
 */
type Slice = ScopeRange | "org";
function slicesOf(viewer: CatalogViewer, view: CatalogView, narrow: ItemNarrow = {}): Slice[] {
  const whole = view === "all" && viewer.kind === "member" && viewer.seesManagement && canViewCatalog(viewer);
  return whole && Object.keys(narrow).length === 0 ? ["org"] : visibleScopeRanges(viewer, view);
}

/** A IA só usa item visível: vai ao índice, em vez de ler os ocultos e descartar. */
const narrowFor = (viewer: CatalogViewer, narrow: ItemNarrow = {}): ItemNarrow =>
  viewer.kind === "ai" ? { ...narrow, visible: true } : narrow;

const inSlice = (item: Doc<"catalogItems">, slice: Slice) =>
  slice === "org" ||
  (scopeKeyFor(item) === slice.scopeKey &&
    (slice.ownerMemberId === undefined || item.ownerMemberId === (slice.ownerMemberId ?? undefined)));

function matchesSelection(item: Doc<"catalogItems">, { narrow = {}, accept }: ItemSelection): boolean {
  const { category, availability, visible } = narrow;
  return (
    (category === undefined || item.category === (category ?? undefined)) &&
    (availability === undefined || item.availability === availability) &&
    (visible === undefined || item.visible === visible) &&
    (accept === undefined || accept(item))
  );
}

/**
 * Lê UMA faixa. O filtro mais seletivo usa o índice (categoria, ocultos, disponibilidade, visíveis); os outros se
 * conferem depois (`matchesSelection` + `inSlice`). Faixa de um dono fica sempre no índice do dono: ler `admins` inteiro
 * e descartar o dos outros encurtaria a página e denunciaria o que a pessoa não vê. Já "sem dono" (`null`) pode sair do
 * índice do escopo: `team` todos veem, e `admins` sem dono só a gestão pede.
 */
function sliceQuery(ctx: ReadCtx, viewer: CatalogViewer, slice: Slice, narrow: ItemNarrow = {}) {
  const items = ctx.db.query("catalogItems");
  const { organizationId } = viewer;
  if (slice === "org") {
    return items.withIndex("by_organization_and_sort_name", (q) => q.eq("organizationId", organizationId));
  }
  const { scopeKey, ownerMemberId } = slice;
  const { category, availability, visible } = narrow;
  if (!ownerMemberId) {
    if (category !== undefined) {
      return items.withIndex("by_organization_and_scope_and_category_and_sort_name", (q) =>
        q.eq("organizationId", organizationId).eq("scopeKey", scopeKey).eq("category", category ?? undefined),
      );
    }
    if (availability !== undefined && visible !== false) {
      return items.withIndex("by_organization_and_scope_and_availability_and_sort_name", (q) =>
        q.eq("organizationId", organizationId).eq("scopeKey", scopeKey).eq("availability", availability),
      );
    }
    if (visible !== undefined) {
      return items.withIndex("by_organization_and_scope_and_visible_and_sort_name", (q) =>
        q.eq("organizationId", organizationId).eq("scopeKey", scopeKey).eq("visible", visible),
      );
    }
  }
  if (ownerMemberId === undefined) {
    return items.withIndex("by_organization_and_scope_and_sort_name", (q) =>
      q.eq("organizationId", organizationId).eq("scopeKey", scopeKey),
    );
  }
  return items.withIndex("by_organization_and_owner_and_scope_and_sort_name", (q) =>
    q.eq("organizationId", organizationId).eq("ownerMemberId", ownerMemberId ?? undefined).eq("scopeKey", scopeKey),
  );
}

/** Cursor da faixa N > 0: `faixa:N:<cursor>`; o começo dela é `faixa:N:inicio:<fim da anterior>`. A faixa 0 usa o cursor puro. */
const SLICE_CURSOR = /^faixa:(\d+):(inicio:)?([\s\S]*)$/;
function readCursor(cursor: string | null): { index: number; start: boolean; native: string | null } {
  const m = cursor === null ? null : SLICE_CURSOR.exec(cursor);
  return m ? { index: Number(m[1]), start: m[2] !== undefined, native: m[3] } : { index: 0, start: false, native: cursor };
}

/**
 * Lista paginada do que o visitante vê. O Convex aceita um `paginate` por função, então as faixas vêm uma DEPOIS da
 * outra (membro comum: os da equipe por nome e, no fim, os de gestão dele), nunca intercaladas. Uma página pode vir
 * vazia com `isDone: false` (equipe vazia, gestão a seguir): siga o cursor. Página, `isDone` e contagem não denunciam
 * item invisível: ele não é lido.
 *
 * `select`: um filtro com índice lê só o que casa; os demais recusam itens da página já lida, que então vem curta (ou
 * vazia) com `isDone: false`. Uma chamada nunca lê mais que uma página. O cursor só vale para a mesma visão e os mesmos filtros.
 */
export async function listVisibleItems(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  args: { view?: CatalogView; select?: ItemSelection; paginationOpts: PaginationOptions },
): Promise<PaginationResult<Doc<"catalogItems">>> {
  const narrow = narrowFor(viewer, args.select?.narrow);
  const slices = slicesOf(viewer, args.view ?? "all", narrow);
  const at = readCursor(args.paginationOpts.cursor);
  const slice = slices[at.index];
  if (!slice) return { page: [], isDone: true, continueCursor: "" };
  const wrap = (cursor: string) => (at.index === 0 ? cursor : `faixa:${at.index}:${cursor}`);
  // Fim pedido (o navegador dividindo uma página): na mesma faixa, ou o começo da seguinte (= o fim desta).
  const { endCursor, ...opts } = args.paginationOpts as PaginationOptions & { endCursor?: string | null };
  const result = await sliceQuery(ctx, viewer, slice, narrow).paginate({
    ...opts,
    cursor: at.start ? null : at.native,
    ...(endCursor ? { endCursor: readCursor(endCursor).native } : {}),
  });
  const page = result.page.filter(
    (item) => canSeeItem(viewer, item) && inSlice(item, slice) && matchesSelection(item, { ...args.select, narrow }),
  );
  if (result.isDone) {
    for (let next = at.index + 1; next < slices.length; next++) {
      if (!(await sliceQuery(ctx, viewer, slices[next], narrow).first())) continue;
      return { ...result, page, isDone: false, continueCursor: `faixa:${next}:inicio:${result.continueCursor}` };
    }
  }
  return {
    ...result,
    page,
    continueCursor: wrap(result.continueCursor),
    ...(result.splitCursor ? { splitCursor: wrap(result.splitCursor) } : {}),
  };
}

/** Os primeiros `limit` por nome, com as faixas intercaladas. Para varreduras com teto; lista de tela usa a paginada. */
export async function takeVisibleItems(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  args: { limit: number; view?: CatalogView },
): Promise<Doc<"catalogItems">[]> {
  const narrow = narrowFor(viewer);
  const slices = slicesOf(viewer, args.view ?? "all", narrow);
  const parts = await Promise.all(slices.map((slice) => sliceQuery(ctx, viewer, slice, narrow).take(args.limit)));
  const items = parts.flat().filter((item) => canSeeItem(viewer, item));
  if (slices.length < 2) return items;
  const order = (a: Doc<"catalogItems">, b: Doc<"catalogItems">) =>
    a.sortName < b.sortName ? -1 : a.sortName > b.sortName ? 1 : a._creationTime - b._creationTime;
  return items.sort(order).slice(0, args.limit);
}

/** Itens lidos numa categoria cujo primeiro está oculto, antes de desistir dela. */
const HIDDEN_PER_CATEGORY = 10;

/**
 * Categorias dos itens que a IA vê, em ordem, até `limit`. Pula de uma categoria para a próxima pelo índice: lê cerca de um item
 * por categoria, não o catálogo.
 */
export async function visibleCategories(ctx: ReadCtx, viewer: CatalogAiViewer, limit: number): Promise<{ values: string[]; partial: boolean }> {
  const found = new Set<string>();
  let partial = false;
  for (const slice of slicesOf(viewer, "all")) {
    if (slice === "org") continue;
    let last = "";
    for (let step = 0; ; step++) {
      const after = ctx.db
        .query("catalogItems")
        .withIndex("by_organization_and_scope_and_category_and_sort_name", (q) =>
          q.eq("organizationId", viewer.organizationId).eq("scopeKey", slice.scopeKey).gt("category", last),
        );
      const next = await after.first();
      if (!next?.category) break;
      // Também conta a categoria que só tem oculto: o teto é de leitura, e não diz nada dela.
      if (step >= limit) {
        partial = true;
        break;
      }
      const category = (last = next.category);
      const seen = canSeeItem(viewer, next)
        ? next
        : (await sliceQuery(ctx, viewer, slice, { category }).take(HIDDEN_PER_CATEGORY)).find((item) => canSeeItem(viewer, item));
      if (seen) found.add(category);
    }
  }
  return { values: [...found], partial };
}

/** Um termo no índice de busca, só nas faixas do visitante. `limit` vale POR faixa; a ordem final é de quem chama. */
export async function searchVisibleTerm(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  args: { term: string; view?: CatalogView; includeHidden?: boolean; limit: number },
): Promise<Doc<"catalogItems">[]> {
  const onlyVisible = viewer.kind === "ai" || args.includeHidden !== true;
  const parts = await Promise.all(
    slicesOf(viewer, args.view ?? "all").map((slice) =>
      ctx.db
        .query("catalogItems")
        .withSearchIndex("search_catalog", (q) => {
          let filter = q.search("searchText", args.term).eq("organizationId", viewer.organizationId);
          if (onlyVisible) filter = filter.eq("visible", true);
          if (slice === "org") return filter;
          filter = filter.eq("scopeKey", slice.scopeKey);
          return slice.ownerMemberId === undefined ? filter : filter.eq("ownerMemberId", slice.ownerMemberId ?? undefined);
        })
        .take(args.limit),
    ),
  );
  return parts.flat().filter((item) => canSeeItem(viewer, item));
}

/** Itens com este nome exato (já normalizado por `foldForSearch`), só nas faixas do visitante. */
export async function visibleItemsBySortName(
  ctx: ReadCtx,
  viewer: CatalogAiViewer,
  sortName: string,
  limit: number,
): Promise<Doc<"catalogItems">[]> {
  const items = await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_scope_and_sort_name", (q) =>
      q.eq("organizationId", viewer.organizationId).eq("scopeKey", "team").eq("sortName", sortName),
    )
    .take(limit);
  return items.filter((item) => canSeeItem(viewer, item));
}

/** Pontuação de `rankProducts` para o código exato; o código externo exato vale o mesmo. */
const EXACT_CODE_SCORE = 1000;

/** Candidatos por busca (divididos entre os termos, por faixa) e o teto de resultados pedidos. */
const SEARCH_CANDIDATES = 200;
export const MAX_SEARCH_RESULTS = 1000;
const MAX_SEARCH_TEXT = 800;

/**
 * Busca determinística, só nas faixas do visitante: candidatos pelo índice (um termo por vez, para uma palavra a mais
 * na pergunta não esconder o produto; o singular e o plural de cada um também) e ordem por `rankProducts`. Termo que não acha nada é comparado com o vocabulário
 * (`lib/catalogWords.ts`, só palavras de item da equipe) e a palavra mais próxima entra na busca; organização sem
 * vocabulário gravado fica só sem a correção.
 *
 * `externalCode: true` acha também o item com esse código externo EXATO (só a busca da tela: o atendente não casa número
 * de ERP com a pergunta do cliente), dentro da mesma visão, dos ocultos e do `select`.
 *
 * Já ordenado por relevância, no máximo `limit` no total. `matched` = quantos termos o item atende. `select` recusa
 * candidatos ANTES do corte, mas depois do índice: com termo muito comum, um item que passaria pode ficar fora dos
 * candidatos (a lista completa é `listVisibleItems`).
 */
export async function searchVisibleItems(
  ctx: ReadCtx,
  viewer: CatalogViewer,
  args: { query: string; view?: CatalogView; includeHidden?: boolean; limit: number; select?: ItemSelection; externalCode?: boolean },
): Promise<{ item: Doc<"catalogItems">; score: number; matched: number }[]> {
  const { includeHidden, view = "all", select = {} } = args;
  const query = args.query.slice(0, MAX_SEARCH_TEXT);
  const limit = Number.isFinite(args.limit) ? Math.min(Math.max(Math.floor(args.limit), 1), MAX_SEARCH_RESULTS) : 1;
  const found = new Map<Id<"catalogItems">, Doc<"catalogItems">>();
  const exact = await getVisibleItemByCode(ctx, viewer, query.trim());
  if (exact && slicesOf(viewer, view).some((slice) => inSlice(exact, slice))) found.set(exact._id, exact);

  const tokens = searchTokens(query);
  const perToken = Math.max(20, Math.floor(SEARCH_CANDIDATES / Math.max(1, tokens.length)));
  const collect = async (term: string, limit = perToken) => {
    const rows = await searchVisibleTerm(ctx, viewer, { term, view, includeHidden, limit });
    for (const row of rows) found.set(row._id, row);
    return rows;
  };
  const missed: string[] = [];
  for (const token of tokens) {
    const [typed, ...forms] = searchFormBudget(token, perToken);
    let hit = (await collect(typed.term, typed.limit)).length > 0;
    // Singular ou plural do termo, dentro da mesma cota. O índice busca por prefixo: só conta como achado a palavra inteira.
    for (const form of forms) {
      const rows = await collect(form.term, form.limit);
      hit ||= rows.some((row) => row.searchText.split(/[^a-z0-9]+/).includes(form.term));
    }
    if (!hit && canCorrect(token)) missed.push(token);
  }
  const alternatives: SpellingAlternatives = new Map();
  const onlyVisible = viewer.kind === "ai" || includeHidden !== true;
  if (missed.length > 0 && canViewCatalog(viewer)) {
    const wordsNear = wordReader(ctx, viewer.organizationId, onlyVisible ? ["visible"] : ["visible", "hidden"]);
    for (const token of missed) {
      const words = closestWords(token, await wordsNear(token));
      if (words.length === 0) continue;
      alternatives.set(token, words);
      for (const word of words) await collect(word);
    }
  }
  const candidates = [...found.values()].filter((item) => (!onlyVisible || item.visible) && matchesSelection(item, select));
  const ranked = rankProducts(candidates, query, alternatives).map(({ product, score }) => ({
    item: product,
    score,
    matched: matchedTerms(product, query, alternatives),
  }));
  const external = args.externalCode && query.trim() ? await getVisibleItemByExternalCode(ctx, viewer, query.trim()) : null;
  if (
    external &&
    (!onlyVisible || external.visible) &&
    matchesSelection(external, select) &&
    slicesOf(viewer, view).some((slice) => inSlice(external, slice))
  ) {
    const others = ranked.filter((r) => r.item._id !== external._id);
    // Depois de quem casou pelo código do próprio catálogo, na frente do resto.
    const at = others.filter((r) => r.score >= EXACT_CODE_SCORE).length;
    others.splice(at, 0, { item: external, score: EXACT_CODE_SCORE, matched: Math.max(1, tokens.length) });
    return others.slice(0, limit);
  }
  return ranked.slice(0, limit);
}

// ── Escrita ───────────────────────────────────────────────────────────────

/** Cadastro inteiro: nome, preço, campos, fotos, excluir. A IA nunca edita. */
export function canEditItem(viewer: CatalogViewer, item: AccessItem): boolean {
  if (viewer.kind === "ai" || !canSeeItem(viewer, item)) return false;
  if (hasLevel(viewer, "edit_all")) return true;
  return hasLevel(viewer, "edit_own") && viewer.settings.memberItems.enabled && isOwner(viewer, item);
}

/**
 * Só disponibilidade, quantidade e nota: quem edita e, com `teamUpdatesAvailability`, a pessoa que vê um item da equipe
 * pelo app. O nível exigido de uma chave para esse atalho é da Etapa 3; até lá, por chave só muda quem edita o item.
 */
export function canSetAvailability(viewer: CatalogViewer, item: AccessItem): boolean {
  if (viewer.kind === "ai") return false;
  if (canEditItem(viewer, item)) return true;
  if (viewer.member.type !== "human" || viewer.viaApiKey) return false;
  return viewer.settings.memberItems.teamUpdatesAvailability && visibilityOf(item) === "team" && canSeeItem(viewer, item);
}

/** O que a tela mostra ou desabilita NESTE item (a mutation confere de novo). */
export const itemAccessFor = (viewer: CatalogViewer, item: AccessItem) => ({
  canEdit: canEditItem(viewer, item),
  canSetAvailability: canSetAvailability(viewer, item),
});

/** Lança `ITEM_NOT_FOUND` (não existe, outra organização ou invisível) ou `ITEM_EDIT_DENIED` (vê, mas não edita). */
export function assertCanEditItem<T extends AccessItem>(viewer: CatalogViewer, item: T | null): asserts item is T {
  if (!item || !canSeeItem(viewer, item)) throw new ConvexError(ITEM_NOT_FOUND);
  if (!canEditItem(viewer, item)) throw new ConvexError(ITEM_EDIT_DENIED);
}

export function assertCanSetAvailability<T extends AccessItem>(viewer: CatalogViewer, item: T | null): asserts item is T {
  if (!item || !canSeeItem(viewer, item)) throw new ConvexError(ITEM_NOT_FOUND);
  if (!canSetAvailability(viewer, item)) throw new ConvexError(ITEM_AVAILABILITY_DENIED);
}

/**
 * Níveis que o visitante pode gravar num item com este dono (ausente = da empresa). Lista vazia = não pode criar nem
 * mover item para lá, então serve também de "pode cadastrar?".
 */
export function allowedVisibilitiesFor(
  viewer: CatalogViewer,
  target: { ownerMemberId?: Id<"teamMembers"> },
): CatalogVisibility[] {
  if (viewer.kind === "ai") return [];
  const mine = isOwner(viewer, target);
  if (hasLevel(viewer, "edit_all")) return WRITABLE_VISIBILITIES.filter((level) => level === "team" || viewer.seesManagement || mine);
  if (!hasLevel(viewer, "edit_own") || !mine) return [];
  const { enabled, allowTeam, allowAdmins } = viewer.settings.memberItems;
  return WRITABLE_VISIBILITIES.filter((level) => enabled && (level === "team" ? allowTeam : allowAdmins));
}

/** O que a pessoa pode fazer no catálogo, sem olhar um item. É o que as telas leem no lugar de refazer a regra. */
export function viewerCapabilities(viewer: CatalogMemberViewer) {
  return {
    canWrite: canWriteSomeItem(viewer),
    canEditAll: canEditAnyItem(viewer),
    canManage: canManageCatalog(viewer),
    canImport: canImportCatalog(viewer),
    canExport: canExportCatalog(viewer),
    seesManagement: viewer.seesManagement,
    /** Níveis de um item novo em nome próprio e da empresa; lista vazia = não cadastra assim. */
    allowedNewItem: {
      own: allowedVisibilitiesFor(viewer, { ownerMemberId: viewer.member._id }),
      company: allowedVisibilitiesFor(viewer, {}),
    },
  };
}

/** Toda mutation que cria item ou muda dono/visibilidade chama isto. `private` é recusado para todos na Entrega 1. */
export function assertVisibilityAllowed(
  viewer: CatalogViewer,
  target: { visibility: CatalogVisibility; ownerMemberId?: Id<"teamMembers"> },
): void {
  if (!WRITABLE_VISIBILITIES.includes(target.visibility)) throw new ConvexError(PRIVATE_NOT_AVAILABLE);
  if (!allowedVisibilitiesFor(viewer, target).includes(target.visibility)) throw new ConvexError(VISIBILITY_DENIED);
}

/** Dono de item: pessoa ativa da mesma organização (nunca agente de IA, que não vê item de gestão). */
export async function assertOwnerAssignable(
  ctx: QueryCtx | MutationCtx,
  viewer: CatalogViewer,
  ownerMemberId: Id<"teamMembers">,
): Promise<void> {
  const owner = await assertAssignableMember(ctx, viewer.organizationId, ownerMemberId);
  if (owner.type !== "human") throw new ConvexError("O responsável pelo item precisa ser uma pessoa da equipe");
}

/** Pedido de dono e visibilidade: ausente = padrão (item novo) ou como está (item existente); dono `null` = da empresa. */
export type ItemScopeArgs = { ownerMemberId?: Id<"teamMembers"> | null; visibility?: CatalogVisibility };
export type ItemScope = { ownerMemberId?: Id<"teamMembers">; visibility: CatalogVisibility };

/**
 * Dono e visibilidade de um item NOVO, já autorizados. Padrão: da empresa e `team` para `edit_all`+; para `edit_own`,
 * em nome próprio e no nível padrão da organização (ou no único permitido).
 */
export async function resolveNewItemScope(
  ctx: QueryCtx | MutationCtx,
  viewer: CatalogMemberViewer,
  args: ItemScopeArgs = {},
): Promise<ItemScope> {
  if (args.visibility && !WRITABLE_VISIBILITIES.includes(args.visibility)) throw new ConvexError(PRIVATE_NOT_AVAILABLE);
  const writesAll = hasLevel(viewer, "edit_all");
  const ownerMemberId =
    args.ownerMemberId === undefined ? (writesAll ? undefined : viewer.member._id) : (args.ownerMemberId ?? undefined);
  const allowed = allowedVisibilitiesFor(viewer, { ownerMemberId });
  if (allowed.length === 0) throw new ConvexError(ITEM_CREATE_DENIED);
  const standard = writesAll ? "team" : viewer.settings.memberItems.defaultVisibility;
  const visibility = args.visibility ?? (allowed.includes(standard) ? standard : allowed[0]);
  assertVisibilityAllowed(viewer, { visibility, ownerMemberId });
  if (ownerMemberId && ownerMemberId !== viewer.member._id) await assertOwnerAssignable(ctx, viewer, ownerMemberId);
  return { ...(ownerMemberId ? { ownerMemberId } : {}), visibility };
}

/** Mudança de dono ou visibilidade de um item existente, já autorizada; `null` = nada muda. */
export async function resolveItemScopeChange(
  ctx: QueryCtx | MutationCtx,
  viewer: CatalogMemberViewer,
  item: Doc<"catalogItems">,
  args: ItemScopeArgs,
): Promise<ItemScope | null> {
  assertCanEditItem(viewer, item);
  if (args.visibility && !WRITABLE_VISIBILITIES.includes(args.visibility)) throw new ConvexError(PRIVATE_NOT_AVAILABLE);
  const ownerMemberId = args.ownerMemberId === undefined ? item.ownerMemberId : (args.ownerMemberId ?? undefined);
  const visibility = args.visibility ?? visibilityOf(item);
  const ownerChanged = ownerMemberId !== item.ownerMemberId;
  if (!ownerChanged && visibility === visibilityOf(item)) return null;
  if (ownerChanged && allowedVisibilitiesFor(viewer, { ownerMemberId }).length === 0) throw new ConvexError(ITEM_OWNER_DENIED);
  assertVisibilityAllowed(viewer, { visibility, ownerMemberId });
  if (ownerChanged && ownerMemberId) await assertOwnerAssignable(ctx, viewer, ownerMemberId);
  return { ...(ownerMemberId ? { ownerMemberId } : {}), visibility };
}
