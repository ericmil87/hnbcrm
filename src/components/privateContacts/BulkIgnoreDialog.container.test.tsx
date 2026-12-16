import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MAX_BULK_IGNORE, capBulkIgnore, type IgnorePreview } from "@/lib/privateContactsUi";

const hoisted = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: hoisted.query }),
  useMutation: () => hoisted.mutation,
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

import { BulkIgnoreDialog } from "./BulkIgnoreDialog";

const preview = (over: Partial<IgnorePreview> = {}): IgnorePreview => ({
  allowed: true,
  alreadyIgnored: false,
  channelLabel: "WhatsApp ····5729",
  phoneLast4: "••• 4321",
  messageCount: 10,
  conversationsToDelete: 1,
  leadWillBeDeleted: false,
  contactWillBeDeleted: false,
  openDeal: null,
  aiHandled: false,
  campaignOrAdOrigin: false,
  conversationOnOtherNumber: false,
  mixedHistoryPossible: false,
  ...over,
});

const ACK = "Entendi que não dá para desfazer";

function ui(ids: string[], over: { onDone?: () => void; onClose?: () => void; open?: boolean } = {}) {
  return (
    <BulkIgnoreDialog
      organizationId={"org1" as never}
      open={over.open ?? true}
      conversationIds={ids}
      onClose={over.onClose ?? (() => {})}
      onDone={over.onDone ?? (() => {})}
    />
  );
}

beforeEach(() => {
  hoisted.query.mockReset();
  hoisted.mutation.mockReset();
  Object.values(toastMock).forEach((f) => f.mockReset());
  hoisted.query.mockResolvedValue(preview());
});

describe("BulkIgnoreDialog (container)", () => {
  it("laço em sequência, uma mutation por vez, com progresso, e toast no fim", async () => {
    const resolvers: Array<() => void> = [];
    hoisted.mutation.mockImplementation(() => new Promise<void>((r) => resolvers.push(r)));
    const onDone = vi.fn();
    const onClose = vi.fn();
    render(ui(["a", "b", "c"], { onDone, onClose }));
    await userEvent.click(await screen.findByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar 3 do CRM" }));
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Tirando 1 de 3…")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => resolvers[0]());
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Tirando 2 de 3…")).toBeInTheDocument();
    await act(async () => resolvers[1]());
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(3));
    await act(async () => resolvers[2]());
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledWith("3 contatos tirados do CRM");
    expect(hoisted.mutation.mock.calls.map((c) => c[0].conversationId)).toEqual(["a", "b", "c"]);
  });

  it("falha parcial: conta as duas e ainda limpa a seleção", async () => {
    hoisted.mutation.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce({});
    const onDone = vi.fn();
    render(ui(["a", "b", "c"], { onDone }));
    await userEvent.click(await screen.findByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar 3 do CRM" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(toastMock.warning).toHaveBeenCalledWith("2 contatos tirados do CRM. 1 não deu certo.");
  });

  it("tudo falhou: toast de erro e a seleção NÃO sai", async () => {
    hoisted.mutation.mockRejectedValue(new Error("x"));
    const onDone = vi.fn();
    const onClose = vi.fn();
    render(ui(["a", "b"], { onDone, onClose }));
    await userEvent.click(await screen.findByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar 2 do CRM" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onDone).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalled();
  });

  it("a lista mudando no meio do laço não muda os alvos nem reabilita o botão", async () => {
    const resolvers: Array<() => void> = [];
    hoisted.mutation.mockImplementation(() => new Promise<void>((r) => resolvers.push(r)));
    const { rerender } = render(ui(["a", "b"]));
    await userEvent.click(await screen.findByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar 2 do CRM" }));
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(1));
    const queriesBefore = hoisted.query.mock.calls.length;
    rerender(ui(["a", "b", "x", "y"]));
    expect(hoisted.query.mock.calls.length).toBe(queriesBefore);
    expect(screen.getByRole("button", { name: /Tirar 2 do CRM/ })).toBeDisabled();
    await act(async () => resolvers[0]());
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(2));
    await act(async () => resolvers[1]());
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(hoisted.mutation.mock.calls.map((c) => c[0].conversationId)).toEqual(["a", "b"]);
  });

  it("a lista mudando antes de confirmar também não troca os alvos (cópia da abertura)", async () => {
    hoisted.mutation.mockResolvedValue({});
    const { rerender } = render(ui(["a", "b"]));
    await screen.findByLabelText(ACK);
    const calls = hoisted.query.mock.calls.length;
    rerender(ui(["z"]));
    expect(hoisted.query.mock.calls.length).toBe(calls);
    expect(screen.getByRole("dialog", { name: "Tirar 2 contatos do CRM?" })).toBeInTheDocument();
  });

  it("não deixa fechar nem repetir enquanto roda", async () => {
    let resolve!: () => void;
    hoisted.mutation.mockImplementation(() => new Promise<void>((r) => (resolve = r)));
    const onClose = vi.fn();
    render(ui(["a"], { onClose }));
    await userEvent.click(await screen.findByLabelText(ACK));
    const btn = screen.getByRole("button", { name: "Tirar do CRM" });
    await act(async () => {
      btn.click();
      btn.click();
    });
    expect(hoisted.mutation).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => resolve());
  });

  it("o aceite volta desmarcado quando as prévias são relidas", async () => {
    const { rerender } = render(ui(["a"], { open: true }));
    await userEvent.click(await screen.findByLabelText(ACK));
    rerender(ui(["a"], { open: false }));
    rerender(ui(["a"], { open: true }));
    expect(await screen.findByLabelText(ACK)).not.toBeChecked();
  });

  it("teto de 50: o corte acontece antes do diálogo e o aviso aparece", async () => {
    const all = Array.from({ length: MAX_BULK_IGNORE + 5 }, (_, i) => `c${i}`);
    const { ids, cut } = capBulkIgnore(all);
    render(
      <BulkIgnoreDialog organizationId={"org1" as never} open conversationIds={ids} cut={cut} onClose={() => {}} onDone={() => {}} />
    );
    expect(await screen.findByText(/Só as 50 primeiras conversas/)).toBeInTheDocument();
    expect(hoisted.query).toHaveBeenCalledTimes(MAX_BULK_IGNORE);
  });
});
