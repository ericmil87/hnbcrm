// Mover em lote para uma etapa de perda pede o motivo (o mesmo modal de um lead só); para etapa comum, não.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import { renderWithRouter } from "@/test/render";
import { LeadsBulkActionBar } from "../leads/LeadsBulkActionBar";
import { FunnelDialogs } from "./FunnelDialogs";
import { useFunnelBulkActions } from "./useFunnelBulkActions";

const convex = vi.hoisted(() => ({
  enabled: true,
  bulkMove: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("convex/react", () => ({
  useQueries: (queries: Record<string, unknown>) => ("access" in queries ? { access: { enabled: convex.enabled } } : {}),
  useQuery: (_ref: unknown, args: unknown) =>
    args === "skip" ? undefined : [{ _id: "org1", onboardingMeta: { industry: "imobiliaria" } }],
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "leads:bulkMoveLeads" ? convex.bulkMove : vi.fn(),
}));

const STAGES = [
  { _id: "s-proposta", name: "Proposta", isClosedLost: false },
  { _id: "s-perdido", name: "Perdido", isClosedLost: true },
];
const LEADS = ["l1", "l2", "l3", "l4", "l5", "l6"];

function Harness() {
  const bulk = useFunnelBulkActions("org1" as Id<"organizations">, false);
  return (
    <>
      <button type="button" onClick={() => bulk.toggleSelectAll(LEADS)}>
        Selecionar todos
      </button>
      {bulk.selectedLeadIds.size > 0 && (
        <LeadsBulkActionBar
          count={bulk.selectedLeadIds.size}
          stages={STAGES}
          teamMembers={[]}
          onMove={(id) => bulk.handleBulkMove(id, !!STAGES.find((s) => s._id === id)?.isClosedLost)}
          onAssign={() => {}}
          onAddTag={() => {}}
          onArchive={() => {}}
          archiveLabel="Arquivar"
          onClear={bulk.clearSelection}
        />
      )}
      <FunnelDialogs
        organizationId={"org1" as Id<"organizations">}
        selectedBoardId={null}
        selectedBoard={undefined}
        dialog={null}
        onCloseDialog={() => {}}
        onBoardArchived={() => {}}
        onBoardDeleted={() => {}}
        selectedLeadIds={bulk.selectedLeadIds}
        onBulkDeleted={() => {}}
        pendingBulk={bulk.pendingBulk}
        onClearPendingBulk={() => bulk.setPendingBulk(null)}
        bulkLoss={bulk.bulkLoss}
        pendingClose={null}
        onClearPendingClose={() => {}}
      />
    </>
  );
}

async function moveTo(stage: string) {
  renderWithRouter(<Harness />);
  await userEvent.click(screen.getByRole("button", { name: "Selecionar todos" }));
  await userEvent.click(screen.getByRole("button", { name: "Mover" }));
  await userEvent.click(screen.getByRole("button", { name: stage }));
}
const confirmButton = () => screen.getByRole("button", { name: "Confirmar" });

describe("mover em lote e o motivo da perda", () => {
  beforeEach(() => {
    convex.enabled = true;
    convex.bulkMove = vi.fn().mockResolvedValue({ moved: LEADS.length });
  });

  it("etapa de perda: pede o motivo antes de mover e envia um só para o lote", async () => {
    await moveTo("Perdido");
    expect(screen.getByText("O mesmo motivo vale para os 6 leads selecionados.")).toBeInTheDocument();
    expect(screen.queryByText("Valor Final")).toBeNull();
    expect(confirmButton()).toBeDisabled();
    expect(convex.bulkMove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Preço" }));
    await userEvent.click(confirmButton());
    expect(convex.bulkMove).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org1", leadIds: LEADS, stageId: "s-perdido", closedReason: undefined, lossReasonKey: "price",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("sem a lista de motivos: texto obrigatório, como no fechamento de um lead", async () => {
    convex.enabled = false;
    await moveTo("Perdido");
    const input = screen.getByPlaceholderText("Motivo da perda (obrigatório)");
    expect(input).toBeRequired();
    await userEvent.type(input, "achou caro");
    await userEvent.click(confirmButton());
    expect(convex.bulkMove).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org1", leadIds: LEADS, stageId: "s-perdido", closedReason: "achou caro",
    });
  });

  it("falha ao mover: o modal continua aberto com o motivo escolhido", async () => {
    convex.bulkMove = vi.fn().mockRejectedValue(new Error("x"));
    await moveTo("Perdido");
    await userEvent.click(screen.getByRole("button", { name: "Preço" }));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(screen.getByRole("button", { name: "Preço" })).toHaveAttribute("aria-pressed", "true");
  });

  it("cancelar não move nada e mantém a seleção", async () => {
    await moveTo("Perdido");
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(convex.bulkMove).not.toHaveBeenCalled();
    expect(screen.getByText("6 selecionados")).toBeInTheDocument();
  });

  it("etapa comum: não pede motivo", async () => {
    await moveTo("Proposta");
    expect(screen.queryByText("Por que não fechou")).toBeNull();
    // Acima de 5 leads, a confirmação de sempre.
    expect(screen.getByText("Mover 6 leads para outra etapa?")).toBeInTheDocument();
    await userEvent.click(confirmButton());
    expect(convex.bulkMove).toHaveBeenCalledExactlyOnceWith({ organizationId: "org1", leadIds: LEADS, stageId: "s-proposta" });
  });
});
