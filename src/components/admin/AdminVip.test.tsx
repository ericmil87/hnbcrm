import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { ConvexError } from "convex/values";
import { VipModal, type VipTarget } from "./VipModal";
import { AdminOnlineView } from "./AdminOnlinePage";
import { AdminOrganizationsView, orgRowVipTarget, type AdminOrgRow } from "./AdminOrganizationsPage";
import { AdminOrganizationDetailView, orgVipTarget, type AdminOrgDetail } from "./AdminOrganizationDetailPage";
import { AdminUsersView } from "./AdminUsersPage";
import { AdminPaymentsView } from "./AdminPaymentsPage";
import { AdminTrialsView } from "./AdminTrialsPage";
import type { LiveSubscriptionInfo } from "@/lib/adminVip";

const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const noop = () => undefined;
const inRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

const live: LiveSubscriptionInfo = {
  billingStatus: "active",
  plan: "escala",
  billingCycle: "monthly",
  chargeCents: 19900,
  paymentMethod: "card",
  currentPeriodEnd: Date.UTC(2027, 0, 10),
  cancelAt: null,
  hasPendingPayment: false,
};

const setTarget = (over: Partial<VipTarget> = {}): VipTarget => ({
  organizationId: "o1" as VipTarget["organizationId"],
  name: "Acme",
  action: "set",
  quiet: false,
  liveSubscription: false,
  live: null,
  ...over,
});

const raceError = () => new ConvexError({ code: "live_subscription", message: "server", live: { ...live }, manualStep: "x" });

