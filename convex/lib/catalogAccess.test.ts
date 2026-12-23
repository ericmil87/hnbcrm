import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import {
  aiCatalogViewer,
  allowedVisibilitiesFor,
  assertCanEditItem,
  assertCanSetAvailability,
  assertVisibilityAllowed,
  canEditItem,
  canSeeItem,
  canSetAvailability,
  canExportCatalog,
  canImportCatalog,
  canManageCatalog,
  canViewCatalog,
  canWriteSomeItem,
  ITEM_AVAILABILITY_DENIED,
  ITEM_EDIT_DENIED,
  ITEM_NOT_FOUND,
  loadCatalogViewer,
  PRIVATE_NOT_AVAILABLE,
  visibleScopeRanges,
  VISIBILITY_DENIED,
  type CatalogView,
  type CatalogViewer,
} from "./catalogAccess";
import { scopeKeyFor } from "./catalogScope";
import type { CatalogVisibility } from "./catalogTypes";
import type { CatalogSettings } from "./catalogSettings";
import { DEFAULT_PERMISSIONS, type Permissions, type Role } from "./permissions";

const ORG = "org1" as Id<"organizations">;
const ANA = "ana" as Id<"teamMembers">;
const BIA = "bia" as Id<"teamMembers">;

type Item = { organizationId: Id<"organizations">; ownerMemberId?: Id<"teamMembers">; visibility?: CatalogVisibility; visible: boolean };
const item = (over: Partial<Item> = {}): Item => ({ organizationId: ORG, visible: true, ...over });

const noDb = { db: null as never };
type Over = {
  id?: Id<"teamMembers">;
  rules?: Partial<CatalogSettings["memberItems"]>;
  /** Chave de API com as permissões deste papel. */
  actor?: Role;
  /** Permissões gravadas no membro, por cima do padrão do papel. */
  permissions?: Partial<Permissions>;
};
const viewerOf = (role: Role, over: Over = {}) =>
  loadCatalogViewer(
    noDb,
    {
      _id: over.id ?? ANA, organizationId: ORG, role, type: role === "ai" ? "ai" : "human",
      ...(over.permissions ? { permissions: { ...DEFAULT_PERMISSIONS[role], ...over.permissions } } : {}),
    } as Doc<"teamMembers">,
    {
      org: { settings: { catalog: { memberItems: over.rules } } } as Doc<"organizations">,
      ...(over.actor ? { actorPermissions: DEFAULT_PERMISSIONS[over.actor] } : {}),
    },
  );
const ALL_RULES = { enabled: true, allowTeam: true, allowAdmins: true };

