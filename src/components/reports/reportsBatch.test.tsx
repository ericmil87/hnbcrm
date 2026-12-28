import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CardDataProvider } from "@/components/cards/CardDataProvider";
import { preloadCards } from "@/test/preloadCards";
import { renderWithRouter } from "@/test/render";
import { factsOf, fakeClient, fieldsOf, labelsOf, listsOf, NOW, ORG, pagesOf, REAL_ESTATE, ZONE } from "@/test/reportsFixture";
import type { Id } from "../../../convex/_generated/dataModel";
import { ReportsBody, type ReportsBodyProps } from "./ReportsPage";

beforeAll(preloadCards, 120_000);
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Relatórios: leitura em lote", () => {
  it("a visão geral com a comparação ligada pede os recortes em lotes, não um por execução", async () => {
    const client = fakeClient(REAL_ESTATE);
    renderWithRouter(
      <CardDataProvider client={client}>
        <ReportsBody
          organizationId={ORG as Id<"organizations">}
          memberId="m1"
          cohortNote={false}
          canSeeTeam
          labels={labelsOf(REAL_ESTATE)}
          orgName={REAL_ESTATE.name}
          timeZone={ZONE}
          layout={{ pages: pagesOf(REAL_ESTATE, "gestor") } as ReportsBodyProps["layout"]}
          facts={factsOf(REAL_ESTATE)}
          fields={fieldsOf(REAL_ESTATE)}
          lists={listsOf(REAL_ESTATE)}
        />
      </CardDataProvider>,
      { route: "/app/central" }
    );
    await screen.findByRole("region", { name: "O que mudou" });
    await waitFor(() => expect(document.querySelector('section[aria-busy="true"]')).toBeNull(), { timeout: 5000 });

    const splits = client.calls.filter((c) => c.name === "reports:getLeadSplit");
    const batches = client.wire.filter((c) => c.name === "reports:getLeadSplits");
    const alone = client.wire.filter((c) => c.name === "reports:getLeadSplit");
    // Antes, cada recorte era uma execução que relia os leads do período. Os cartões carregam aos poucos (`lazyCard`),
    // então quantos lotes saem depende do tempo: aqui só se cobra que houve lote e que as idas diminuíram.
    expect(splits.length).toBeGreaterThanOrEqual(9);
    expect(batches.length).toBeGreaterThanOrEqual(1);
    expect(batches.length + alone.length).toBeLessThan(splits.length - 1);
    // Todo recorte pedido viajou (num lote ou sozinho), uma vez só.
    expect(batches.reduce((n, c) => n + (c.args.requests as unknown as unknown[]).length, 0) + alone.length).toBe(splits.length);
    // Um lote não mistura períodos de leads com contadores diários, nem instantes.
    for (const { args } of batches) expect(args.now).toBe(NOW);
  });
});
