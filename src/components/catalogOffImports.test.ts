// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Existing screens that use a catalog component, and the component each one loads on demand. */
const SCREENS: [string, string][] = [
  ["Inbox.tsx", "@/components/inbox/ConversationOrderCard"],
  ["inbox/Composer.tsx", "@/components/inbox/ProductSendPicker"],
  ["DashboardOverview.tsx", "@/components/catalog/orders/CatalogSalesShortcut"],
  ["cards/registry.ts", "@/components/catalog/orders/CatalogSalesCard"],
  ["contacts/detail/ContactDetailPanel.tsx", "@/components/catalog/orders/CustomerOrdersBlock"],
  ["leads/detail/LeadDetailsTab.tsx", "@/components/catalog/orders/CustomerOrdersBlock"],
  ["settings/DataSection.tsx", "@/components/catalog/CatalogExportModal"],
];

const CATALOG_SOURCE = /components\/catalog\/|lib\/catalog|ProductSendPicker|ConversationOrderCard/;

describe.each(SCREENS)("%s", (file, lazyPath) => {
  const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

  it("não importa nada do catálogo de forma estática", () => {
    const statics = [...source.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(statics.filter((path) => CATALOG_SOURCE.test(path))).toEqual([]);
    expect(source).not.toContain("api.catalog");
  });

  it("carrega o componente sob demanda", () => {
    expect(source).toContain(`import("${lazyPath}")`);
  });
});
