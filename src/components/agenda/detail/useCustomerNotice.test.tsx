import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";

const { query, toast } = vi.hoisted(() => ({
  query: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({ useConvex: () => ({ query }), useQuery: vi.fn() }));

import { useNoticeGate, useUndoNoticeGate, type NoticeRequest } from "./useCustomerNotice";

const ORG = "org1" as never;
const APPT = "appt1" as never;

function plans(plan: unknown, rows: unknown[] = [], undoState: unknown = {}) {
  query.mockImplementation(async (ref: never) => {
    const name = getFunctionName(ref);
    if (name.endsWith("getCustomerNoticePlan")) {
      if (plan instanceof Error) throw plan;
      return plan;
    }
    if (name.endsWith("getUndoNoticeState")) return undoState;
    return rows;
  });
}

function GateHarness({ perform }: { perform: NoticeRequest["perform"] }) {
  const gate = useNoticeGate(ORG);
  return (
    <>
      <button onClick={() => void gate.request({ appointmentId: APPT, action: "approve", title: "Aprovar esta proposta?", confirmLabel: "Aprovar proposta", perform })}>go</button>
      {gate.dialog}
    </>
  );
}

describe("useNoticeGate: ação de 1 toque que pode avisar o cliente", () => {
  beforeEach(() => {
    query.mockReset();
  });

  it("cliente seria avisado: abre a confirmação com a linha; confirmar sem marcar não manda notifyCustomer", async () => {
    plans({ willNotify: true, channel: "WhatsApp" });
    const perform = vi.fn().mockResolvedValue(undefined);
    render(<GateHarness perform={perform} />);
    await userEvent.click(screen.getByText("go"));
    expect(await screen.findByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    expect(perform).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Aprovar proposta" }));
    await waitFor(() => expect(perform).toHaveBeenCalledWith({}));
  });

  it("caixa marcada manda notifyCustomer false", async () => {
    plans({ willNotify: true, channel: "Instagram" });
    const perform = vi.fn().mockResolvedValue(undefined);
    render(<GateHarness perform={perform} />);
    await userEvent.click(screen.getByText("go"));
    await userEvent.click(await screen.findByLabelText("Não avisar desta vez"));
    await userEvent.click(screen.getByRole("button", { name: "Aprovar proposta" }));
    await waitFor(() => expect(perform).toHaveBeenCalledWith({ notifyCustomer: false }));
  });

  it("recurso desligado, motivo ou sem plano legítimo (null): continua 1 toque, sem diálogo", async () => {
    for (const plan of [{ willNotify: false, reason: "org_disabled" }, { willNotify: false, reason: "opted_out", reasonLabel: "x" }, null]) {
      plans(plan);
      const perform = vi.fn().mockResolvedValue(undefined);
      const { unmount } = render(<GateHarness perform={perform} />);
      await userEvent.click(screen.getByText("go"));
      await waitFor(() => expect(perform).toHaveBeenCalledWith({}));
      expect(screen.queryByRole("dialog")).toBeNull();
      unmount();
    }
  });

  it("erro na consulta NÃO executa às cegas: pede confirmação, e a caixa marcada manda notifyCustomer false", async () => {
    plans(new Error("falhou"));
    const perform = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<GateHarness perform={perform} />);
    await userEvent.click(screen.getByText("go"));
    expect(await screen.findByText("Não foi possível verificar se o cliente será avisado.")).toBeInTheDocument();
    expect(perform).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Aprovar proposta" }));
    await waitFor(() => expect(perform).toHaveBeenCalledWith({}));
    unmount();

    const perform2 = vi.fn().mockResolvedValue(undefined);
    render(<GateHarness perform={perform2} />);
    await userEvent.click(screen.getByText("go"));
    await userEvent.click(await screen.findByLabelText("Não avisar desta vez"));
    await userEvent.click(screen.getByRole("button", { name: "Aprovar proposta" }));
    await waitFor(() => expect(perform2).toHaveBeenCalledWith({ notifyCustomer: false }));
  });

  it("segundo toque durante a checagem é ignorado", async () => {
    let release: (v: unknown) => void = () => undefined;
    query.mockImplementation(() => new Promise((r) => (release = r)));
    const perform = vi.fn().mockResolvedValue(undefined);
    render(<GateHarness perform={perform} />);
    await userEvent.click(screen.getByText("go"));
    await userEvent.click(screen.getByText("go"));
    expect(query).toHaveBeenCalledTimes(1);
    await act(async () => release(null));
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(1));
  });
});

function UndoHarness({ perform, mode, open }: { perform: () => void; mode?: "dialog" | "toast"; open?: (id: string) => void }) {
  const gate = useUndoNoticeGate(ORG, open, mode);
  return (
    <>
      <button onClick={() => void gate.request({ appointmentId: APPT, events: ["cancelled", "declined"], perform })}>undo</button>
      {gate.dialog}
    </>
  );
}

describe("useUndoNoticeGate: desfazer depois do aviso", () => {
  beforeEach(() => {
    query.mockReset();
    toast.warning.mockReset();
  });

  it("aviso já enviado: explica, oferece 'Abrir conversa' (só com conversationId) e só desfaz ao confirmar", async () => {
    plans(null, [], { customerAlreadyNotified: { event: "cancelled", sentAt: 5, conversationId: "conv1" } });
    const perform = vi.fn();
    const open = vi.fn();
    render(<UndoHarness perform={perform} open={open} />);
    await userEvent.click(screen.getByText("undo"));
    expect(await screen.findByText("O cliente já recebeu o aviso de cancelamento. Combine com ele pela conversa (o desfazer não manda mensagem).")).toBeInTheDocument();
    expect(perform).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Abrir conversa" }));
    expect(open).toHaveBeenCalledWith("conv1");
    expect(perform).not.toHaveBeenCalled();
  });

  it("aviso já enviado sem conversationId: sem 'Abrir conversa'", async () => {
    plans(null, [], { customerAlreadyNotified: { event: "declined", sentAt: 5 } });
    render(<UndoHarness perform={vi.fn()} open={vi.fn()} />);
    await userEvent.click(screen.getByText("undo"));
    expect(await screen.findByText(/recusa do pedido/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abrir conversa" })).toBeNull();
  });

  it("sem permissão (null): não consulta a lista e desfaz direto", async () => {
    plans(null, [], null);
    const perform = vi.fn();
    render(<UndoHarness perform={perform} />);
    await userEvent.click(screen.getByText("undo"));
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(1));
    expect(query.mock.calls.map((c) => getFunctionName(c[0]))).toEqual(["schedulingCustomerNotices:getUndoNoticeState"]);
  });

  it("aviso ainda pendente: UM toque desfaz e avisa que o aviso foi cancelado (sem segunda confirmação)", async () => {
    plans(null, [{ event: "declined", status: "pending", createdAt: 5 }]);
    const perform = vi.fn();
    render(<UndoHarness perform={perform} />);
    await userEvent.click(screen.getByText("undo"));
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(1));
    expect(toast.info).toHaveBeenCalledWith("O aviso ao cliente foi cancelado.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("modo toast com aviso pendente: também desfaz direto", async () => {
    plans(null, [{ event: "rescheduled", status: "pending", createdAt: 5 }]);
    const perform = vi.fn();
    render(<UndoHarness perform={perform} mode="toast" />);
    await userEvent.click(screen.getByText("undo"));
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(1));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("sem aviso (nenhuma linha ou 'não avisado'): desfaz direto", async () => {
    plans(null, [{ event: "cancelled", status: "skipped", createdAt: 5 }], {});
    const perform = vi.fn();
    render(<UndoHarness perform={perform} />);
    await userEvent.click(screen.getByText("undo"));
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("modo toast (folha que fecha antes): o aviso vira toast com 'Desfazer'", async () => {
    plans(null, [], { customerAlreadyNotified: { event: "cancelled", sentAt: 5, conversationId: "conv1" } });
    const perform = vi.fn();
    render(<UndoHarness perform={perform} mode="toast" open={() => undefined} />);
    await userEvent.click(screen.getByText("undo"));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    const [text, opts] = toast.warning.mock.calls[0];
    expect(text).toContain("já recebeu o aviso de cancelamento");
    expect(opts.cancel.label).toBe("Abrir conversa");
    expect(opts.action.label).toBe("Desfazer mesmo assim");
    opts.action.onClick();
    expect(perform).toHaveBeenCalledTimes(1);
  });
});
