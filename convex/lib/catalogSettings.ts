// Configurações do catálogo por organização: leitura única, com todos os padrões aplicados. Puro.
import { ConvexError } from "convex/values";
import type { CatalogTemplate, OrgCatalogSettings } from "./catalogTypes";
import { modulesOf } from "./orgModules";

export type CatalogSettings = {
  /** Liberado pela plataforma. Ausente no documento = `false`. */
  released: boolean;
  labels: { singular: string; plural: string };
  /** `false` = a organização não escolheu nome: a tela usa o texto traduzido de `VOCAB.catalog`. */
  customLabels: boolean;
  /** `null` = nenhum modelo aplicado. */
  template: CatalogTemplate | null;
  memberItems: {
    enabled: boolean;
    allowAdmins: boolean;
    allowTeam: boolean;
    defaultVisibility: "team" | "admins";
    teamUpdatesAvailability: boolean;
  };
  extensions: { shop: boolean };
  aiSharesQuantity: boolean;
};

/** Neutro de propósito: serve a produto, serviço, imóvel… ("o primeiro item", como a tela já diz). */
export const DEFAULT_CATALOG_LABELS = { singular: "Item", plural: "Itens" } as const;

type OrgLike = { settings?: { catalog?: OrgCatalogSettings; modules?: object } } | null | undefined;

export const SHOP_EXTENSION_OFF = "A extensão Loja está desligada nesta organização.";

/**
 * Regra da escolha da extensão Loja: a gravada vale; sem gravar, ligada em quem NÃO foi liberado pela plataforma (usava o
 * catálogo antes de a liberação existir). A tela usa esta mesma função (`src/lib/catalogSettingsForm.ts`).
 */
export function shopExtensionRule(stored: boolean | undefined, released: boolean): boolean {
  return stored ?? !released;
}

/** Regra ÚNICA do servidor para "a extensão Loja está ligada?". Sem escolha gravada, só com o módulo ligado. */
export function shopExtensionOn(org: OrgLike): boolean {
  const stored = org?.settings?.catalog?.extensions?.shop;
  if (stored !== undefined) return stored;
  const moduleOn = modulesOf(org as Parameters<typeof modulesOf>[0]).catalog;
  return moduleOn && shopExtensionRule(undefined, org?.settings?.catalog?.released === true);
}

/** Mutations da extensão Loja (pedidos, combinações, perfil). Não é a porta de acesso: não autoriza ninguém. */
export function assertShopExtension(settings: Pick<CatalogSettings, "extensions">): void {
  if (!settings.extensions.shop) throw new ConvexError(SHOP_EXTENSION_OFF);
}

export function catalogSettingsOf(org: OrgLike): CatalogSettings {
  const s = org?.settings?.catalog;
  const singular = s?.labels?.singular.trim();
  const plural = s?.labels?.plural.trim();
  const custom = Boolean(singular && plural);
  return {
    released: s?.released === true,
    labels: custom ? { singular: singular!, plural: plural! } : { ...DEFAULT_CATALOG_LABELS },
    customLabels: custom,
    template: s?.template ?? null,
    memberItems: {
      enabled: s?.memberItems?.enabled === true,
      allowAdmins: s?.memberItems?.allowAdmins === true,
      allowTeam: s?.memberItems?.allowTeam === true,
      defaultVisibility: s?.memberItems?.defaultVisibility ?? "team",
      teamUpdatesAvailability: s?.memberItems?.teamUpdatesAvailability === true,
    },
    extensions: { shop: shopExtensionOn(org) },
    aiSharesQuantity: s?.aiSharesQuantity === true,
  };
}
