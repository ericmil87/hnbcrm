import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { AdminTrialsView, type AdminTrialRow } from "./AdminTrialsPage";
import { ExtendTrialModal, type ExtendTarget } from "./ExtendTrialModal";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const inRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);
const noop = () => undefined;

const row = (over: Partial<AdminTrialRow> = {}): AdminTrialRow => ({
  _id: "o1" as AdminTrialRow["_id"],
  name: "Acme",
  status: "trial",
  plan: "profissional",
  createdAt: NOW - 5 * DAY,
  createdDay: "2026-12-05",
  trialEnd: NOW + 2 * DAY,
  daysLeft: 2,
  everPaid: false,
  activated: true,
  activatedAt: NOW - DAY,
  connectedChannels: 2,
  memberCount: 3,
  memberCountCapped: false,
  lastActiveDay: "2026-12-09",
  extensionCount: 1,
  extensionDays: 7,
  extensionRemainingDays: 53,
  canExtend: true,
  quiet: false,
  owner: { name: "Bia", email: "bia@acme.com" },
  ...over,
} as AdminTrialRow);

const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, bucket: "active" as const, onBucketChange: noop, now: NOW, onExtend: noop };

describe("AdminTrialsView", () => {
  it("offers the five buckets from the contract and reports the choice", async () => {
    const onBucketChange = vi.fn();
    inRouter(<AdminTrialsView {...base} rows={[]} desktop={false} onBucketChange={onBucketChange} />);
    const group = screen.getByRole("radiogroup", { name: "Situação" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Em teste", "Acabando (7 dias)", "Vencidos sem converter", "Atrasados", "Cancelados"]);
    await userEvent.setup().click(within(group).getByRole("radio", { name: "Atrasados" }));
    expect(onBucketChange).toHaveBeenCalledWith("past_due");
  });

  it("loading and a useful empty state per bucket", () => {
    const { rerender } = inRouter(<AdminTrialsView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <AdminTrialsView {...base} bucket="expiring" rows={[]} desktop={false} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Nenhum teste acabando nos próximos 7 dias")).toBeInTheDocument();
  });

  it("card: link to the company, days left with text, activation, channels and extensions", () => {
    inRouter(<AdminTrialsView {...base} rows={[row()]} desktop={false} />);
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(screen.getByText("Faltam 2 dias")).toBeInTheDocument(); // urgent: text, not only color
    expect(screen.getByText("12/12/2026")).toBeInTheDocument();
    expect(screen.getByText("Ativada")).toBeInTheDocument();
    expect(screen.getByText(/2 canais · 3 membros · atividade ontem/)).toBeInTheDocument();
    expect(screen.getByText(/Extensões: 1 \(7 dias\)/)).toBeInTheDocument();
    expect(screen.getByText("Bia · bia@acme.com")).toBeInTheDocument();
  });

  it("expired trial reads 'Venceu há N dias'; not-activated and never-seen are said plainly", () => {
    inRouter(
      <AdminTrialsView
        {...base}
        bucket="expired"
        rows={[row({ status: "read_only", trialEnd: NOW - 3 * DAY, activated: false, lastActiveDay: null, extensionCount: 0, extensionDays: 0 })]}
        desktop={false}
      />,
    );
    expect(screen.getByText("Venceu há 3 dias")).toBeInTheDocument();
    expect(screen.getByText("Não ativada")).toBeInTheDocument();
    expect(screen.getByText("sem registro")).toBeInTheDocument(); // dash with a screen reader text
    expect(screen.getByText("nenhuma")).toBeInTheDocument();
    expect(screen.queryByText(/Sem registro|Nenhuma/)).not.toBeInTheDocument();
  });

  it("paid-then-read-only is not a trial: no days label and no extend button when the backend says so", () => {
    inRouter(<AdminTrialsView {...base} bucket="expired" rows={[row({ status: "read_only", everPaid: true, canExtend: false })]} desktop={false} />);
    expect(screen.getByText("Leitura de quem já pagou")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Estender/ })).not.toBeInTheDocument();
  });

  it("extend button only where allowed and hands over what the dialog needs", async () => {
    const onExtend = vi.fn();
    inRouter(<AdminTrialsView {...base} onExtend={onExtend} rows={[row(), row({ _id: "o2" as AdminTrialRow["_id"], name: "Beta", canExtend: false })]} desktop={false} />);
    const buttons = screen.getAllByRole("button", { name: "Estender teste: Acme" });
    expect(buttons).toHaveLength(1);
    await userEvent.setup().click(buttons[0]);
    expect(onExtend).toHaveBeenCalledWith({ organizationId: "o1", name: "Acme", trialEnd: NOW + 2 * DAY, extensionRemainingDays: 53, extensionCount: 1, reopening: false });
  });

  it("an expired row marks the extension as reopening", async () => {
    const onExtend = vi.fn();
    inRouter(<AdminTrialsView {...base} bucket="expired" onExtend={onExtend} rows={[row({ status: "read_only", trialEnd: NOW - DAY })]} desktop={false} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Estender teste: Acme" }));
    expect(onExtend.mock.calls[0][0].reopening).toBe(true);
  });

  it("desktop table: trial end on one line, compact extend action, dashes instead of filler", async () => {
    const onExtend = vi.fn();
    inRouter(<AdminTrialsView {...base} onExtend={onExtend} rows={[row(), row({ _id: "o2" as AdminTrialRow["_id"], name: "Beta", lastActiveDay: null, extensionCount: 0, extensionDays: 0, owner: { name: "b@x.com", email: "b@x.com" } })]} desktop />);
    const table = screen.getByRole("table", { name: "Em teste" });
    for (const h of ["Empresa", "Plano", "Fim do teste", "Ativação", "Canais", "Membros", "Atividade", "Extensões", "Ações"]) {
      expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    }
    expect(within(table).getAllByText("Faltam 2 dias")).toHaveLength(2);
    expect(within(table).getAllByText("12/12/2026")).toHaveLength(2);
    expect(within(table).getByText("1 (7 dias)")).toBeInTheDocument();
    expect(within(table).getByText("Sem registro")).toBeInTheDocument();
    expect(within(table).getByText("Nenhuma")).toBeInTheDocument();
    expect(within(table).getAllByText("b@x.com")).toHaveLength(1); // owner e-mail not repeated
    await userEvent.setup().click(within(table).getByRole("button", { name: "Estender teste: Beta" }));
    expect(onExtend).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "o2", name: "Beta" }));
  });

  it("non-trial buckets show the billing status instead of the trial end", () => {
    inRouter(<AdminTrialsView {...base} bucket="past_due" rows={[row({ status: "past_due", trialEnd: null })]} desktop={false} />);
    expect(screen.getByText("Pagamento pendente")).toBeInTheDocument();
  });
});

