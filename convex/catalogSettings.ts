/**
 * Configurações do módulo Catálogo (`organizations.settings.catalog`): nome do item, regras dos itens dos membros,
 * extensões e o que a IA conta. `released` é da plataforma (`opsCatalog.internalSetCatalogReleased`) e `template` é de
 * quem aplica o modelo do ramo: nenhum dos dois entra no patch daqui. A escrita é sempre `patchCatalogSettings`.
 *
 * Desligar `memberItems.enabled` não apaga nada: os itens dos membros continuam existindo e editáveis por `edit_all`+
 * (quem decide o que `edit_own` pode é a porta, `lib/catalogAccess.ts`).
 */
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireAuth } from "./lib/auth";
import { assertCanManageCatalog, requireCatalogMember } from "./lib/catalogAccess";
import { catalogSettingsOf, type CatalogSettings } from "./lib/catalogSettings";
import { patchCatalogSettings, type CatalogSettingsPatch } from "./lib/catalogSettingsStore";
import { CATALOG_TEXT_LIMITS, catalogTemplateValidator } from "./lib/catalogTypes";
import { modulesOf } from "./lib/orgModules";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./lib/permissions";

const visibilityValidator = v.union(v.literal("team"), v.literal("admins"));

const settingsReturn = v.object({
  enabled: v.boolean(),
  released: v.boolean(),
  labels: v.object({ singular: v.string(), plural: v.string() }),
  customLabels: v.boolean(),
  template: v.union(v.null(), catalogTemplateValidator),
  memberItems: v.object({
    enabled: v.boolean(),
    allowAdmins: v.boolean(),
    allowTeam: v.boolean(),
    defaultVisibility: visibilityValidator,
    teamUpdatesAvailability: v.boolean(),
  }),
  extensions: v.object({ shop: v.boolean() }),
  aiSharesQuantity: v.boolean(),
});

/**
 * Módulo desligado ou membro sem `catalog: view`: tudo no padrão (desligado), só `enabled` e `released` são os reais.
 */
export const getSettings = query({
  args: { organizationId: v.id("organizations") },
  returns: settingsReturn,
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    const enabled = modulesOf(org).catalog;
    const settings = catalogSettingsOf(org);
    const permissions = resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
    const readable = enabled && hasPermission(permissions, "catalog", "view");
    const shown: CatalogSettings = readable ? settings : { ...catalogSettingsOf(null), released: settings.released };
    return { enabled, ...shown };
  },
});

function cleanLabel(raw: string): string {
  const label = raw.trim();
  if (/[\r\n\u2028\u2029]/.test(label)) throw new ConvexError("O nome do item não pode ter quebra de linha.");
  if (label.length > CATALOG_TEXT_LIMITS.itemLabel) {
    throw new ConvexError(`O nome do item tem no máximo ${CATALOG_TEXT_LIMITS.itemLabel} caracteres.`);
  }
  return label;
}

export const updateSettings = mutation({
  args: {
    organizationId: v.id("organizations"),
    /** Parcial: só o que vier muda. Os dois nomes vazios voltam ao padrão. */
    patch: v.object({
      labels: v.optional(v.object({ singular: v.optional(v.string()), plural: v.optional(v.string()) })),
      memberItems: v.optional(
        v.object({
          enabled: v.optional(v.boolean()),
          allowAdmins: v.optional(v.boolean()),
          allowTeam: v.optional(v.boolean()),
          defaultVisibility: v.optional(visibilityValidator),
          teamUpdatesAvailability: v.optional(v.boolean()),
        }),
      ),
      extensions: v.optional(v.object({ shop: v.optional(v.boolean()) })),
      aiSharesQuantity: v.optional(v.boolean()),
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    assertCanManageCatalog(viewer);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const current = catalogSettingsOf(org);
    const { labels, ...rest } = args.patch;
    const patch: CatalogSettingsPatch = { ...rest };

    if (labels && (labels.singular !== undefined || labels.plural !== undefined)) {
      const stored = org.settings.catalog?.labels;
      const singular = cleanLabel(labels.singular ?? stored?.singular ?? "");
      const plural = cleanLabel(labels.plural ?? stored?.plural ?? "");
      if (Boolean(singular) !== Boolean(plural)) {
        throw new ConvexError("Preencha o nome no singular e no plural, ou deixe os dois vazios para voltar ao padrão.");
      }
      patch.labels = singular ? { singular, plural } : undefined;
    }

    // Só confere quando a mudança toca a regra: com itens dos membros ligados, ou trocando o padrão.
    const memberItems = { ...current.memberItems, ...args.patch.memberItems };
    if (
      args.patch.memberItems &&
      (memberItems.enabled || memberItems.defaultVisibility !== current.memberItems.defaultVisibility)
    ) {
      if (!memberItems.allowTeam && !memberItems.allowAdmins) {
        throw new ConvexError("Permita pelo menos um nível (equipe ou gestão) para os itens dos membros.");
      }
      const allowed = memberItems.defaultVisibility === "team" ? memberItems.allowTeam : memberItems.allowAdmins;
      if (!allowed) throw new ConvexError("A visibilidade padrão precisa ser um dos níveis permitidos.");
    }

    const { before, after } = await patchCatalogSettings(ctx, org, patch);
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: viewer.member._id,
      actorType: "human",
      changes: { before, after },
      metadata: { catalogSettings: true, fields: Object.keys(args.patch) },
      description: "Alterou as configurações do catálogo",
      severity: "medium",
      createdAt: Date.now(),
    });
    return null;
  },
});
