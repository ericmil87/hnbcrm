// Modal de fechamento: sem REPORTS_V2 é o de sempre; com ele, a lista curta do ramo e a chave na mutation.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { Id } from "../../convex/_generated/dataModel";
import { renderWithRouter } from "@/test/render";
import { CloseReasonModal } from "./CloseReasonModal";

const state = vi.hoisted(() => ({ enabled: false, industry: "imobiliaria", move: vi.fn() }));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), promise: (p: Promise<unknown>) => ({ unwrap: () => p }) },
}));
vi.mock("@/lib/analytics/after", () => ({ trackAfter: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "reports:getAccess") return { enabled: state.enabled };
    if (name === "organizations:getUserOrganizations") {
      return [{ _id: "org1", onboardingMeta: { industry: state.industry } }];
    }
    return undefined;
  },
  useMutation: () => state.move,
}));

function open(isWon = false) {
  renderWithRouter(
    <CloseReasonModal
      open
      onClose={() => {}}
      organizationId={"org1" as Id<"organizations">}
      leadId={"lead1" as Id<"leads">}
      stageId={"stage1" as Id<"stages">}
      isWon={isWon}
      currentValue={100}
    />
  );
}
const confirm = () => userEvent.click(screen.getByRole("button", { name: "Confirmar" }));

beforeEach(() => {
  state.enabled = false;
  state.move = vi.fn().mockResolvedValue(null);
});

describe("CloseReasonModal", () => {
  it("desligado: sem lista, texto obrigatório e nenhuma chave na mutation", async () => {
    open();
    expect(screen.queryByText("Por que não fechou")).toBeNull();
    expect(screen.queryByRole("button", { name: "Preço" })).toBeNull();
    const input = screen.getByPlaceholderText("Motivo da perda (obrigatório)");
    expect(input).toBeRequired();
    await userEvent.type(input, "achou caro");
    await confirm();
    expect(state.move).toHaveBeenCalledWith({
      leadId: "lead1", stageId: "stage1", closedReason: "achou caro", finalValue: 100,
    });
    expect(state.move.mock.calls[0][0]).not.toHaveProperty("lossReasonKey");
  });

  it("ligado: lista do ramo, a chave vai na mutation e o texto é opcional", async () => {
    state.enabled = true;
    open();
    expect(screen.getByRole("button", { name: "Crédito não aprovado" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Convênio não atendido" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Preço" }));
    expect(screen.getByRole("button", { name: "Preço" })).toHaveAttribute("aria-pressed", "true");
    await confirm();
    expect(state.move).toHaveBeenCalledWith({
      leadId: "lead1", stageId: "stage1", closedReason: "Preço", lossReasonKey: "price", finalValue: 100,
    });
  });

  it("ligado: o complemento digitado prevalece no texto", async () => {
    state.enabled = true;
    open();
    await userEvent.click(screen.getByRole("button", { name: "Outro" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Detalhes (opcional)" }), "mudou de cidade");
    await confirm();
    expect(state.move).toHaveBeenCalledWith(
      expect.objectContaining({ closedReason: "mudou de cidade", lossReasonKey: "other" })
    );
  });

  it("ligado: sem motivo e sem texto não fecha", async () => {
    state.enabled = true;
    open();
    await confirm();
    expect(state.move).not.toHaveBeenCalled();
  });

  it("ganho: nunca mostra a lista", () => {
    state.enabled = true;
    open(true);
    expect(screen.queryByText("Por que não fechou")).toBeNull();
  });
});