describe("quem edita e quem cadastra", () => {
  test("padrão de cada papel, com as regras da equipe desligadas: só administrador e gerente escrevem", async () => {
    for (const role of ["admin", "manager", "agent", "ai"] as Role[]) {
      const viewer = await viewerOf(role);
      const writes = role === "admin" || role === "manager";
      expect(canSeeItem(viewer, item({ visible: false })), role).toBe(true);
      expect(canEditItem(viewer, item()), role).toBe(writes);
      expect(canEditItem(viewer, item({ ownerMemberId: ANA })), role).toBe(writes);
      expect(canSetAvailability(viewer, item()), role).toBe(writes);
      expect(allowedVisibilitiesFor(viewer, {}), role).toEqual(writes ? ["team", "admins"] : []);
      expect(allowedVisibilitiesFor(viewer, { ownerMemberId: ANA }), role).toEqual(writes ? ["team", "admins"] : []);
      expect([canViewCatalog(viewer), canWriteSomeItem(viewer), canImportCatalog(viewer), canExportCatalog(viewer), canManageCatalog(viewer)], role).toEqual(
        [true, writes, writes, writes, role === "admin"],
      );
    }
  });

  test("a IA nunca edita, nem com permissão gravada, e só vê item visível da equipe", async () => {
    const ai = aiCatalogViewer(ORG);
    expect(canSeeItem(ai, item())).toBe(true);
    for (const hidden of [item({ visible: false }), item({ visibility: "admins" }), item({ visibility: "private" })]) expect(canSeeItem(ai, hidden)).toBe(false);
    const aiMember = await viewerOf("ai", { permissions: { catalog: "manage" }, rules: ALL_RULES });
    for (const viewer of [ai, aiMember]) {
      expect(canEditItem(viewer, item({ ownerMemberId: ANA }))).toBe(false);
      expect(allowedVisibilitiesFor(viewer, { ownerMemberId: ANA })).toEqual([]);
      expect([canWriteSomeItem(viewer), canImportCatalog(viewer), canExportCatalog(viewer), canManageCatalog(viewer)]).toEqual([false, false, false, false]);
    }
    expect(canSetAvailability(ai, item())).toBe(false);
  });

  test("edit_own: só o próprio, só com memberItems ligado, só nos níveis da organização", async () => {
    const own = item({ ownerMemberId: ANA });
    const levels = async (rules: Over["rules"]) => allowedVisibilitiesFor(await viewerOf("agent", { rules }), { ownerMemberId: ANA });
    expect(await levels(ALL_RULES)).toEqual(["team", "admins"]);
    expect(await levels({ enabled: true, allowAdmins: true })).toEqual(["admins"]);
    expect(await levels({ enabled: true, allowTeam: true })).toEqual(["team"]);
    expect(await levels({ enabled: true })).toEqual([]);
    expect(await levels({ allowTeam: true, allowAdmins: true })).toEqual([]);

    const agent = await viewerOf("agent", { rules: ALL_RULES });
    expect(canEditItem(agent, own)).toBe(true);
    expect(canEditItem(agent, item({ ownerMemberId: ANA, visibility: "admins" }))).toBe(true);
    for (const other of [item(), item({ ownerMemberId: BIA }), item({ ownerMemberId: BIA, visibility: "admins" })]) expect(canEditItem(agent, other)).toBe(false);
    expect(allowedVisibilitiesFor(agent, {})).toEqual([]);
    expect(allowedVisibilitiesFor(agent, { ownerMemberId: BIA })).toEqual([]);
    expect(canEditItem(await viewerOf("agent"), own)).toBe(false);
  });

  test("edit_all edita o que vê: quem não é da gestão não alcança o item de gestão de outro", async () => {
    const seller = await viewerOf("agent", { permissions: { catalog: "edit_all" } });
    expect(canEditItem(seller, item({ ownerMemberId: BIA }))).toBe(true);
    expect(canEditItem(seller, item({ ownerMemberId: BIA, visibility: "admins" }))).toBe(false);
    expect(canEditItem(await viewerOf("manager"), item({ ownerMemberId: BIA, visibility: "admins" }))).toBe(true);
    expect(allowedVisibilitiesFor(seller, {})).toEqual(["team"]);
    expect(allowedVisibilitiesFor(seller, { ownerMemberId: BIA })).toEqual(["team"]);
    expect(allowedVisibilitiesFor(seller, { ownerMemberId: ANA })).toEqual(["team", "admins"]);
  });

  test("catalog: none não vê nem o próprio item; view não edita", async () => {
    const none = await viewerOf("admin", { permissions: { catalog: "none" } });
    for (const i of [item(), item({ ownerMemberId: ANA }), item({ visibility: "admins" })]) expect(canSeeItem(none, i)).toBe(false);
    for (const view of ["all", "company", "mine", "management"] as const) expect(visibleScopeRanges(none, view)).toEqual([]);
    expect(canViewCatalog(none)).toBe(false);
    const view = await viewerOf("admin", { permissions: { catalog: "view" } });
    expect(canSeeItem(view, item({ visibility: "admins" }))).toBe(true);
    expect(canEditItem(view, item())).toBe(false);
  });

  test("compatibilidade: permissões gravadas antes da categoria `catalog`", async () => {
    const before = async (role: Role, settings: Permissions["settings"]) => await viewerOf(role, { permissions: { settings, catalog: undefined } });
    // Quem administrava o catálogo por `settings: manage` segue podendo tudo, inclusive o administrador padrão.
    for (const viewer of [await viewerOf("admin"), await before("admin", "manage"), await before("agent", "manage")]) {
      expect([canEditItem(viewer, item()), canManageCatalog(viewer), canImportCatalog(viewer), canExportCatalog(viewer)]).toEqual([true, true, true, true]);
    }
    expect(canManageCatalog(await before("admin", "view"))).toBe(false);
  });

  test("chave de API restringe o membro e nunca amplia", async () => {
    expect(canEditItem(await viewerOf("admin", { actor: "agent" }), item())).toBe(false);
    expect(canManageCatalog(await viewerOf("agent", { actor: "admin" }))).toBe(false);
    expect(canEditItem(await viewerOf("agent", { actor: "admin" }), item())).toBe(false);
  });

  test("teamUpdatesAvailability libera só a disponibilidade, só em item da equipe, só para quem vê o catálogo", async () => {
    const rules = { teamUpdatesAvailability: true };
    const agent = await viewerOf("agent", { rules });
    expect(canSetAvailability(agent, item())).toBe(true);
    expect(canSetAvailability(agent, item({ ownerMemberId: BIA }))).toBe(true);
    expect(canEditItem(agent, item())).toBe(false);
    expect(canSetAvailability(agent, item({ ownerMemberId: ANA, visibility: "admins" }))).toBe(false);
    const viewOnly = { rules, permissions: { catalog: "view" as const } };
    expect(canSetAvailability(await viewerOf("agent", viewOnly), item())).toBe(true);
    expect(canSetAvailability(await viewerOf("manager", viewOnly), item({ visibility: "admins" }))).toBe(false);
    expect(canSetAvailability(await viewerOf("agent", { rules, permissions: { catalog: "none" } }), item())).toBe(false);
    // O atalho é de pessoa, no app: membro IA nunca, chave de API só no que o membro edita.
    expect(canSetAvailability(await viewerOf("ai", { rules }), item())).toBe(false);
    expect(canSetAvailability(await viewerOf("agent", { rules, actor: "admin" }), item())).toBe(false);
    expect(canSetAvailability(await viewerOf("admin", { rules, actor: "ai" }), item())).toBe(false);
    expect(canSetAvailability(await viewerOf("admin", { rules, actor: "admin" }), item())).toBe(true);
  });
});

