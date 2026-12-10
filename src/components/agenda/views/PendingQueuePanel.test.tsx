import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";

const { query, mutations, toast } = vi.hoisted(() => ({
  query: vi.fn(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query }),
  useQuery: () => undefined,
  useMutation: (ref: never) => {
    const name = getFunctionName(ref);
    return (mutations[name] ??= vi.fn().mockResolvedValue(null));
  },
}));

import { PendingQueuePanel } from "./PendingQueuePanel";
import { appt, NOW } from "./agendaViews.fixtures";

const noCap = { approvals: false, conflicts: false, noOutcome: false, suggestions: false };
const proposal = appt(["sala1"], NOW + 3_600_000, NOW + 7_200_000, { status: "pending_approval", origin: "ai", contactName: "Maria" });
const DATA = { approvals: [proposal], conflicts: [], noOutcome: [], suggestions: [], capped: noCap };
const setStatus = () => (mutations["schedulingMutations:setAppointmentStatus"] ??= vi.fn().mockResolvedValue(null));
const cancel = () => (mutations["schedulingMutations:cancelAppointment"] ??= vi.fn().mockResolvedValue(null));

function plan(p: unknown) {
  query.mockImplementation(async () => p);
}

function setup() {
  render(
    <PendingQueuePanel
      organizationId={"org1" as never}
      open
      onClose={() => undefined}
      data={DATA as never}
      tz="America/Sao_Paulo"
      now={NOW}
      canEdit
      onOpenAppointment={() => undefined}
      onRebook={() => undefined}
      onResolveConflict={() => undefined}
      onOpenConversation={() => undefined}
    />
  );
}

describe("PendingQueuePanel: aviso ao cliente nas ações de 1 toque (item 8)", () => {
  beforeEach(() => {
    query.mockReset();
    for (const k of Object.keys(mutations)) mutations[k].mockClear();
  });

  it("recurso desligado: Aprovar continua 1 toque e não manda notifyCustomer", async () => {
    plan({ willNotify: false, reason: "org_disabled" });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    await waitFor(() => expect(setStatus()).toHaveBeenCalledTimes(1));
    expect(setStatus().mock.calls[0][0]).toEqual({ organizationId: "org1", appointmentId: proposal._id, to: "scheduled" });
    expect(screen.queryByText(/O cliente será avisado/)).toBeNull();
  });

  it("Aprovar com aviso: abre a confirmação com a linha; caixa marcada manda notifyCustomer false", async () => {
    plan({ willNotify: true, channel: "WhatsApp" });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    expect(await screen.findByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    expect(setStatus()).not.toHaveBeenCalled();
    // A confirmação diz QUAL horário: cliente, serviço, dia e hora.
    expect(screen.getByRole("dialog", { name: "Aprovar este horário?" })).toHaveTextContent(/Maria · .*às \d{2}:\d{2}/);
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Aprovar este horário?" })).getByRole("button", { name: "Aprovar" }));
    await waitFor(() => expect(setStatus()).toHaveBeenCalledTimes(1));
    expect(setStatus().mock.calls[0][0]).toMatchObject({ to: "scheduled", notifyCustomer: false });
  });

  it("Recusar com aviso: confirma sem marcar e o aviso segue o padrão (sem notifyCustomer)", async () => {
    plan({ willNotify: true, channel: "Instagram" });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Recusar" }));
    expect(await screen.findByText("O cliente será avisado pelo Instagram com uma mensagem automática.")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog", { name: "Recusar esta proposta?" })).getByRole("button", { name: "Recusar proposta" }));
    await waitFor(() => expect(cancel()).toHaveBeenCalledTimes(1));
    expect(cancel().mock.calls[0][0]).toEqual({ organizationId: "org1", appointmentId: proposal._id });
  });

  it("Recusar com aviso e caixa marcada manda notifyCustomer false", async () => {
    plan({ willNotify: true, channel: "WhatsApp" });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Recusar" }));
    await userEvent.click(await screen.findByLabelText("Não avisar desta vez"));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Recusar esta proposta?" })).getByRole("button", { name: "Recusar proposta" }));
    await waitFor(() => expect(cancel()).toHaveBeenCalledTimes(1));
    expect(cancel().mock.calls[0][0]).toMatchObject({ notifyCustomer: false });
  });

  it("cliente não seria avisado por um motivo: continua 1 toque", async () => {
    plan({ willNotify: false, reason: "opted_out", reasonLabel: "o contato pediu para não receber mensagens" });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Recusar" }));
    await waitFor(() => expect(cancel()).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "Recusar esta proposta?" })).toBeNull();
  });

  it("toque durante a checagem do plano: o botão fica desabilitado (nada é descartado em silêncio)", async () => {
    let release: (v: unknown) => void = () => undefined;
    query.mockImplementation(() => new Promise((r) => (release = r)));
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Aprovar" })).toBeDisabled());
    release({ willNotify: false, reason: "org_disabled" });
    await waitFor(() => expect(setStatus()).toHaveBeenCalledTimes(1));
  });

  it("erro na consulta do plano: não aprova às cegas; pede confirmação", async () => {
    query.mockRejectedValue(new Error("falhou"));
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    expect(await screen.findByText("Não foi possível verificar se o cliente será avisado.")).toBeInTheDocument();
    expect(setStatus()).not.toHaveBeenCalled();
  });
});
