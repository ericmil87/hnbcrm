import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { ConvexError } from "convex/values";
import { VipModal, type VipTarget } from "./VipModal";
import { ProviderCancelModal } from "./ProviderCancelModal";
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
  hasPendingPayment: true,
  items: [
    { kind: "subscription", providerId: "sub_111aaa", plan: "escala", billingCycle: "monthly", valueCents: 19900, since: Date.UTC(2026, 5, 1) },
    { kind: "open_checkout", providerId: "chk_222bbb", plan: "empresa", billingCycle: "yearly", valueCents: 99000, since: null },
  ],
};

const setTarget = (over: Partial<VipTarget> = {}): VipTarget => ({
  organizationId: "o1" as VipTarget["organizationId"],
  name: "Acme",
  action: "set",
  vip: false,
  liveSubscription: false,
  live: null,
  ...over,
});

const raceError = () => new ConvexError({ code: "live_subscription", message: "server", live: JSON.parse(JSON.stringify(live)), manualSteps: ["a", "b"] });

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
    await waitFor(() => expect(onSet).toHaveBeenCalledWith(expect.objectContaining({ name: "Acme" }), { reason: "Parceiro da casa", acknowledgeLiveSubscription: false, acknowledgedItems: [] }));
    expect(onClose).toHaveBeenCalled();
  });

  it("known live subscription: warning up front, the button stays disabled until the explicit acceptance", async () => {
    const onSet = vi.fn().mockResolvedValue(undefined);
    render(<VipModal target={setTarget({ liveSubscription: true, live })} onClose={noop} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/continua cobrando o cliente até você cancelar cada item, à mão/);
    // every item is listed: kind, plan/cycle/value and the provider id in a monospace line
    const items = within(dialog).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("Assinatura recorrente")).toBeInTheDocument();
    expect(within(items[0]).getByText(/Escala · Mensal · R\$\s?199,00/)).toBeInTheDocument();
    expect(within(items[0]).getByText("sub_111aaa").tagName).toBe("CODE");
    expect(within(items[0]).getByRole("button", { name: /Copiar id/ })).toBeInTheDocument();
    expect(within(items[1]).getByText("Checkout de cartão em aberto")).toBeInTheDocument();
    expect(within(items[1]).getByText("chk_222bbb")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    const confirm = within(dialog).getByRole("button", { name: "Tornar VIP" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(onSet).toHaveBeenCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: true, acknowledgedItems: ["subscription:sub_111aaa", "open_checkout:chk_222bbb"] }));
  });

  it("race: live_subscription from the server reopens the same warning and the second call carries the acknowledgement", async () => {
    const onSet = vi.fn().mockRejectedValueOnce(raceError()).mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(<VipModal target={setTarget()} onClose={onClose} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/cancelar cada item, à mão/);
    expect(within(dialog).getByText("chk_222bbb")).toBeInTheDocument(); // items come from the error `live`
    expect(onClose).not.toHaveBeenCalled();
    expect(onSet).toHaveBeenLastCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: false, acknowledgedItems: [] });
    const confirm = within(dialog).getByRole("button", { name: "Tornar VIP" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(confirm);
    await waitFor(() => expect(onSet).toHaveBeenLastCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: true, acknowledgedItems: ["subscription:sub_111aaa", "open_checkout:chk_222bbb"] }));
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
    render(<VipModal target={setTarget({ action: "unset", vip: true })} onClose={noop} onSet={vi.fn()} onUnset={onUnset} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "Retirar VIP" });
    const days = within(dialog).getByLabelText("Duração do teste");
    expect(within(days).getAllByRole("option").map((o) => o.textContent)).toEqual(["3 dias", "7 dias", "14 dias", "30 dias"]);
    await user.selectOptions(within(dialog).getByLabelText("Plano do teste"), "escala");
    await user.selectOptions(days, "30");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Virou cliente");
    await user.click(within(dialog).getByRole("button", { name: "Retirar VIP" }));
    await waitFor(() => expect(onUnset).toHaveBeenCalledWith(expect.anything(), { reason: "Virou cliente", plan: "escala", trialDays: 30, acknowledgeLiveSubscription: false, acknowledgedItems: [] }));
  });

  it("maps not_legacy to PT-BR", async () => {
    const onUnset = vi.fn().mockRejectedValue(new ConvexError({ code: "not_legacy", message: "english" }));
    render(<VipModal target={setTarget({ action: "unset", vip: true })} onClose={noop} onSet={vi.fn()} onUnset={onUnset} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Virou cliente");
    await user.click(within(dialog).getByRole("button", { name: "Retirar VIP" }));
    expect(await within(dialog).findByText(/não está mais sem plano/)).toBeInTheDocument();
  });

  it("a plain legacy account is 'started' as a trial, not 'retired' from a VIP it never was", () => {
    render(<VipModal target={setTarget({ action: "unset", vip: false })} onClose={noop} onSet={vi.fn()} onUnset={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Iniciar teste" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Iniciar teste" })).toBeInTheDocument();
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
  legacyPlain: false,
  pendingProviderCancel: false,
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
  it("each row offers the actions the server allows: plain legacy gets both, marked VIP only 'Retirar VIP'", async () => {
    const onVip = vi.fn();
    inRouter(
      <AdminOrganizationsView
        {...orgBase}
        desktop={false}
        onVip={onVip}
        rows={[
          orgRow(),
          orgRow({ _id: "o2" as AdminOrgRow["_id"], name: "Vip Ltda", status: "legacy", plan: null, quiet: true, vip: true, canSetVip: false, canUnsetVip: true }),
          orgRow({ _id: "o3" as AdminOrgRow["_id"], name: "Velha SA", status: "legacy", plan: null, vip: false, legacyPlain: true, canSetVip: true, canUnsetVip: true }),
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
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: "o2", action: "unset", vip: true }));
    expect(screen.queryByRole("button", { name: /Tornar VIP: Vip Ltda/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Tornar VIP: Velha SA/ }));
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: "o3", action: "set", vip: false }));
    await user.click(screen.getByRole("button", { name: /Iniciar teste \(sair do legado\): Velha SA/ }));
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: "o3", action: "unset", vip: false }));
  });

  it("desktop: one kebab per row lists the allowed VIP actions; the chips of operational warnings stay visible", async () => {
    const onVip = vi.fn();
    inRouter(
      <AdminOrganizationsView
        {...orgBase}
        desktop
        onVip={onVip}
        rows={[
          orgRow({ liveSubscription: true }),
          orgRow({ _id: "o3" as AdminOrgRow["_id"], name: "Velha SA", status: "legacy", plan: null, legacyPlain: true, canSetVip: true, canUnsetVip: true, pendingProviderCancel: true }),
          orgRow({ _id: "o4" as AdminOrgRow["_id"], name: "Sem acao", canSetVip: false, canUnsetVip: false }),
        ]}
      />,
    );
    expect(screen.getByText("Cobrança ativa")).toBeInTheDocument();
    expect(screen.getByText("Falta cancelar no Asaas")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mais ações: Sem acao" })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Mais ações: Velha SA" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Tornar VIP", "Iniciar teste (sair do legado)"]);
    await user.click(screen.getByRole("menuitem", { name: "Tornar VIP" }));
    expect(onVip).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "o3", action: "set" }));
  });

  it("flags rows with a manual Asaas cancel still pending", () => {
    inRouter(<AdminOrganizationsView {...orgBase} desktop={false} rows={[orgRow({ status: "legacy", vip: true, quiet: true, canSetVip: false, canUnsetVip: true, pendingProviderCancel: true })]} />);
    expect(screen.getByText("Falta cancelar no Asaas")).toBeInTheDocument();
  });

  it("filter options: 'VIP' (vip) and 'Legado' (status legacy)", () => {
    inRouter(<AdminOrganizationsView {...orgBase} desktop={false} rows={[orgRow()]} />);
    const opts = within(screen.getByLabelText("Mostrar")).getAllByRole("option").map((o) => o.textContent);
    expect(opts).toContain("VIP");
    expect(opts).toContain("Legado");
  });

  it("reminds that an account still billing (live subscription, not VIP) has the manual Asaas step", () => {
    inRouter(<AdminOrganizationsView {...orgBase} desktop rows={[orgRow({ liveSubscription: true })]} onVip={noop} />);
    expect(screen.getByText("Cobrança ativa")).toBeInTheDocument();
  });

  it("no action without a server verdict; none without onVip", () => {
    expect(orgRowVipTarget(orgRow({ canSetVip: false, canUnsetVip: false }), "set")).toBeNull();
    expect(orgRowVipTarget(orgRow({ canSetVip: false, canUnsetVip: false }), "unset")).toBeNull();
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
    vip: false, legacyPlain: false, pendingProviderCancel: false, detachedByVipAt: null, itemsToCancel: [],
    canSetVip: true, canUnsetVip: false, liveSubscription: false, liveSubscriptionInfo: null,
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
  catalogRelease: { state: "default", moduleEnabled: false, canEnable: false, mode: "selected" },
});
const activity = { rows: [], status: "Exhausted" as const, onLoadMore: noop };