describe("erros", () => {
  test("invisível, inexistente e de outra organização dão o mesmo erro; visível sem permissão, outro", async () => {
    const agent = await viewerOf("agent");
    for (const hidden of [null, item({ visibility: "admins" }), item({ visibility: "private", ownerMemberId: BIA }), item({ organizationId: "org2" as Id<"organizations"> })]) {
      expect(() => assertCanEditItem(agent, hidden)).toThrow(ITEM_NOT_FOUND);
      expect(() => assertCanSetAvailability(agent, hidden)).toThrow(ITEM_NOT_FOUND);
    }
    expect(() => assertCanEditItem(agent, item())).toThrow(ITEM_EDIT_DENIED);
    expect(() => assertCanSetAvailability(agent, item())).toThrow(ITEM_AVAILABILITY_DENIED);
    const admin: CatalogViewer = await viewerOf("admin");
    expect(() => assertCanEditItem(admin, item())).not.toThrow();
  });

  test("private é recusado para todos", async () => {
    const admin = await viewerOf("admin");
    expect(() => assertVisibilityAllowed(admin, { visibility: "private", ownerMemberId: ANA })).toThrow(PRIVATE_NOT_AVAILABLE);
    expect(() => assertVisibilityAllowed(admin, { visibility: "team" })).not.toThrow();
    const agent = await viewerOf("agent");
    expect(() => assertVisibilityAllowed(agent, { visibility: "team", ownerMemberId: ANA })).toThrow(VISIBILITY_DENIED);
  });
});

describe("faixas de índice × canSeeItem", () => {
  const everyItem = [undefined, ANA, BIA].flatMap((ownerMemberId) =>
    (["team", "admins", "private"] as const).map((visibility) => item({ ownerMemberId, visibility })),
  );
  const inView: Record<CatalogView, (i: Item) => boolean> = {
    all: () => true,
    company: (i) => i.ownerMemberId === undefined,
    mine: (i) => i.ownerMemberId === ANA,
    management: (i) => i.visibility === "admins",
  };

  test("cada item visível está em exatamente uma faixa e nenhum invisível aparece", async () => {
    const viewers: CatalogViewer[] = [await viewerOf("admin"), await viewerOf("manager"), await viewerOf("agent"), await viewerOf("ai")];
    for (const viewer of viewers) {
      for (const view of Object.keys(inView) as CatalogView[]) {
        for (const i of everyItem) {
          // Entrega 2: a faixa do privado ainda não é listada.
          const expected = i.visibility !== "private" && canSeeItem(viewer, i) && inView[view](i);
          const hits = visibleScopeRanges(viewer, view).filter(
            (r) => r.scopeKey === scopeKeyFor(i) && (r.ownerMemberId === undefined || (r.ownerMemberId ?? undefined) === i.ownerMemberId),
          );
          expect(hits.length, `${viewer.kind === "member" ? viewer.member.role : "ia"} ${view} ${i.visibility} ${i.ownerMemberId}`).toBe(expected ? 1 : 0);
        }
      }
    }
    expect(visibleScopeRanges(aiCatalogViewer(ORG))).toEqual([{ scopeKey: "team" }]);
  });

  test("scopeKeyFor: ausente = team; gestão não leva dono; privado sem dono não casa com ninguém", () => {
    expect(scopeKeyFor({})).toBe("team");
    expect(scopeKeyFor({ visibility: "team", ownerMemberId: ANA })).toBe("team");
    expect(scopeKeyFor({ visibility: "admins" })).toBe("admins");
    expect(scopeKeyFor({ visibility: "admins", ownerMemberId: ANA })).toBe("admins");
    expect(scopeKeyFor({ visibility: "private", ownerMemberId: ANA })).toBe("p:ana");
    expect(scopeKeyFor({ visibility: "private" })).toBe("p:");
  });
});
