import { describe, expect, it } from "vitest";
import * as team from "../../convex/team";
import { MEMBER_REPORT_FORBIDDEN } from "../../convex/lib/teamCredit";
import { SNAPSHOT_NOW_INVALID } from "../../convex/lib/teamSnapshot";
import { MAX_PERIOD_DAYS } from "../../convex/lib/teamPeriod";
import periodSource from "../../convex/lib/teamPeriod.ts?raw";
import teamSource from "../../convex/team.ts?raw";
import layoutsSource from "../../convex/dashboardLayouts.ts?raw";
import layoutLibSource from "../../convex/lib/dashboardLayout.ts?raw";
import reportsAccessSource from "../../convex/lib/reportsAccess.ts?raw";
import { MAX_CARD_TITLE, MAX_PAGE_TITLE, MAX_PERSONAL_PAGES } from "../../convex/lib/dashboardLayout";
import { MAX_CARDS_PER_PAGE, MAX_PAGES_PER_ORG } from "../../convex/lib/widgetCatalog";
import { FORBIDDEN_TEXTS } from "@/components/teamReport/useSnapshotNow";
import en from "../i18n/server-messages/en.json";
import es from "../i18n/server-messages/es.json";

const LIMITS: Record<string, number> = { MAX_CARD_TITLE, MAX_PAGE_TITLE, MAX_PERSONAL_PAGES, MAX_CARDS_PER_PAGE, MAX_PAGES_PER_ORG, MAX_PERIOD_DAYS };

/** Frases dentro de `Error(…)`/`ConvexError(…)`/`fail(…)`, com os limites já no lugar. */
function thrown(source: string): string[] {
  return [...source.matchAll(/(?:Error|fail)\(([\s\S]*?)\)[;,\s]/g)]
    .flatMap(([, body]) => [...body.matchAll(/"([^"]+)"|`([^`]+)`/g)].map((m) => m[1] ?? m[2]))
    .map((text) => text.replace(/\$\{(\w+)\}/g, (_, name: string) => String(LIMITS[name] ?? `{${name}}`)))
    .filter((text) => text.includes(" "));
}

const TEXTS = [
  team.TEAM_DISABLED,
  team.TEAM_FORBIDDEN,
  team.TEAM_MEMBER_NOT_FOUND,
  team.TEAM_MEMBER_IS_AI,
  MEMBER_REPORT_FORBIDDEN,
  SNAPSHOT_NOW_INVALID,
  "Página inválida: recarregue a lista.",
  ...[teamSource, periodSource, layoutsSource, layoutLibSource, reportsAccessSource].flatMap(thrown),
];

it("as recusas de permissão que a tela reconhece são as do servidor", () => {
  expect([...FORBIDDEN_TEXTS].sort()).toEqual([team.TEAM_FORBIDDEN, MEMBER_REPORT_FORBIDDEN].sort());
});

// A tradução é por texto exato: mudar uma letra da frase no servidor a devolve ao português.
describe.each([["en", en], ["es", es]] as const)("recusas de equipe, relatórios e layouts (%s)", (_locale, dictionary) => {
  it("têm tradução", () => {
    expect(TEXTS.length).toBeGreaterThan(20);
    expect(teamSource).toContain("Página inválida: recarregue a lista.");
    expect([...new Set(TEXTS)].filter((text) => !(dictionary as Record<string, string>)[text])).toEqual([]);
  });
});