describe("Detalhe da empresa: VIP", () => {
  it("shows 'Tornar VIP' for a normal org and passes the live-subscription data to the dialog", async () => {
    const onVip = vi.fn();
    const org = detail({ liveSubscription: true, liveSubscriptionInfo: live });
    inRouter(<AdminOrganizationDetailView org={org} now={NOW} activity={activity} onVip={onVip} />);
    expect(screen.getByText(/continua cobrando o cliente até você cancelar cada item lá, à mão/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Tornar VIP" }));
    expect(onVip).toHaveBeenCalledWith(expect.objectContaining({ action: "set", liveSubscription: true, live }));
  });

  it("marked VIP: 'VIP' badge and only 'Retirar VIP'", () => {
    const marked = detail({ status: "legacy", plan: null, quiet: true, vip: true, canSetVip: false, canUnsetVip: true });
    inRouter(<AdminOrganizationDetailView org={marked} now={NOW} activity={activity} onVip={noop} />);
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toHaveTextContent("VIP");
    expect(screen.getByRole("button", { name: "Retirar VIP" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tornar VIP" })).not.toBeInTheDocument();
    expect(orgVipTarget(marked, "unset")).toMatchObject({ action: "unset", vip: true });
    expect(orgVipTarget(marked, "set")).toBeNull();
  });

  it("plain legacy: 'Legado' badge and BOTH 'Tornar VIP' and 'Iniciar teste (sair do legado)'", async () => {
    const onVip = vi.fn();
    const plain = detail({ status: "legacy", plan: null, quiet: false, vip: false, legacyPlain: true, canSetVip: true, canUnsetVip: true });
    inRouter(<AdminOrganizationDetailView org={plain} now={NOW} activity={activity} onVip={onVip} />);
    expect(screen.getAllByText("Legado").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Retirar VIP" })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Tornar VIP" }));
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ action: "set", vip: false }));
    await user.click(screen.getByRole("button", { name: "Iniciar teste (sair do legado)" }));
    expect(onVip).toHaveBeenLastCalledWith(expect.objectContaining({ action: "unset", vip: false }));
  });

  it("pending cancel: a persistent 'Falta cancelar no Asaas' card lists every item with copyable ids and 'Já cancelei'", async () => {
    const onProviderCancel = vi.fn();
    const org = detail({ status: "legacy", plan: null, quiet: true, vip: true, canSetVip: false, canUnsetVip: true, pendingProviderCancel: true, detachedByVipAt: Date.UTC(2026, 11, 8, 15), itemsToCancel: live.items });
    inRouter(<AdminOrganizationDetailView org={org} now={NOW} activity={activity} onVip={noop} onProviderCancel={onProviderCancel} />);
    const card = screen.getByRole("region", { name: "Falta cancelar no Asaas" });
    expect(within(card).getByText(/virou VIP em 08\/12\/2026/)).toBeInTheDocument();
    expect(within(card).getAllByRole("listitem")).toHaveLength(2);
    expect(within(card).getByText("sub_111aaa").tagName).toBe("CODE");
    expect(within(card).getByText("chk_222bbb")).toBeInTheDocument();
    await userEvent.setup().click(within(card).getByRole("button", { name: "Já cancelei" }));
    expect(onProviderCancel).toHaveBeenCalledWith({ organizationId: "o1", name: "Acme" });
  });

  it("no pending cancel: no card", () => {
    inRouter(<AdminOrganizationDetailView org={detail()} now={NOW} activity={activity} onVip={noop} />);
    expect(screen.queryByRole("region", { name: "Falta cancelar no Asaas" })).not.toBeInTheDocument();
  });

  it("renders the admin action history and loads more", async () => {
    const onLoadMore = vi.fn();
    inRouter(
      <AdminOrganizationDetailView
        org={detail()}
        now={NOW}
        activity={activity}
        adminActions={{
          rows: [{ _id: "a1", action: "vip.set", summary: "Marcada como VIP: parceiro", details: JSON.stringify({ liveItems: live.items, providerIds: { subscription: "sub_111aaa" } }), createdAt: NOW - 3_600_000, actorName: "Eric" }],
          status: "CanLoadMore",
          onLoadMore,
        }}
      />,
    );
    const section = screen.getByRole("region", { name: "Ações da plataforma" });
    expect(within(section).getByText("Conta marcada como VIP")).toBeInTheDocument();
    expect(within(section).getByText("Marcada como VIP: parceiro")).toBeInTheDocument();
    expect(within(section).getByText("Eric")).toBeInTheDocument();
    expect(within(section).getByText("Ver itens e ids")).toBeInTheDocument();
    expect(within(section).getAllByText("sub_111aaa").length).toBeGreaterThan(0);
    expect(within(section).getByText("Checkout de cartão em aberto")).toBeInTheDocument();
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
    expect(within(section).getByText("visto há 5 h")).toBeInTheDocument();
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

describe("ProviderCancelModal: Já cancelei", () => {
  const target = { organizationId: "o1" as VipTarget["organizationId"], name: "Acme" };

  it("explains it is the admin's declaration, sends the optional note and closes", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<ProviderCancelModal target={target} onClose={onClose} onConfirm={onConfirm} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/o sistema não consulta o Asaas/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/Nota/), "Cancelei hoje");
    await user.click(within(dialog).getByRole("button", { name: "Já cancelei" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(target, "Cancelei hoje"));
    expect(onClose).toHaveBeenCalled();
  });

  it("works without a note", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<ProviderCancelModal target={target} onClose={noop} onConfirm={onConfirm} />);
    await userEvent.setup().click(within(screen.getByRole("dialog")).getByRole("button", { name: "Já cancelei" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(target, ""));
  });

  it.each([
    ["no_pending_cancel", /Não há cancelamento pendente/],
    ["not_found", /Não encontramos esta empresa/],
  ])("maps %s to PT-BR and stops offering the confirm button", async (code, re) => {
    const onConfirm = vi.fn().mockRejectedValue(new ConvexError({ code, message: "english" }));
    render(<ProviderCancelModal target={target} onClose={noop} onConfirm={onConfirm} />);
    const dialog = screen.getByRole("dialog");
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Já cancelei" }));
    expect(await within(dialog).findByText(re)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Já cancelei" })).toBeDisabled();
  });

  it("does not close while pending", async () => {
    let finish: () => void = noop;
    const onConfirm = vi.fn().mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const onClose = vi.fn();
    render(<ProviderCancelModal target={target} onClose={onClose} onConfirm={onConfirm} />);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Já cancelei" }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("VipModal: the acceptance is bound to the list on screen", () => {
  const rowTarget = (over: Partial<VipTarget> = {}) => setTarget({ liveSubscription: true, live: null, ...over });

  it("opened from a row, the items are still loading: checkbox and confirm are disabled with 'Carregando itens…'", async () => {
    const onSet = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<VipModal target={rowTarget()} liveStatus="loading" liveFallback={null} onClose={noop} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Carregando itens…")).toBeInTheDocument();
    expect(within(dialog).getByRole("checkbox")).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    expect(within(dialog).getByRole("button", { name: "Tornar VIP" })).toBeDisabled();
    // the list arrives: the acceptance becomes possible and carries exactly those items
    rerender(<VipModal target={rowTarget()} liveStatus="ready" liveFallback={live} onClose={noop} onSet={onSet} onUnset={vi.fn()} />);
    expect(within(dialog).queryByText("Carregando itens…")).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: true, acknowledgedItems: ["subscription:sub_111aaa", "open_checkout:chk_222bbb"] }));
  });

  it("when loading the items fails: says so, nothing can be confirmed, and the dialog can be closed", async () => {
    const onClose = vi.fn();
    render(<VipModal target={rowTarget()} liveStatus="failed" liveFallback={null} onClose={onClose} onSet={vi.fn()} onUnset={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Não foi possível carregar os itens/)).toBeInTheDocument();
    expect(within(dialog).getByRole("checkbox")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Tornar VIP" })).toBeDisabled();
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("the server says the items changed: new list, checkbox reset, 'mudou enquanto você lia' notice, and a new acceptance carries the new items", async () => {
    const changed = { ...JSON.parse(JSON.stringify(live)), items: [live.items[1]] };
    const onSet = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError({ code: "live_subscription", message: "server", changed: true, live: changed, manualSteps: ["x"] }))
      .mockResolvedValueOnce(undefined);
    render(<VipModal target={setTarget({ liveSubscription: true, live })} onClose={noop} onSet={onSet} onUnset={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Cortesia");
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    expect(await within(dialog).findByText("A cobrança desta empresa mudou enquanto você lia. Confira de novo.")).toBeInTheDocument();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
    expect(within(dialog).getByRole("checkbox")).not.toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Tornar VIP" })).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Tornar VIP" }));
    await waitFor(() => expect(onSet).toHaveBeenLastCalledWith(expect.anything(), { reason: "Cortesia", acknowledgeLiveSubscription: true, acknowledgedItems: ["open_checkout:chk_222bbb"] }));
  });
});

describe("VipModal: Iniciar teste on a legacy account with a pending manual sale", () => {
  const unsetTarget = (over: Partial<VipTarget> = {}) => setTarget({ action: "unset", vip: false, liveSubscription: true, live, ...over });

  it("warns that the first payment activates the sale's plan, lists the items and needs the acceptance", async () => {
    const onUnset = vi.fn().mockResolvedValue(undefined);
    render(<VipModal target={unsetTarget()} onClose={noop} onSet={vi.fn()} onUnset={onUnset} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "Iniciar teste" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/primeiro pagamento confirmado ativa/);
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    await user.type(within(dialog).getByLabelText(/Motivo/), "Começar a cobrar");
    const confirm = within(dialog).getByRole("button", { name: "Iniciar teste" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(confirm);
    await waitFor(() =>
      expect(onUnset).toHaveBeenCalledWith(expect.anything(), {
        reason: "Começar a cobrar",
        plan: "profissional",
        trialDays: 14,
        acknowledgeLiveSubscription: true,
        acknowledgedItems: ["subscription:sub_111aaa", "open_checkout:chk_222bbb"],
      }),
    );
  });

  it("race: live_subscription from unsetVip shows the plan the sale would activate", async () => {
    const onUnset = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError({ code: "live_subscription", message: "server", activatesPlan: "escala", changed: false, live: JSON.parse(JSON.stringify(live)) }))
      .mockResolvedValueOnce(undefined);
    render(<VipModal target={setTarget({ action: "unset", vip: false })} onClose={noop} onSet={vi.fn()} onUnset={onUnset} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Motivo/), "Começar a cobrar");
    await user.click(within(dialog).getByRole("button", { name: "Iniciar teste" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/ativa o plano Escala como assinante/);
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Iniciar teste" }));
    await waitFor(() => expect(onUnset).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ acknowledgeLiveSubscription: true })));
  });
});

describe("Estiveram online: frozen pages", () => {
  const recentRows = [{ userId: "u9", name: "Caio", email: null, organizationId: null, organizationName: null, area: "pipeline", lastSeenAt: NOW - 5 * 3_600_000 }];
  it("shows when the list was frozen and 'Atualizar' reloads it", async () => {
    const onRefresh = vi.fn();
    render(
      <AdminOnlineView
        rows={[]}
        now={NOW}
        recent={{ window: "24h", onWindowChange: noop, rows: recentRows, status: "CanLoadMore", onLoadMore: noop, frozenAt: NOW, onRefresh }}
      />,
    );
    expect(screen.getByText(/Lista atualizada às 12:00/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Atualizar" }));
    expect(onRefresh).toHaveBeenCalled();
  });
  it("live list: no 'Atualizar'", () => {
    render(<AdminOnlineView rows={[]} now={NOW} recent={{ window: "24h", onWindowChange: noop, rows: recentRows, status: "Exhausted", onLoadMore: noop, frozenAt: null, onRefresh: noop }} />);
    expect(screen.queryByRole("button", { name: "Atualizar" })).not.toBeInTheDocument();
  });
});
