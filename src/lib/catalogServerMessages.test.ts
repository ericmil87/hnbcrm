import { describe, expect, it } from "vitest";
import * as catalog from "../../convex/catalog";
import { PRICE_ON_QUOTE, PRICE_REQUIRED } from "../../convex/lib/catalog";
import * as access from "../../convex/lib/catalogAccess";
import * as availability from "../../convex/lib/catalogAvailabilityOps";
import { CATALOG_COLUMN_LABELS } from "../../convex/lib/catalogExport";
import { FIELD_NOT_FOUND } from "../../convex/lib/catalogFieldOps";
import * as flags from "../../convex/lib/catalogFlagOps";
import { SHOP_EXTENSION_OFF } from "../../convex/lib/catalogSettings";
import { DIFF_FIELD_LABELS, UPDATE_FIELD_LABELS } from "../../convex/lib/catalogImportDiff";
import { IMPORT_OWNER_DENIED } from "../../convex/lib/catalogImportOwner";
import * as extras from "../../convex/lib/catalogItemExtras";
import { ITEM_LIMIT_REACHED } from "../../convex/lib/catalogItemStore";
import en from "../i18n/server-messages/en.json";
import es from "../i18n/server-messages/es.json";

/** As recusas são constantes em MAIÚSCULAS com uma frase; chaves e códigos não têm espaço. */
const sentences = (module: Record<string, unknown>) =>
  Object.entries(module).flatMap(([name, value]) => (/^[A-Z][A-Z_]+$/.test(name) && typeof value === "string" && value.includes(" ") ? [value] : []));

const TEXTS = [
  ...[catalog, access, availability, flags, extras].flatMap(sentences),
  FIELD_NOT_FOUND, IMPORT_OWNER_DENIED, ITEM_LIMIT_REACHED, PRICE_ON_QUOTE, PRICE_REQUIRED, SHOP_EXTENSION_OFF,
  ...Object.values(UPDATE_FIELD_LABELS), ...Object.values(DIFF_FIELD_LABELS), ...Object.values(CATALOG_COLUMN_LABELS),
];

// A tradução é por texto exato: mudar uma letra da frase no servidor a devolve ao português.
describe.each([["en", en], ["es", es]] as const)("textos do catálogo vindos do servidor (%s)", (_locale, dictionary) => {
  it("têm tradução", () => {
    expect(TEXTS.length).toBeGreaterThan(60);
    expect(TEXTS).toContain(access.AUTO_CODE_AMBIGUOUS);
    expect(TEXTS).toContain(catalog.AUTO_CODE_TYPED);
    expect([...new Set(TEXTS)].filter((text) => !(dictionary as Record<string, string>)[text])).toEqual([]);
  });
});
