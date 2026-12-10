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

import { ConflictResolverSheet } from "./ConflictResolverSheet";
import { appt, NOW } from "./agendaViews.fixtures";

const PLAN = "schedulingCustomerNotices:getCustomerNoticePlan";
const resolve = () => (mutations["schedulingExceptions:resolveConflict"] ??= vi.fn().mockResolvedValue(null));
const a = appt(["sala1"], NOW + 3_600_000, NOW + 7_200_000, { contactName: "Maria" });

function setup() {
  render(
    <ConflictResolverSheet
      organizationId={"org1" as never}
      conflict={{ _id: "cf1", appointment: a as never, kind: "resource_closed", suggestions: [{ startTime: NOW + 86_400_000, resourceIds: ["sala2"] }] }}
      resources={[
        { _id: "sala1", kind: "room", name: "Sala 1" },
        { _id: "sala2", kind: "room", name: "Sala 2" },
      ]}
      tz="America/Sao_Paulo"
      onClose={() => undefined}
      onReschedule={() => undefined}
    />
  );
}
const suggestion = () => screen.getByRole("button", { name: /em Sala 2/ });

describe("ConflictResolverSheet: aviso ao cliente (item 8)", () => {
  beforeEach(() => {
    query.mockReset();
    resolve().mockClear();
  });

  it("horário sugerido que avisaria: confirma com a linha; caixa marcada chega ao resolveConflict", async () => {
    queries[PLAN] = { willNotify: true, channel: "WhatsApp" };
    query.mockResolvedValue({ willNotify: true, channel: "WhatsApp" });
    setup();
    await userEvent.click(suggestion());
    expect(await screen.findByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    expect(resolve()).not.toHaveBeenCalled();
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Mudar para este horário?" })).getByRole("button", { name: "Mudar horário" }));
    await waitFor(() => expect(resolve()).toHaveBeenCalledTimes(1));
    expect(resolve().mock.calls[0][0]).toMatchObject({ conflictId: "cf1", action: { type: "reschedule" }, notifyCustomer: false });
  });

  it("horário sugerido sem aviso (recurso desligado): 1 toque, sem notifyCustomer", async () => {
    queries[PLAN] = { willNotify: false, reason: "org_disabled" };
    query.mockResolvedValue({ willNotify: false, reason: "org_disabled" });
    setup();
    await userEvent.click(suggestion());
    await waitFor(() => expect(resolve()).toHaveBeenCalledTimes(1));
    expect(resolve().mock.calls[0][0]).not.toHaveProperty("notifyCustomer");
  });

  it("cancelar o conflito: linha do aviso e caixa marcada chegam ao resolveConflict", async () => {
    queries[PLAN] = { willNotify: true, channel: "WhatsApp" };
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(screen.getByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    await userEvent.click(screen.getByRole("button", { name: "Cancelar o horário" }));
    await waitFor(() => expect(resolve()).toHaveBeenCalledTimes(1));
    expect(resolve().mock.calls[0][0]).toMatchObject({ action: { type: "cancel" }, notifyCustomer: false });
  });
});
