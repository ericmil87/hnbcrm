import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Id } from "../../../../convex/_generated/dataModel";

const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn().mockResolvedValue({ leadWon: false, reason: "sem_permissao_lead" }),
}));

import { FinishOrderDialog } from "./FinishOrderDialog";

describe("concluir pedido", () => {
  it("avisa que o lead não foi marcado por falta de permissão", async () => {
    const onClose = vi.fn();
    render(
      <FinishOrderDialog
        orderId={"order1" as Id<"catalogOrders">}
        action="closed"
        onClose={onClose}
        totalLabel="R$ 10,00"
        canMarkWon
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Concluir venda" }));
    expect(toast.success).toHaveBeenCalledWith("Venda concluída");
    expect(toast.info).toHaveBeenCalledWith("Você não tem permissão para alterar o lead; ele ficou onde estava.");
    expect(onClose).toHaveBeenCalled();
  });
});
