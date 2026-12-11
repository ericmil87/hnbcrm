import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";

const { findSlots, queries, mutations, toast } = vi.hoisted(() => ({
  findSlots: vi.fn(),
  queries: {} as Record<string, unknown>,
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: findSlots }),
  useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : queries[getFunctionName(ref)]),
  useMutation: (ref: never) => (mutations[getFunctionName(ref)] ??= vi.fn().mockResolvedValue({ appointmentId: "new1" })),
}));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true, isLoading: false }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));

import { BookingSheet } from "./BookingSheet";

const PLAN = "schedulingCustomerNotices:getCustomerNoticePlan";
const reschedule = () => (mutations["schedulingMutations:rescheduleAppointment"] ??= vi.fn().mockResolvedValue({ appointmentId: "new1" }));
const submitButton = () => screen.getByRole("button", { name: /Remarcar|Marcar horário/ });

function setup(onDone?: (info: unknown) => void, onOpenAppointment?: (id: string) => void) {
  const start = Math.ceil((Date.now() + 5 * 3_600_000) / 300_000) * 300_000;
  queries["schedulingConfig:getConfig"] = {
    enabled: true,
    services: [{ _id: "svc1", name: "Sessão", durationMin: 60, active: true, requirements: [{ kind: "room" }] }],
    resources: [{ _id: "room1", name: "Sala 1", kind: "room", active: true, capacity: 1 }],
    closures: [],
    settings: {},
  };
  findSlots.mockResolvedValue({
    slots: [{ startTime: start, endTime: start + 3_600_000, resourceIds: ["room1"], resourceNames: ["Sala 1"], score: 1, reasons: [], reasonCodes: [] }],
    hasMore: false,
    reason: "ok",
    firstPossible: null,
  });
  render(
    <BookingSheet
      organizationId={"org1" as never}
      open
      onClose={() => undefined}
      onDone={onDone}
      onOpenAppointment={onOpenAppointment as never}
      who={{ contactId: "c1" as never, name: "Maria" }}
      reschedule={{ appointmentId: "a1" as never, serviceId: "svc1" as never, startTime: start - 86_400_000, resourceIds: ["room1"] }}
    />
  );
}

async function toReview() {
  await userEvent.click((await screen.findAllByRole("button", { name: /\d{2}:\d{2}/ }))[0]);
}

describe("BookingSheet em modo remarcação: aviso ao cliente (item 8)", () => {
  beforeEach(() => {
    findSlots.mockReset();
    reschedule().mockClear();
  });

  it("plano carregando: o confirmar espera", async () => {
    queries[PLAN] = undefined;
    setup();
    await toReview();
    expect(submitButton()).toBeDisabled();
  });

  it("caixa marcada manda notifyCustomer false à mutation", async () => {
    queries[PLAN] = { willNotify: true, channel: "WhatsApp" };
    setup();
    await toReview();
    expect(screen.getByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    await userEvent.click(submitButton());
    await waitFor(() => expect(reschedule()).toHaveBeenCalledTimes(1));
    expect(reschedule().mock.calls[0][0]).toMatchObject({ appointmentId: "a1", notifyCustomer: false });
  });

  it("caixa desmarcada não manda o campo", async () => {
    queries[PLAN] = { willNotify: true, channel: "WhatsApp" };
    setup();
    await toReview();
    await userEvent.click(submitButton());
    await waitFor(() => expect(reschedule()).toHaveBeenCalledTimes(1));
    expect(reschedule().mock.calls[0][0]).not.toHaveProperty("notifyCustomer");
  });

  it("recurso desligado: nenhuma linha e remarca como antes", async () => {
    queries[PLAN] = { willNotify: false, reason: "org_disabled" };
    setup();
    await toReview();
    expect(screen.queryByText(/O cliente/)).toBeNull();
    await userEvent.click(submitButton());
    await waitFor(() => expect(reschedule()).toHaveBeenCalledTimes(1));
    expect(reschedule().mock.calls[0][0]).not.toHaveProperty("notifyCustomer");
  });

  it("depois de remarcar, entrega o id do agendamento NOVO (o painel abre o novo) e o toast de desfazer dura 10 s", async () => {
    queries[PLAN] = { willNotify: false, reason: "org_disabled" };
    const onDone = vi.fn();
    setup(onDone);
    await toReview();
    await userEvent.click(submitButton());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalledWith({ appointmentIds: ["a1"], rescheduled: true, newAppointmentId: "new1" });
    expect(toast.success).toHaveBeenCalledWith("Horário remarcado", expect.objectContaining({ duration: 10_000 }));
  });

  it("desfazer a remarcação: 'Remarcação desfeita' e abre o horário ORIGINAL restaurado", async () => {
    queries[PLAN] = { willNotify: false, reason: "org_disabled" };
    mutations["schedulingMutations:undoBooking"] = vi.fn().mockResolvedValue({ undoneIds: ["new1"], restoredIds: ["a1"] });
    const onOpenAppointment = vi.fn();
    setup(undefined, onOpenAppointment);
    const slotsResult = await findSlots();
    findSlots.mockImplementation(async (ref: never) => {
      const name = getFunctionName(ref);
      return name.endsWith("getUndoNoticeState") ? {} : name.endsWith("listForAppointment") ? [] : slotsResult;
    });
    await toReview();
    await userEvent.click(submitButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Horário remarcado", expect.anything()));
    const opts = [...toast.success.mock.calls].reverse().find((c) => c[0] === "Horário remarcado")![1];
    await opts.action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Remarcação desfeita"));
    expect(onOpenAppointment).toHaveBeenCalledWith("a1");
  });
});
