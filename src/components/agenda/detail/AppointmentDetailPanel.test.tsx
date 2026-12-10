import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";

const { query, queries, mutations, toast } = vi.hoisted(() => ({
  query: vi.fn(),
  queries: {} as Record<string, unknown>,
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query }),
  useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : queries[getFunctionName(ref)]),
  useMutation: (ref: never) => (mutations[getFunctionName(ref)] ??= vi.fn().mockResolvedValue(null)),
}));
vi.mock("@/hooks/useAgendaAccess", () => ({ useAgendaAccess: () => ({ canEdit: true, canManage: true, isLoading: false }) }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true, isLoading: false }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));

import { AppointmentDetailPanel } from "./AppointmentDetailPanel";

const HOUR = 3_600_000;
const NOW = Date.now();
const mut = (name: string) => (mutations[`schedulingMutations:${name}`] ??= vi.fn().mockResolvedValue(null));

function open(status: string, rows: unknown[] = [], onOpenConversation = vi.fn(), undoState: unknown = {}, extra: { noConversation?: boolean; rescheduledToId?: string; rescheduledFromId?: string; onOpenAppointment?: (id: string) => void } = {}) {
  queries["scheduling:getAppointment"] = {
    appointment: {
      _id: "a1",
      status,
      ...(extra.rescheduledToId ? { rescheduledToId: extra.rescheduledToId } : {}),
      ...(extra.rescheduledFromId ? { rescheduledFromId: extra.rescheduledFromId } : {}),
      origin: "ai",
      serviceName: "Sessão",
      startTime: NOW + 24 * HOUR,
      endTime: NOW + 25 * HOUR,
      contactName: "Maria",
      ...(extra.noConversation ? {} : { conversationId: "conv1" }),
      resources: [{ resourceId: "r1", name: "Sala 1", role: "room" }],
      createdAt: NOW - HOUR,
    },
    canEdit: true,
    openConflicts: [],
    statusActors: {},
  };
  queries["schedulingConfig:getConfig"] = { resources: [], services: [], closures: [], settings: {} };
  queries["schedulingCustomerNotices:listForAppointment"] = rows;
  query.mockImplementation(async (ref: never) => {
    const n = ref ? getFunctionName(ref) : "";
    return n.endsWith("listForAppointment") ? rows : n.endsWith("getUndoNoticeState") ? undoState : queries.plan;
  });
  render(<AppointmentDetailPanel organizationId={"org1" as never} appointmentId={"a1" as never} onClose={() => undefined} onOpenConversation={onOpenConversation} onOpenAppointment={extra.onOpenAppointment as never} />);
  return onOpenConversation;
}