const target: ExtendTarget = { organizationId: "o1" as ExtendTarget["organizationId"], name: "Acme", trialEnd: NOW + 2 * DAY, extensionRemainingDays: 53, extensionCount: 1, reopening: false };

function renderModal(over: Partial<Parameters<typeof ExtendTrialModal>[0]> = {}) {
  const onConfirm = vi.fn().mockResolvedValue({ newEnd: NOW + 9 * DAY, reopened: false });
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(<ExtendTrialModal target={target} now={NOW} onClose={onClose} onConfirm={onConfirm} onDone={onDone} {...over} />);
  return { onConfirm, onClose, onDone };
}

describe("ExtendTrialModal", () => {
  it("shows current end, computed new end and the remaining cap", () => {
    renderModal();
    const dialog = screen.getByRole("dialog", { name: "Estender teste" });
    expect(within(dialog).getByText("12/12/2026")).toBeInTheDocument();
    expect(within(dialog).getByText("19/12/2026")).toBeInTheDocument(); // default 7 days: 12/12 + 7
    expect(within(dialog).getByText(/53 dias de um limite de 60/)).toBeInTheDocument();
    expect(within(dialog).getByText(/O cliente não vê/)).toBeInTheDocument();
  });

  it("recomputes the new end when another option is picked", async () => {
    renderModal();
    await userEvent.setup().click(screen.getByRole("radio", { name: /30 dias/ }));
    expect(screen.getByText("11/01/2027")).toBeInTheDocument();
  });

  it("options above the remaining cap are disabled", () => {
    renderModal({ target: { ...target, extensionRemainingDays: 10 } });
    expect(screen.getByRole("radio", { name: /14 dias/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /30 dias/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /7 dias/ })).toBeEnabled();
  });

  it("requires a reason and does not call the mutation without it", async () => {
    const { onConfirm } = renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Estender em 7 dias/ }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText(/Informe o motivo/)).toBeInTheDocument();
  });

  it("sends days and the trimmed reason, then reports and closes", async () => {
    const { onConfirm, onClose, onDone } = renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /14 dias/ }));
    await user.type(screen.getByLabelText(/Motivo/), "  pediu mais tempo  ");
    await user.click(screen.getByRole("button", { name: /Estender em 14 dias/ }));
    expect(onConfirm).toHaveBeenCalledWith({ days: 14, reason: "pediu mais tempo", expectedCount: 1 });
    expect(onDone).toHaveBeenCalledWith({ newEnd: NOW + 9 * DAY, reopened: false }, target);
    expect(onClose).toHaveBeenCalled();
  });

  it("is disabled while pending: a double click calls the mutation once", async () => {
    let resolve: (v: { newEnd: number; reopened: boolean }) => void = noop;
    const onConfirm = vi.fn(() => new Promise<{ newEnd: number; reopened: boolean }>((r) => (resolve = r)));
    renderModal({ onConfirm });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Motivo/), "cliente pediu");
    const button = screen.getByRole("button", { name: /Estender em 7 dias/ });
    await user.dblClick(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Estender em 7 dias/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    resolve({ newEnd: NOW, reopened: false });
  });

  it("shows the server message as it came and lets the admin try again", async () => {
    const { ConvexError } = await import("convex/values");
    const onConfirm = vi.fn().mockRejectedValue(new ConvexError("Limite de 60 dias de prorrogação por organização: já foram concedidos 58, restam 2."));
    const { onClose } = renderModal({ onConfirm });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Motivo/), "cliente pediu");
    await user.click(screen.getByRole("button", { name: /Estender em 7 dias/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Limite de 60 dias de prorrogação por organização: já foram concedidos 58, restam 2.");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Estender em 7 dias/ })).toBeEnabled();
  });

  it("warns that campaigns stay paused when an expired trial is reopened", () => {
    renderModal({ target: { ...target, reopening: true, trialEnd: NOW - 2 * DAY } });
    expect(screen.getByRole("note")).toHaveTextContent(/franquia de atendimentos da IA do teste recomeça do zero.*continuam pausadas/);
    expect(screen.getByText("17/12/2026")).toBeInTheDocument(); // from now, not from the old end
  });

  it("no warning for a running trial", () => {
    renderModal();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});

describe("ExtendTrialModal: another extension while the dialog is open", () => {
  const liveTarget: ExtendTarget = { ...target, extensionCount: 2, extensionRemainingDays: 23, trialEnd: NOW + 32 * DAY };

  it("warns, blocks the send and keeps the count the admin saw until the admin acknowledges", async () => {
    const onConfirm = vi.fn().mockResolvedValue({ newEnd: NOW, reopened: false });
    const onRefresh = vi.fn();
    const { rerender } = render(<ExtendTrialModal target={target} live={target} onRefresh={onRefresh} now={NOW} onClose={noop} onConfirm={onConfirm} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Motivo/), "cliente pediu");
    // B extends from another screen: the live row says 2, the snapshot still says 1
    rerender(<ExtendTrialModal target={target} live={liveTarget} onRefresh={onRefresh} now={NOW} onClose={noop} onConfirm={onConfirm} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Outra prorrogação foi concedida agora. Total: 2.");
    expect(screen.getByRole("button", { name: /Estender em 7 dias/ })).toBeDisabled();
    expect(screen.getByText(/Prorrogações até agora/).textContent).toContain("2");
    await user.click(screen.getByRole("button", { name: "Atualizar e continuar" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    // the page replaced the snapshot with the live data: warning gone, new cap, typed reason kept
    rerender(<ExtendTrialModal target={liveTarget} live={liveTarget} onRefresh={onRefresh} now={NOW} onClose={noop} onConfirm={onConfirm} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(/23 dias de um limite de 60/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /30 dias/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /7 dias/ })).toBeChecked(); // fell back to a valid option
    expect(screen.getByLabelText(/Motivo/)).toHaveValue("cliente pediu");
    await user.click(screen.getByRole("button", { name: /Estender em 7 dias/ }));
    expect(onConfirm).toHaveBeenCalledWith({ days: 7, reason: "cliente pediu", expectedCount: 2 });
  });

  it("sends the count frozen at open even if the live data is the same row without changes", async () => {
    const onConfirm = vi.fn().mockResolvedValue({ newEnd: NOW, reopened: false });
    render(<ExtendTrialModal target={target} live={target} onRefresh={noop} now={NOW} onClose={noop} onConfirm={onConfirm} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Motivo/), "cliente pediu");
    await user.click(screen.getByRole("button", { name: /Estender em 7 dias/ }));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ expectedCount: 1 }));
  });

  it("a row that left the list (live = null) does not close the dialog nor warn", () => {
    render(<ExtendTrialModal target={target} live={null} onRefresh={noop} now={NOW} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Estender teste" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Esc and the backdrop do not close the dialog while the mutation is pending", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn(() => new Promise<{ newEnd: number; reopened: boolean }>(() => undefined));
    render(<ExtendTrialModal target={target} onClose={onClose} now={NOW} onConfirm={onConfirm} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Motivo/), "cliente pediu");
    await user.click(screen.getByRole("button", { name: /Estender em 7 dias/ }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Esc closes when nothing is pending", async () => {
    const onClose = vi.fn();
    render(<ExtendTrialModal target={target} onClose={onClose} now={NOW} onConfirm={vi.fn()} />);
    await userEvent.setup().keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});
