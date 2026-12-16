import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { render } from "@testing-library/react";

const renderWithRouter = (el: React.ReactElement) => render(el, { wrapper: MemoryRouter });
import type { IgnorePreview } from "@/lib/privateContactsUi";

const hoisted = vi.hoisted(() => ({ useQuery: vi.fn(), mutation: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: hoisted.useQuery,
  useMutation: () => hoisted.mutation,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { IgnoreChatDialog } from "./IgnoreChatDialog";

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

const target = { conversationId: "c1" as never };
const ACK = "Entendi que não dá para desfazer";

function ui(over: { target?: typeof target | null; onDone?: () => void; onClose?: () => void } = {}) {
  return (
    <IgnoreChatDialog
      organizationId={"org1" as never}
      target={over.target === undefined ? target : over.target}
      name="Marina"
      onClose={over.onClose ?? (() => {})}
      onDone={over.onDone}
    />
  );
}

beforeEach(() => {
  hoisted.useQuery.mockReset();
  hoisted.mutation.mockReset();
  hoisted.useQuery.mockImplementation((_fn: unknown, args: unknown) => (args === "skip" ? undefined : preview()));
});

describe("IgnoreChatDialog (container)", () => {
  it("sucesso: chama a mutation com ack, fecha e avisa quem chamou", async () => {
    hoisted.mutation.mockResolvedValue({});
    const onDone = vi.fn();
    const onClose = vi.fn();
    renderWithRouter(ui({ onDone, onClose }));
    await userEvent.click(screen.getByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar do CRM" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(hoisted.mutation).toHaveBeenCalledWith({ organizationId: "org1", conversationId: "c1", ack: true });
    expect(onClose).toHaveBeenCalled();
  });

  it("toque duplo: uma mutation só", async () => {
    let resolve!: () => void;
    hoisted.mutation.mockReturnValue(new Promise<void>((r) => (resolve = r)));
    renderWithRouter(ui());
    await userEvent.click(screen.getByLabelText(ACK));
    const btn = screen.getByRole("button", { name: "Tirar do CRM" });
    await act(async () => {
      btn.click();
      btn.click();
    });
    expect(hoisted.mutation).toHaveBeenCalledTimes(1);
    await act(async () => resolve());
  });

  it("depois de confirmar a prévia para e o diálogo não mostra 'já está fora'", async () => {
    let resolve!: () => void;
    hoisted.mutation.mockReturnValue(new Promise<void>((r) => (resolve = r)));
    const { rerender } = renderWithRouter(ui());
    await userEvent.click(screen.getByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar do CRM" }));
    // O servidor já marcou: a prévia reativa passa a dizer "já está fora".
    hoisted.useQuery.mockImplementation((_fn: unknown, args: unknown) => (args === "skip" ? undefined : preview({ alreadyIgnored: true })));
    rerender(ui());
    expect(screen.queryByText("Este contato já está fora do CRM neste número.")).not.toBeInTheDocument();
    expect(hoisted.useQuery).toHaveBeenLastCalledWith(expect.anything(), "skip");
    await act(async () => resolve());
  });

  it("o aceite volta desmarcado quando os avisos mudam", async () => {
    const { rerender } = renderWithRouter(ui());
    await userEvent.click(screen.getByLabelText(ACK));
    expect(screen.getByRole("button", { name: "Tirar do CRM" })).toBeEnabled();
    hoisted.useQuery.mockImplementation(() => preview({ openDeal: { stageName: "Visita" } }));
    rerender(ui());
    expect(await screen.findByText(/negócio em “Visita”/)).toBeInTheDocument();
    expect(screen.getByLabelText(ACK)).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Tirar do CRM" })).toBeDisabled();
  });

  it("o aceite volta desmarcado ao reabrir", async () => {
    const { rerender } = renderWithRouter(ui());
    await userEvent.click(screen.getByLabelText(ACK));
    rerender(ui({ target: null }));
    rerender(ui());
    expect(screen.getByLabelText(ACK)).not.toBeChecked();
  });

  it("falha da mutation: o diálogo continua e dá para tentar de novo", async () => {
    hoisted.mutation.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce({});
    const onDone = vi.fn();
    renderWithRouter(ui({ onDone }));
    await userEvent.click(screen.getByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar do CRM" }));
    await waitFor(() => expect(hoisted.mutation).toHaveBeenCalledTimes(1));
    expect(onDone).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Tirar do CRM" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Tirar do CRM" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });
});
