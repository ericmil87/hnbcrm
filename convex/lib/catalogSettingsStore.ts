// Escrita única de `organizations.settings.catalog`: junta o patch ao que já existe, nível a nível.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { shopExtensionOn } from "./catalogSettings";
import type { OrgCatalogSettings } from "./catalogTypes";

/** `released` fica de fora: só `setCatalogReleased` (plataforma/ops) grava. */
export type CatalogSettingsPatch = Omit<OrgCatalogSettings, "released">;

function merged(current: OrgCatalogSettings, patch: OrgCatalogSettings): OrgCatalogSettings {
  return {
    ...current,
    ...patch,
    ...(patch.memberItems ? { memberItems: { ...current.memberItems, ...patch.memberItems } } : {}),
    ...(patch.extensions ? { extensions: { ...current.extensions, ...patch.extensions } } : {}),
  };
}

/**
 * Grava as configurações do catálogo sem tocar em `released` nem no resto de `settings`. Devolve antes e depois,
 * para a auditoria de quem chama. Não confere permissão nem módulo: é de quem chama.
 */
export async function patchCatalogSettings(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  patch: CatalogSettingsPatch,
): Promise<{ before: OrgCatalogSettings; after: OrgCatalogSettings }> {
  const before = org.settings.catalog ?? {};
  const { released: _ignored, ...safe } = patch as OrgCatalogSettings;
  const after = merged(before, safe);
  await ctx.db.patch(org._id, { settings: { ...org.settings, catalog: after } });
  return { before, after };
}

/**
 * Liberação pela plataforma (D-I). Só funções `internal*` de ops/plataforma chamam. Sem escolha gravada da extensão Loja,
 * o padrão depende da liberação: grava a que valia ANTES, para liberar ou retirar nunca ligar nem desligar a Loja.
 */
export async function setCatalogReleased(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  released: boolean,
): Promise<void> {
  const extensions = { shop: shopExtensionOn(org), ...org.settings.catalog?.extensions };
  await ctx.db.patch(org._id, { settings: { ...org.settings, catalog: { ...org.settings.catalog, released, extensions } } });
}