describe("VipModal: Tornar VIP", () => {
  it("requires a reason, then calls setVip without the acknowledgement", async () => {
    const onSet = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<VipModal target={setTarget()} onClose={onClose} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    expect(onSet).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Informe o motivo/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Motivo/), "Parceiro da casa");
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith(expect.objectContaining({ name: "Acme" }), { reason: "Parceiro da casa", acknowledgeLiveSubscription: false }));
    expect(onClose).toHaveBeenCalled();
  });

  it("known live subscription: warning up front, the button stays disabled until the explicit acceptance", async () => {
    const onSet = vi.fn().mockResolvedValue(undefined);
    render(<VipModal target={setTarget({ liveSubscription: true, live })} onClose={noop} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/continua cobrando o cliente até você cancelá-la no Asaas, à mão/);
    expect(within(dialog).getByText(/199,00/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    const confirm = within(dialog).getByRole("button", { name: "Tornar VIP" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(onSet).toHaveBeenCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: true }));
  });

  it("race: live_subscription from the server reopens the same warning and the second call carries the acknowledgement", async () => {
    const onSet = vi.fn().mockRejectedValueOnce(raceError()).mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(<VipModal target={setTarget()} onClose={onClose} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/cancelá-la no Asaas/);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSet).toHaveBeenLastCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: false });
    const confirm = within(dialog).getByRole("button", { name: "Tornar VIP" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(confirm);
    await waitFor(() => expect(onSet).toHaveBeenLastCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: true }));
    expect(onSet).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("maps already_vip to a friendly message and stops offering the confirm button", async () => {
    const onSet = vi.fn().mockRejectedValue(new ConvexError({ code: "already_vip", message: "english" }));
    render(<VipModal target={setTarget()} onClose={noop} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    expect(await within(dialog).findByText(/já é VIP/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Tornar VIP" })).toBeDisabled();
    expect(within(dialog).queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument(); // "Cancelar" became "Fechar"
  });

  it("does not close while the mutation is pending (Esc and Cancelar do nothing)", async () => {
    let finish: () => void = noop;
    const onSet = vi.fn().mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const onClose = vi.fn();
    render(<VipModal target={setTarget()} onClose={onClose} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "Cancelar" })).toBeDisabled();
    finish();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("VipModal: Retirar VIP", () => {
  it("asks plan, trial days (3/7/14/30) and a reason", async () => {
    const onUnset = vi.fn().mockResolvedValue(undefined);
    render(<VipModal target={setTarget({ action: "unset", quiet: true })} onClose={noop} onSet={vi.fn()} onUnset={onUnset} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "Retirar VIP" });
    const days = within(dialog).getByLabelText("Duração do teste");
    expect(within(days).getAllByRole("option").map((o) => o.textContent)).toEqual(["3 dias", "7 dias", "14 dias", "30 dias"]);
    await user.selectOptions(within(dialog).getByLabelText("Plano do teste"), "escala");
    await user.selectOptions(days, "30");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Virou cliente");
    await user.click(within(dialog).getByRole("button", { name: "Retirar VIP" }));
    await waitFor(() => expect(onUnset).toHaveBeenCalledWith(expect.anything(), { reason: "Virou cliente", plan: "escala", trialDays: 30 }));
  });

  it("maps bad_days / not_vip to PT-BR", async () => {
    const onUnset = vi.fn().mockRejectedValue(new ConvexError({ code: "not_vip", message: "english" }));
    render(<VipModal target={setTarget({ action: "unset", quiet: true })} onClose={noop} onSet={vi.fn()} onUnset={onUnset} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Virou cliente");
    await user.click(within(dialog).getByRole("button", { name: "Retirar VIP" }));
    expect(await within(dialog).findByText(/não está mais no VIP/)).toBeInTheDocument();
  });

  it("a plain legacy account is 'started' as a trial, not 'retired' from a VIP it never was", () => {
    render(<VipModal target={setTarget({ action: "unset", quiet: false })} onClose={noop} onSet={vi.fn()} onUnset={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Iniciar teste" })).toBeInTheDocument();
  });
});

const orgRow = (over: Partial<AdminOrgRow> = {}): AdminOrgRow => ({
  _id: "o1" as AdminOrgRow["_id"],
  name: "Acme",
  slug: "acme",
  createdAt: Date.UTC(2026, 10, 1, 12),
  status: "trial",
  plan: "profissional",
  trialEndsAt: null,
  activatedAt: null,
  quiet: false,
  vip: false,
  canSetVip: true,
  canUnsetVip: false,
  liveSubscription: false,
  memberCount: 1,
  memberCountCapped: false,
  owner: null,
  lastActivityAt: null,
  ...over,
});
const orgBase = { pageStatus: "Exhausted" as const, onLoadMore: noop, controls: { show: "todos", sort: "newest", search: "" } as const, onControlsChange: noop, now: NOW };

describe("Empresas: VIP row action and badges", () => {
  it("each row offers the action the server allows and opens the dialog with a snapshot", async () => {
    const onVip = vi.fn();
    inRouter(
      <AdminOrganizationsView
        {...orgBase}
        desktop={false}
        onVip={onVip}
        rows={[
          orgRow(),
          orgRow({ _id: "o2" as AdminOrgRow["_id"], name: "Vip Ltda", status: "legacy", plan: null, quiet: true, vip: true, canSetVip: false, canUnsetVip: true }),
          orgRow({ _id: "o3" as AdminOrgRow["_id"], name: "Velha SA", status: "legacy", plan: null, quiet: false, vip: true, canSetVip: false, canUnsetVip: true }),
        ]}
      />,
    );
    const user = userEvent.setup();
    const list = screen.getByRole("list");
    expect(within(list).getAllByText("VIP")).toHaveLength(1); // only the marked one
    expect(within(list).getAllByText("Legado")).toHaveLength(1); // plain legacy, once (the badge replaces the status badge)
    await user.click(screen.getByRole("button", { name: /Tornar VIP: Acme/ }));
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: "o1", action: "set" }));
    await user.click(screen.getByRole("button", { name: /Retirar VIP: Vip Ltda/ }));
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: "o2", action: "unset", quiet: true }));
    expect(screen.getByRole("button", { name: /Iniciar teste \(sair do legado\): Velha SA/ })).toBeInTheDocument();
  });

  it("reminds that an account still billing (live subscription, not VIP) has the manual Asaas step", () => {
    inRouter(<AdminOrganizationsView {...orgBase} desktop rows={[orgRow({ liveSubscription: true })]} onVip={noop} />);
    expect(screen.getByText("Cobrança ativa")).toBeInTheDocument();
  });

  it("no action without a server verdict; none without onVip", () => {
    expect(orgRowVipTarget(orgRow({ canSetVip: false, canUnsetVip: false }))).toBeNull();
    inRouter(<AdminOrganizationsView {...orgBase} desktop={false} rows={[orgRow()]} />);
    expect(screen.queryByRole("button", { name: /VIP/ })).not.toBeInTheDocument();
  });

  it("a search disables the cut and the sort and says why; the controls fit a phone (no table scroll wrapper)", () => {
    inRouter(<AdminOrganizationsView {...orgBase} desktop={false} controls={{ show: "todos", sort: "newest", search: "clinica" }} rows={[orgRow()]} />);
    expect(screen.getByLabelText("Mostrar")).toBeDisabled();
    expect(screen.getByLabelText("Ordenar por")).toBeDisabled();
    expect(screen.getByText(/desliga o filtro e a ordem/)).toBeInTheDocument();
  });

  it("a cut disables 'Atividade recente'", () => {
    inRouter(<AdminOrganizationsView {...orgBase} desktop={false} controls={{ show: "vip", sort: "newest", search: "" }} rows={[orgRow()]} />);
    expect(within(screen.getByLabelText("Ordenar por")).getByRole("option", { name: "Atividade recente" })).toBeDisabled();
  });

  it("picking a cut while sorting by activity resets the sort", async () => {
    const onControlsChange = vi.fn();
    inRouter(<AdminOrganizationsView {...orgBase} desktop={false} controls={{ show: "todos", sort: "activity", search: "" }} onControlsChange={onControlsChange} rows={[orgRow()]} />);
    await userEvent.setup().selectOptions(screen.getByLabelText("Mostrar"), "vip");
    expect(onControlsChange).toHaveBeenCalledWith({ show: "vip", sort: "newest", search: "" });
  });
});