/** "Desfazer" fica no menu "Mais ações do horário". */
async function chooseUndo() {
  await userEvent.click(await screen.findByRole("button", { name: "Mais ações do horário" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Desfazer última mudança" }));
}

describe("AppointmentDetailPanel: aviso ao cliente (item 8)", () => {
  beforeEach(() => {
    query.mockReset();
    for (const k of Object.keys(mutations)) mutations[k].mockClear();
    toast.success.mockClear();
  });

  it("aprovar com recurso desligado: 1 toque, sem notifyCustomer", async () => {
    queries.plan = { willNotify: false, reason: "org_disabled" };
    open("pending_approval");
    await userEvent.click(await screen.findByRole("button", { name: "Aprovar proposta" }));
    await waitFor(() => expect(mut("setAppointmentStatus")).toHaveBeenCalledTimes(1));
    expect(mut("setAppointmentStatus").mock.calls[0][0]).toEqual({ organizationId: "org1", appointmentId: "a1", to: "scheduled" });
  });

  it("aprovar que avisaria o cliente: confirmação com a linha; 'Não avisar desta vez' manda notifyCustomer false", async () => {
    queries.plan = { willNotify: true, channel: "WhatsApp" };
    open("pending_approval");
    await userEvent.click(await screen.findByRole("button", { name: "Aprovar proposta" }));
    expect(await screen.findByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    expect(mut("setAppointmentStatus")).not.toHaveBeenCalled();
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Aprovar esta proposta?" })).getByRole("button", { name: "Aprovar proposta" }));
    await waitFor(() => expect(mut("setAppointmentStatus")).toHaveBeenCalledTimes(1));
    expect(mut("setAppointmentStatus").mock.calls[0][0]).toMatchObject({ to: "scheduled", notifyCustomer: false });
  });

  it("recusar que avisaria o cliente: cancelAppointment com notifyCustomer false quando marcado", async () => {
    queries.plan = { willNotify: true, channel: "WhatsApp" };
    open("pending_approval");
    await userEvent.click(await screen.findByRole("button", { name: "Mais ações do horário" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Recusar proposta" }));
    // O mesmo resumo do Aprovar: cliente, serviço, dia e hora.
    expect(within(screen.getByRole("dialog", { name: "Recusar esta proposta?" })).getByText(/^Maria · Sessão · /)).toBeInTheDocument();
    await userEvent.click(await screen.findByLabelText("Não avisar desta vez"));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Recusar esta proposta?" })).getByRole("button", { name: "Recusar proposta" }));
    await waitFor(() => expect(mut("cancelAppointment")).toHaveBeenCalledTimes(1));
    expect(mut("cancelAppointment").mock.calls[0][0]).toMatchObject({ appointmentId: "a1", notifyCustomer: false });
  });

  it("cancelar pela folha: linha do aviso e 'Não avisar desta vez' chegam à mutation cancelAppointment", async () => {
    queries.plan = { willNotify: true, channel: "WhatsApp" };
    queries["schedulingCustomerNotices:getCustomerNoticePlan"] = queries.plan;
    open("scheduled");
    await userEvent.click(await screen.findByRole("button", { name: "Mais ações do horário" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Cancelar horário" }));
    const dialog = await screen.findByRole("dialog", { name: "Cancelar este horário?" });
    expect(within(dialog).getByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    // Resumo do horário que está sendo cancelado (cliente, serviço, dia e hora), como no Aprovar.
    expect(within(dialog).getByText(/^Maria · Sessão · /)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByLabelText("Não avisar desta vez"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar horário" }));
    await waitFor(() => expect(mut("cancelAppointment")).toHaveBeenCalledTimes(1));
    expect(mut("cancelAppointment").mock.calls[0][0]).toMatchObject({ appointmentId: "a1", notifyCustomer: false });
  });

  it("desfazer depois do aviso enviado: avisa que o cliente já recebeu, com 'Abrir conversa'; só desfaz ao confirmar", async () => {
    const onOpenConversation = open("cancelled", [], vi.fn(), { customerAlreadyNotified: { event: "cancelled", sentAt: NOW - 50_000, conversationId: "conv1" } });
    await chooseUndo();
    expect(await screen.findByText("O cliente já recebeu o aviso de cancelamento. Combine com ele pela conversa (o desfazer não manda mensagem).")).toBeInTheDocument();
    expect(mut("undoAppointmentStatus")).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole("dialog", { name: "Desfazer" })).getByRole("button", { name: "Abrir conversa" }));
    expect(onOpenConversation).toHaveBeenCalledWith("conv1");
  });

  it("desfazer com o aviso ainda pendente: um toque desfaz e informa que o aviso foi cancelado", async () => {
    open("cancelled", [{ event: "declined", status: "pending", createdAt: NOW - 3_000 }]);
    await chooseUndo();
    await waitFor(() => expect(mut("undoAppointmentStatus")).toHaveBeenCalledTimes(1));
    expect(toast.info).toHaveBeenCalledWith("O aviso ao cliente foi cancelado.");
    expect(screen.queryByRole("dialog", { name: "Desfazer" })).toBeNull();
  });

  it("desfazer sem aviso envolvido: direto", async () => {
    open("cancelled", []);
    await chooseUndo();
    await waitFor(() => expect(mut("undoAppointmentStatus")).toHaveBeenCalledTimes(1));
  });

  it("linha do tempo: resultado do aviso de cada ato; campo ausente vira 'não avisado' genérico", async () => {
    queries.plan = null;
    open("scheduled", [
      { event: "rescheduled", status: "sent", channel: "WhatsApp", createdAt: NOW - 1000 },
      { event: "cancelled", status: "skipped", createdAt: NOW - 2000 },
      { event: "approved", status: "skipped", reason: "opted_out", reasonLabel: "o contato pediu para não receber mensagens", createdAt: NOW - 3000 },
    ]);
    const list = await screen.findByRole("list", { name: "Avisos ao cliente" });
    expect(within(list).getByText(/Cliente avisado pelo WhatsApp \(remarcação\)/)).toBeInTheDocument();
    expect(within(list).getByText("Cliente não avisado (cancelamento)")).toBeInTheDocument();
    expect(within(list).getByText("Cliente não avisado (aprovação do pedido): o contato pediu para não receber mensagens")).toBeInTheDocument();
  });

  it("linha do tempo: lembrete enviado e lembrete não enviado (com o motivo)", async () => {
    queries.plan = null;
    queries["schedulingReminders:listForAppointment"] = [
      { kind: "day_before", status: "sent", channel: "WhatsApp", createdAt: NOW - 1000 },
      { kind: "hours_before", status: "skipped", reason: "official_api_not_supported", reasonLabel: "o lembrete só sai pelo WhatsApp conectado por QR code", createdAt: NOW - 2000 },
    ];
    open("scheduled", []);
    const list = await screen.findByRole("list", { name: "Lembretes ao cliente" });
    expect(within(list).getByText(/Cliente lembrado pelo WhatsApp \(lembrete da véspera\)/)).toBeInTheDocument();
    expect(within(list).getByText("Cliente não lembrado (lembrete antes do horário): o lembrete só sai pelo WhatsApp conectado por QR code")).toBeInTheDocument();
    delete queries["schedulingReminders:listForAppointment"];
  });

  it("históricos de aviso e lembrete ficam dentro de um contêiner com margem (o texto não encosta na borda)", async () => {
    queries.plan = null;
    queries["schedulingReminders:listForAppointment"] = [{ kind: "day_before", status: "sent", channel: "WhatsApp", createdAt: NOW - 1000 }];
    open("scheduled", [{ event: "rescheduled", status: "sent", channel: "WhatsApp", createdAt: NOW - 1000 }]);
    for (const name of ["Avisos ao cliente", "Lembretes ao cliente"]) {
      const list = await screen.findByRole("list", { name });
      expect(list.parentElement).toHaveClass("px-4");
    }
    delete queries["schedulingReminders:listForAppointment"];
  });

  it("agendamento remarcado: 'Remarcado para ...' abre o NOVO", async () => {
    queries.plan = null;
    const onOpenAppointment = vi.fn();
    open("rescheduled", [], vi.fn(), {}, { rescheduledToId: "novo1", onOpenAppointment });
    await userEvent.click(await screen.findByRole("button", { name: /^Remarcado para / }));
    expect(onOpenAppointment).toHaveBeenCalledWith("novo1");
  });

  it("remarcado duas vezes mostra os dois links ('de' e 'para')", async () => {
    queries.plan = null;
    const onOpenAppointment = vi.fn();
    open("rescheduled", [], vi.fn(), {}, { rescheduledFromId: "velho1", rescheduledToId: "novo1", onOpenAppointment });
    expect(await screen.findByRole("button", { name: /^Remarcado de / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Remarcado para / })).toBeInTheDocument();
  });

  it("o novo agendamento diz 'Remarcado de ...' e volta ao antigo", async () => {
    queries.plan = null;
    const onOpenAppointment = vi.fn();
    open("scheduled", [], vi.fn(), {}, { rescheduledFromId: "velho1", onOpenAppointment });
    await userEvent.click(await screen.findByRole("button", { name: /^Remarcado de / }));
    expect(onOpenAppointment).toHaveBeenCalledWith("velho1");
  });

  it("linha do tempo de avisos e lembretes traz data E hora", async () => {
    queries.plan = null;
    queries["schedulingReminders:listForAppointment"] = [{ kind: "day_before", status: "sent", channel: "WhatsApp", createdAt: NOW - 1000 }];
    open("scheduled", [{ event: "rescheduled", status: "sent", channel: "WhatsApp", createdAt: NOW - 1000 }]);
    for (const name of ["Avisos ao cliente", "Lembretes ao cliente"]) {
      const list = await screen.findByRole("list", { name });
      expect(list.textContent).toMatch(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
    }
    delete queries["schedulingReminders:listForAppointment"];
  });
});

describe("AppointmentDetailPanel: 'Abrir conversa' só com conversationId (o servidor omite quando o leitor não vê)", () => {
  beforeEach(() => query.mockReset());
  const failedNotice = [{ event: "cancelled", status: "sent", delivery: "failed", createdAt: NOW - 1000 }];

  it("com conversationId: botão no detalhe e na linha 'não entregue'", async () => {
    open("scheduled", failedNotice);
    expect(await screen.findByText(/Aviso não entregue ao cliente/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Abrir conversa" })).toHaveLength(2);
  });

  it("sem conversationId: nenhum botão nem link morto, e nada quebra", async () => {
    open("scheduled", failedNotice, vi.fn(), {}, { noConversation: true });
    expect(await screen.findByText(/Aviso não entregue ao cliente/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abrir conversa" })).toBeNull();
  });
});
