import { screen, waitFor, within } from "@testing-library/react";
import { ConvexProvider } from "convex/react";
import { describe, expect, it } from "vitest";
import { dashboardAnswers, memberLeads, memberSnapshot, ORG, REAL_ESTATE_12 } from "@/test/dashboardFixtures";
import { fakeConvexClient } from "@/test/fakeConvexClient";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DashboardV2 } from "./DashboardV2";

/** Minuto cheio qualquer: a resposta de mentira é a mesma para todo `now`. */
const NOW = Date.UTC(2026, 11, 15, 15, 0);

describe("Painel do atendente: leituras da ficha", () => {
  it("a fila sai da própria ficha (sem as duas listas) e só o cartão da mediana a pede", async () => {
    const snapshot = {
      ...memberSnapshot(REAL_ESTATE_12, 0, NOW),
      waitingItems: memberLeads(REAL_ESTATE_12, 0, "waiting", NOW).items.slice(0, 5),
      noFirstReplyItems: memberLeads(REAL_ESTATE_12, 0, "no_first_reply", NOW).items.slice(0, 5),
    };
    const fake = fakeConvexClient(dashboardAnswers({ account: REAL_ESTATE_12, self: 0 }, { "team:getMemberSnapshot": snapshot }));
    renderWithRouter(
      <ConvexProvider client={fake.client}>
        <DashboardV2 organizationId={ORG} memberId={"m0" as Id<"teamMembers">} canSeeTeam={false} reportsOn={false} />
      </ConvexProvider>,
      { route: "/app/painel" },
    );
    const card = await screen.findByRole("region", { name: "Esperando sua resposta" }, { timeout: 5000 });
    expect(await within(card).findByRole("link", { name: "Responder: Jonas Freitas" })).toBeInTheDocument();
    expect(await within(card).findByRole("link", { name: /^Chamar: Paulo Menezes/ })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("[aria-busy=true], .skeleton-shimmer")).toBeNull(), { timeout: 5000 });

    const names = fake.reads.map((r) => r.name);
    expect(names).not.toContain("team:getMemberLeads");
    // Uma leitura da ficha para todos os cartões e outra, com a mediana, só para "Também pendente".
    const fichas = fake.reads.filter((r) => r.name === "team:getMemberSnapshot").map((r) => r.args.withMedian ?? false);
    expect(fichas.sort()).toEqual([false, true]);
  });
});