const detail = (over: Partial<AdminOrgDetail["billing"]> = {}): AdminOrgDetail => ({
  _id: "o1" as AdminOrgDetail["_id"],
  name: "Acme",
  slug: "acme",
  createdAt: Date.UTC(2026, 10, 1),
  timezone: "America/Sao_Paulo",
  demoMode: false,
  billing: {
    status: "active", plan: "escala", trialEndsAt: null, periodStart: null, extraChannels: 0, units: 1, groupsAddon: false, quiet: false,
    vip: false, canSetVip: true, canUnsetVip: false, liveSubscription: false, liveSubscriptionInfo: null,
    priceLockKind: null, trialEnd: null, trialExtensions: null, canExtend: false, extensionCount: 0, extensionRemainingDays: 60, ...over,
  },
  activatedAt: null,
  lastActiveDay: null,
  subscription: null,
  members: [],
  membersCapped: false,
  invoices: [],
  usage: [],
  channelCount: 0,
  onboarding: { wizardCompletedAt: null, wizardVersion: null, industry: null },
});
const activity = { rows: [], status: "Exhausted" as const, onLoadMore: noop };

describe("Detalhe da empresa: VIP", () => {
  it("shows 'Tornar VIP' for a normal org and passes the live-subscription data to the dialog", async () => {
    const onVip = vi.fn();
    const org = detail({ liveSubscription: true, liveSubscriptionInfo: live });
    inRouter(<AdminOrganizationDetailView org={org} now={NOW} activity={activity} onVip={onVip} />);
    expect(screen.getByText(/continua cobrando o cliente até você cancelá-la/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Tornar VIP" }));
    expect(onVip).toHaveBeenCalledWith(expect.objectContaining({ action: "set", liveSubscription: true, live }));
  });

  it("marked VIP: 'VIP' badge, 'Retirar VIP' action; plain legacy: 'Legado' badge and the start-trial action", () => {
    const marked = detail({ status: "legacy", plan: null, quiet: true, vip: true, canSetVip: false, canUnsetVip: true });
    const { unmount } = inRouter(<AdminOrganizationDetailView org={marked} now={NOW} activity={activity} onVip={noop} />);
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toHaveTextContent("VIP");
    expect(screen.getByRole("button", { name: "Retirar VIP" })).toBeInTheDocument();
    expect(orgVipTarget(marked)).toMatchObject({ action: "unset", quiet: true });
    unmount();
    const plain = detail({ status: "legacy", plan: null, quiet: false, vip: true, canSetVip: false, canUnsetVip: true });
    inRouter(<AdminOrganizationDetailView org={plain} now={NOW} activity={activity} onVip={noop} />);
    expect(screen.getAllByText("Legado").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Retirar VIP" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Iniciar teste/ })).toBeInTheDocument();
  });

  it("renders the admin action history and loads more", async () => {
    const onLoadMore = vi.fn();
    inRouter(
      <AdminOrganizationDetailView
        org={detail()}
        now={NOW}
        activity={activity}
        adminActions={{
          rows: [{ _id: "a1", action: "vip.set", summary: "Marcada como VIP: parceiro", details: null, createdAt: NOW - 3_600_000, actorName: "Eric" }],
          status: "CanLoadMore",
          onLoadMore,
        }}
      />,
    );
    const section = screen.getByRole("region", { name: "Ações da plataforma" });
    expect(within(section).getByText("Conta marcada como VIP")).toBeInTheDocument();
    expect(within(section).getByText("Marcada como VIP: parceiro")).toBeInTheDocument();
    expect(within(section).getByText("Eric")).toBeInTheDocument();
    await userEvent.setup().click(within(section).getByRole("button", { name: "Carregar mais" }));
    expect(onLoadMore).toHaveBeenCalled();
  });
});

describe("Online: Estiveram online", () => {
  const recentRows = [
    { userId: "u9", name: "Caio", email: "caio@x.com", organizationId: "o1", organizationName: "Acme", area: "pipeline", lastSeenAt: NOW - 5 * 3_600_000 },
  ];
  const recent = (over = {}) => ({ window: "24h" as const, onWindowChange: noop, rows: recentRows, status: "Exhausted" as const, onLoadMore: noop, ...over });

  it("keeps 'Online agora' and lists who was seen, with relative and absolute time", () => {
    render(<AdminOnlineView rows={[]} now={NOW} recent={recent()} />);
    expect(screen.getByText("Ninguém online")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "Estiveram online" });
    expect(within(section).getByText("Caio")).toBeInTheDocument();
    expect(within(section).getByText("visto há 5h")).toBeInTheDocument();
    expect(within(section).getByText("10/12/2026 07:00")).toBeInTheDocument();
  });

  it("offers 24 horas, 7 dias and 30 dias and reports the choice", async () => {
    const onWindowChange = vi.fn();
    render(<AdminOnlineView rows={[]} now={NOW} recent={recent({ onWindowChange })} />);
    const group = screen.getByRole("radiogroup", { name: "Período" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["24 horas", "7 dias", "30 dias"]);
    await userEvent.setup().click(within(group).getByRole("radio", { name: "7 dias" }));
    expect(onWindowChange).toHaveBeenCalledWith("7d");
  });

  it("loading, empty (with the retention note) and 'Carregar mais'", async () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(<AdminOnlineView rows={[]} now={NOW} recent={recent({ rows: undefined, status: "LoadingFirstPage" })} />);
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    rerender(<AdminOnlineView rows={[]} now={NOW} recent={recent({ rows: [] })} />);
    expect(screen.getByText("Ninguém no período")).toBeInTheDocument();
    expect(screen.getByText(/desde que o registro de presença entrou no ar/)).toBeInTheDocument();
    rerender(<AdminOnlineView rows={[]} now={NOW} recent={recent({ status: "CanLoadMore", onLoadMore })} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(onLoadMore).toHaveBeenCalled();
  });
});

describe("Usuários, Pagamentos, Testes: controls", () => {
  it("users: search disables the sort and explains the single page", () => {
    inRouter(<AdminUsersView rows={[]} pageStatus="Exhausted" onLoadMore={noop} controls={{ sort: "newest", search: "ana" }} onControlsChange={noop} now={NOW} desktop={false} />);
    expect(screen.getByLabelText("Ordenar por")).toBeDisabled();
    expect(screen.getByText(/sem "Carregar mais"/)).toBeInTheDocument();
    expect(screen.getByText("Nenhum usuário encontrado")).toBeInTheDocument();
  });

  it("users: 'Visto por último' carries its hint", () => {
    inRouter(<AdminUsersView rows={[]} pageStatus="Exhausted" onLoadMore={noop} controls={{ sort: "last_seen", search: "" }} onControlsChange={noop} now={NOW} desktop={false} />);
    expect(screen.getByText(/só quem já tem presença registrada/)).toBeInTheDocument();
  });

  it("payments: sorting by payment date is impossible without a status, and the method is off once chosen", async () => {
    const onControlsChange = vi.fn();
    const props = { rows: [], pageStatus: "Exhausted" as const, onLoadMore: noop, failures: [], now: NOW, desktop: false, onControlsChange };
    const { rerender } = inRouter(<AdminPaymentsView {...props} controls={{ status: "todos", method: "todos", sort: "created" }} />);
    expect(within(screen.getByLabelText("Ordenar por")).getByRole("option", { name: "Data do pagamento" })).toBeDisabled();
    await userEvent.setup().selectOptions(screen.getByLabelText("Forma de pagamento"), "pix");
    expect(onControlsChange).toHaveBeenCalledWith({ status: "todos", method: "pix", sort: "created" });
    rerender(<MemoryRouter><AdminPaymentsView {...props} controls={{ status: "paid", method: "todos", sort: "paid" }} /></MemoryRouter>);
    expect(screen.getByLabelText("Forma de pagamento")).toBeDisabled();
  });

  it("payments: returning the status to 'Todos' drops a payment-date sort in the same change", async () => {
    const onControlsChange = vi.fn();
    inRouter(
      <AdminPaymentsView rows={[]} pageStatus="Exhausted" onLoadMore={noop} failures={[]} now={NOW} desktop={false} onControlsChange={onControlsChange} controls={{ status: "paid", method: "todos", sort: "paid" }} />,
    );
    await userEvent.setup().selectOptions(screen.getByLabelText("Status"), "todos");
    expect(onControlsChange).toHaveBeenCalledWith({ status: "todos", method: "todos", sort: "created" });
  });

  it("trials: sort selector reports the choice", async () => {
    const onSortChange = vi.fn();
    inRouter(<AdminTrialsView rows={[]} pageStatus="Exhausted" onLoadMore={noop} bucket="active" onBucketChange={noop} sort="default" onSortChange={onSortChange} now={NOW} desktop={false} onExtend={noop} />);
    await userEvent.setup().selectOptions(screen.getByLabelText("Ordenar por"), "end_asc");
    expect(onSortChange).toHaveBeenCalledWith("end_asc");
  });
});
