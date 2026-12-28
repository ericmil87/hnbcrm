import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { dayKeysEnding, emptyDay, kpiQueryNow, todayKey, type AdminDayRow } from "@/lib/adminDays";
import { AdminOverviewView, type AdminSnapshot } from "./AdminOverviewPage";
import { AdminOnlineView } from "./AdminOnlinePage";
import { AdminOrganizationsView, type AdminOrgRow } from "./AdminOrganizationsPage";
import { AdminOrganizationDetailView, type AdminOrgDetail } from "./AdminOrganizationDetailPage";
import type { OrgControls, UserControls } from "@/lib/adminLists";
import { AdminUsersView, type AdminUserRow } from "./AdminUsersPage";
import { AdminPaymentsView, type AdminPaymentControls, type AdminPaymentRow } from "./AdminPaymentsPage";

// ── Views (props in, no Convex) ───────────────────────────────────────────────

const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const inRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);
const noop = () => undefined;

const snapshot: AdminSnapshot = {
  day: "2026-12-10",
  at: Date.UTC(2026, 11, 10, 6, 20),
  totalUsers: 321,
  totalOrgs: 120,
  orgsByStatus: { trial: 30, active: 70, past_due: 3, read_only: 2, canceled: 10, legacy: 5 },
  payingOrgs: 73,
  mrrCents: 1_234_500,
};

function days(count: number, over: (i: number) => Partial<AdminDayRow>): AdminDayRow[] {
  return dayKeysEnding(todayKey(NOW), count).map((day, i) => ({ ...emptyDay(day), ...over(i) }));
}

describe("AdminOverviewView", () => {
  it("shows a spinner while loading", () => {
    inRouter(<AdminOverviewView period={30} onPeriodChange={noop} data={undefined} now={NOW} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("explains the empty state honestly", () => {
    inRouter(<AdminOverviewView period={30} onPeriodChange={noop} data={{ days: [], snapshot: null }} now={NOW} />);
    expect(screen.getByText("Ainda sem dados")).toBeInTheDocument();
    expect(screen.getByText(/resumo diário roda uma vez por dia/)).toBeInTheDocument();
  });

  it("renders tiles, status breakdown, snapshot time and one accessible chart per metric", () => {
    inRouter(
      <AdminOverviewView
        period={7}
        onPeriodChange={noop}
        now={NOW}
        data={{ snapshot, days: days(14, (i) => ({ signups: i % 3, paymentsCents: i === 13 ? 9900 : 0, paymentsCount: i === 13 ? 1 : 0 })) }}
        online={<p>cartão online</p>}
      />,
    );
    expect(screen.getByText(/12\.345,00/)).toBeInTheDocument();
    expect(screen.getByText("Empresas pagantes")).toBeInTheDocument();
    expect(screen.getByText("321")).toBeInTheDocument();
    expect(screen.getByText("Teste grátis")).toBeInTheDocument();
    expect(screen.getByText(/Resumo gerado em 10\/12\/2026 03:20/)).toBeInTheDocument();
    expect(screen.getByText("cartão online")).toBeInTheDocument();
    // growth (1 multi-series chart) + 9 single-series charts (3 in "Receita", 6 in "Outros números")
    const charts = screen.getAllByRole("img");
    const single = charts.filter((c) => /dias, total/.test(c.getAttribute("aria-label") ?? ""));
    expect(single).toHaveLength(9);
    expect(charts.length - single.length).toBe(1);
    expect(screen.getByRole("img", { name: /Cadastros, ativações, canais e novos pagantes/ })).toBeInTheDocument();
    // previous equal period is covered by the 14 rows: a comparison is shown
    expect(screen.getAllByText(/vs\. período anterior|igual ao período anterior|sem registros/).length).toBeGreaterThan(0);
  });

  it("KPI tiles: unmeasured values are dashes with a hint, never zeros; the trials tile links to the expiring bucket", () => {
    inRouter(
      <AdminOverviewView
        period={7}
        onPeriodChange={noop}
        now={NOW}
        data={{ snapshot: { ...snapshot, trialsActive: 30, trialsExpiring7d: 4 }, days: days(7, () => ({})) }}
      />,
    );
    const tiles = screen.getByRole("region", { name: "Números de hoje" });
    expect(within(tiles).getByText("Em teste").closest("a")).toHaveAttribute("href", "/admin/testes?bucket=expiring");
    expect(within(tiles).getByText("4 acabando em 7 dias")).toBeInTheDocument();
    const active = within(tiles).getByText("Empresas ativas (7 dias)").parentElement as HTMLElement;
    expect(within(active).getByText("—")).toBeInTheDocument();
    expect(within(active).getByText("Ainda sem medição")).toBeInTheDocument();
  });

  it("funnel and usage explain themselves honestly", () => {
    inRouter(
      <AdminOverviewView
        period={7}
        onPeriodChange={noop}
        now={NOW}
        data={{ snapshot, days: days(7, (i) => ({ signups: 10, orgsCreated: 5, orgsActivated: 6, firstPayments: 1, activeUsers: i >= 5 ? 4 : null, activeOrgs: i >= 5 ? 2 : null })) }}
      />,
    );
    expect(screen.getByText(/não de uma turma/)).toBeInTheDocument();
    expect(screen.getByRole("figure", { name: "Do cadastro ao primeiro pagamento" })).toBeInTheDocument();
    expect(screen.getByText(/Medindo desde 09\/12/)).toBeInTheDocument();
  });

  it("says when the history does not cover the previous period", () => {
    inRouter(<AdminOverviewView period={30} onPeriodChange={noop} now={NOW} data={{ snapshot, days: days(3, () => ({ signups: 1 })) }} />);
    expect(screen.getByText(/Sem comparação com o período anterior/)).toBeInTheDocument();
  });

  it("explains a missing snapshot but still draws the series", () => {
    inRouter(<AdminOverviewView period={7} onPeriodChange={noop} now={NOW} data={{ snapshot: null, days: days(7, () => ({ signups: 1 })) }} />);
    expect(screen.getByText(/resumo geral .* ainda não foi gerado/)).toBeInTheDocument();
    expect(screen.getAllByRole("img").length).toBe(10);
  });

  it("offers 7, 30 and 90 days and reports the choice", async () => {
    const onPeriodChange = vi.fn();
    inRouter(<AdminOverviewView period={30} onPeriodChange={onPeriodChange} now={NOW} data={undefined} />);
    const group = screen.getByRole("radiogroup", { name: "Período" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["7 dias", "30 dias", "90 dias"]);
    await userEvent.setup().click(within(group).getByRole("radio", { name: "7 dias" }));
    expect(onPeriodChange).toHaveBeenCalledWith(7);
  });

  it("reads a day value without hover: previous-day button moves the readout", async () => {
    inRouter(
      <AdminOverviewView period={7} onPeriodChange={noop} now={NOW} data={{ snapshot, days: days(7, (i) => ({ signups: i === 6 ? 5 : i === 5 ? 2 : 0 })) }} />,
    );
    const figure = screen.getAllByRole("figure")[0];
    const live = figure.querySelector("[aria-live]") as HTMLElement;
    expect(live).toHaveTextContent(": 5");
    await userEvent.setup().click(within(figure).getByRole("button", { name: "Dia anterior" }));
    expect(live).toHaveTextContent(": 2");
    expect(within(figure).getByRole("button", { name: "Dia seguinte" })).toBeEnabled();
  });
});

describe("AdminOnlineView", () => {
  const rows = [
    { userId: "u1", name: "Ana", email: "ana@x.com", organizationId: "o1", organizationName: "Acme", area: "pipeline", lastSeenAt: NOW - 2 * 60_000 },
    { userId: "u2", name: null, email: null, organizationId: null, organizationName: null, area: "zzz", lastSeenAt: NOW },
  ];
  it("loading, empty and data", () => {
    const { rerender } = render(<AdminOnlineView rows={undefined} now={NOW} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<AdminOnlineView rows={[]} now={NOW} />);
    expect(screen.getByText("Ninguém online")).toBeInTheDocument();
    rerender(<AdminOnlineView rows={rows} now={NOW} />);
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("ana@x.com")).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Funil")).toBeInTheDocument();
    expect(screen.getByText("há 2 min")).toBeInTheDocument();
    expect(screen.getByText("Sem nome")).toBeInTheDocument();
    expect(screen.getByText("Outra tela")).toBeInTheDocument();
  });
});

const orgRow = (over: Partial<AdminOrgRow> = {}): AdminOrgRow => ({
  _id: "o1" as AdminOrgRow["_id"],
  name: "Acme",
  slug: "acme",
  createdAt: Date.UTC(2026, 10, 1, 12),
  status: "trial",
  plan: "profissional",
  trialEndsAt: Date.UTC(2026, 11, 20, 12),
  activatedAt: Date.UTC(2026, 11, 2, 12),
  quiet: false,
  vip: false,
  legacyPlain: false,
  pendingProviderCancel: false,
  canSetVip: true,
  canUnsetVip: false,
  liveSubscription: false,
  memberCount: 3,
  memberCountCapped: false,
  owner: { name: "Bia", email: "bia@acme.com" },
  lastActivityAt: NOW - 3_600_000,
  ...over,
});

describe("AdminOrganizationsView", () => {
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, controls: { show: "todos", sort: "newest", search: "" } as OrgControls, onControlsChange: noop, now: NOW };
  it("loading and empty", () => {
    const { rerender } = inRouter(<AdminOrganizationsView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <AdminOrganizationsView {...base} rows={[]} desktop={false} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Nenhuma empresa encontrada")).toBeInTheDocument();
  });

  it("mobile cards link to the detail and flag VIP accounts", () => {
    inRouter(<AdminOrganizationsView {...base} desktop={false} rows={[orgRow(), orgRow({ _id: "o2" as AdminOrgRow["_id"], name: "Vip Ltda", quiet: true, status: "active" })]} />);
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(screen.getByText("VIP")).toBeInTheDocument();
    expect(within(screen.getByRole("list")).getByText("Teste grátis")).toBeInTheDocument();
    expect(screen.getAllByText(/Bia · bia@acme.com/)).toHaveLength(2);
  });

  it("cards show 'Ativada' and the trial-end hint with days left (urgent at 3 days or less)", () => {
    inRouter(
      <AdminOrganizationsView
        {...base}
        desktop={false}
        rows={[
          orgRow({ trialEndsAt: NOW + 2 * 86_400_000 }),
          orgRow({ _id: "o2" as AdminOrgRow["_id"], name: "Beta", activatedAt: null, trialEndsAt: NOW + 20 * 86_400_000 }),
        ]}
      />,
    );
    expect(screen.getByText("Ativada")).toBeInTheDocument();
    expect(screen.getByText("Não ativada")).toBeInTheDocument();
    expect(screen.getByText(/até 12\/12 · 2 dias/)).toBeInTheDocument();
    expect(screen.getByText(/até 30\/12 · 20 dias/)).toBeInTheDocument();
  });

  it("desktop table has the requested columns", () => {
    inRouter(<AdminOrganizationsView {...base} desktop rows={[orgRow({ memberCountCapped: true })]} />);
    const table = screen.getByRole("table", { name: "Empresas" });
    for (const h of ["Empresa", "Plano", "Situação", "Ativação", "Membros", "Criada em", "Atividade", "Ações"]) {
      expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    }
    expect(within(table).getAllByRole("columnheader")).toHaveLength(8);
    expect(within(table).getByText("3+")).toBeInTheDocument();
    expect(within(table).getByText("Profissional")).toBeInTheDocument();
    expect(within(table).getByText("Ativada")).toBeInTheDocument();
    expect(within(table).getByText("01/11/26")).toBeInTheDocument(); // compact date
    expect(within(table).getByText("há 1 h")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
  });

  it("owner shown once: a name equal to the e-mail is not repeated; no owner is a dash, not a sentence", () => {
    inRouter(
      <AdminOrganizationsView
        {...base}
        desktop
        rows={[
          orgRow({ owner: { name: "x@y.com", email: "x@y.com" } }),
          orgRow({ _id: "o2" as AdminOrgRow["_id"], name: "Beta", owner: null, activatedAt: null, lastActivityAt: null, plan: null }),
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Empresas" });
    expect(within(table).getAllByText("x@y.com")).toHaveLength(1);
    expect(within(table).queryByText(/Sem responsável|Sem registro|Sem nome/i, { selector: ":not(.sr-only)" })).not.toBeInTheDocument();
    expect(within(table).getByText("Não ativada")).toBeInTheDocument();
    expect(within(table).getByText("Sem plano")).toBeInTheDocument();
  });

  it("shows a quiet count of the rows on screen (never a total)", () => {
    inRouter(<AdminOrganizationsView {...base} desktop rows={[orgRow(), orgRow({ _id: "o2" as AdminOrgRow["_id"] })]} />);
    expect(screen.getByText("2 empresas exibidas")).toBeInTheDocument();
  });

  it("filters by status and loads more", async () => {
    const onControlsChange = vi.fn();
    const onLoadMore = vi.fn();
    inRouter(<AdminOrganizationsView {...base} pageStatus="CanLoadMore" onLoadMore={onLoadMore} onControlsChange={onControlsChange} desktop={false} rows={[orgRow()]} />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Mostrar"), "active");
    expect(onControlsChange).toHaveBeenCalledWith({ show: "active", sort: "newest", search: "" });
    await user.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(onLoadMore).toHaveBeenCalled();
  });
});

const detail: AdminOrgDetail = {
  _id: "o1" as AdminOrgDetail["_id"],
  name: "Acme",
  slug: "acme",
  createdAt: Date.UTC(2026, 10, 1, 12),
  timezone: "America/Sao_Paulo",
  demoMode: false,
  billing: { vip: false, legacyPlain: false, pendingProviderCancel: false, detachedByVipAt: null, itemsToCancel: [], canSetVip: true, canUnsetVip: false, liveSubscription: false, liveSubscriptionInfo: null, status: "active", plan: "escala", trialEndsAt: null, periodStart: Date.UTC(2026, 11, 1, 12), extraChannels: 1, units: 2, groupsAddon: true, quiet: false, priceLockKind: "founder", trialEnd: null, trialExtensions: null, canExtend: false, extensionCount: 0, extensionRemainingDays: 60 },
  activatedAt: Date.UTC(2026, 10, 3, 12),
  lastActiveDay: "2026-12-09",
  subscription: {
    billingCycle: "yearly",
    chargeCents: 99_000,
    basePriceCents: 110_000,
    discountPct: 10,
    paymentStatus: "ok",
    paymentMethod: "card",
    provider: "asaas",
    hasProviderSubscription: true,
    currentPeriodEnd: Date.UTC(2027, 0, 5),
    cancelAt: null,
    refundedAt: null,
    scheduledChange: { plan: "empresa", cycle: "monthly", effectiveAt: Date.UTC(2027, 0, 5) },
  },
  members: [
    { _id: "m1", name: "Bia", email: "bia@acme.com", role: "admin", type: "human", removed: false, lastSeenAt: NOW - 60_000 },
    { _id: "m2", name: "Caio", email: null, role: "agent", type: "human", removed: true, lastSeenAt: null },
  ],
  membersCapped: false,
  invoices: [{ _id: "i1", kind: "subscription", description: "x", amountCents: 99_000, status: "paid", dueDate: Date.UTC(2026, 11, 5), paidAt: NOW, paymentMethod: "card", source: "asaas" }],
  usage: [
    { month: "2026-09", aiAttendances: 1, campaignSends: 0, overageBrlCents: 0, aiCostUsdMicros: 0, aiRuns: 0 },
    { month: "2026-10", aiAttendances: 2, campaignSends: 0, overageBrlCents: 0, aiCostUsdMicros: 0, aiRuns: 0 },
    { month: "2026-11", aiAttendances: 3, campaignSends: 0, overageBrlCents: 0, aiCostUsdMicros: 0, aiRuns: 0 },
    { month: "2026-12", aiAttendances: 450, campaignSends: 12, overageBrlCents: 1500, aiCostUsdMicros: 2_500_000, aiRuns: 9 },
  ],
  channelCount: 2,
  onboarding: { wizardCompletedAt: Date.UTC(2026, 10, 2, 12), wizardVersion: 2, industry: "Clínica" },
  catalogRelease: { state: "default", moduleEnabled: false, canEnable: false, mode: "selected" },
};

describe("AdminOrganizationDetailView: estender teste", () => {
  const activity = { rows: [], status: "Exhausted" as const, onLoadMore: noop };
  const trialOrg = (over: Partial<AdminOrgDetail["billing"]> = {}): AdminOrgDetail => ({
    ...detail,
    billing: { ...detail.billing, status: "trial", trialEndsAt: NOW + 2 * 86_400_000, trialEnd: NOW + 2 * 86_400_000, trialExtensions: { count: 1, totalDays: 7, lastAt: NOW - 1000 }, canExtend: true, extensionCount: 1, extensionRemainingDays: 53, ...over },
    subscription: null,
  });

  it("shows trial end with days left, extensions, activation and offers the button for a running trial", async () => {
    const onExtend = vi.fn();
    inRouter(<AdminOrganizationDetailView org={trialOrg()} now={NOW} activity={activity} onExtend={onExtend} />);
    expect(screen.getByText("Faltam 2 dias")).toBeInTheDocument();
    expect(screen.getByText("1 (7 dias)")).toBeInTheDocument();
    expect(screen.getByText("Última atividade")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Estender teste" }));
    expect(onExtend).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "o1", extensionRemainingDays: 53, extensionCount: 1, reopening: false }));
  });

  it("no button for a subscriber, nor when the server says it cannot be extended", () => {
    const { rerender } = inRouter(<AdminOrganizationDetailView org={detail} now={NOW} activity={activity} onExtend={noop} />);
    expect(screen.queryByRole("button", { name: "Estender teste" })).not.toBeInTheDocument();
    rerender(<MemoryRouter><AdminOrganizationDetailView org={trialOrg({ canExtend: false })} now={NOW} activity={activity} onExtend={noop} /></MemoryRouter>);
    expect(screen.queryByRole("button", { name: "Estender teste" })).not.toBeInTheDocument();
  });
});

describe("AdminOrganizationDetailView", () => {
  const activity = { rows: [], status: "Exhausted" as const, onLoadMore: noop };

  it("loading and not found", () => {
    const { rerender } = inRouter(<AdminOrganizationDetailView org={undefined} now={NOW} activity={activity} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <AdminOrganizationDetailView org={null} now={NOW} activity={activity} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Empresa não encontrada")).toBeInTheDocument();
  });

  it("shows billing, members, invoices, last 3 months of usage, setup and activity without descriptions", () => {
    inRouter(
      <AdminOrganizationDetailView
        org={detail}
        now={NOW}
        activity={{
          status: "CanLoadMore",
          onLoadMore: noop,
          rows: [{ _id: "a1", createdAt: NOW - 120_000, action: "create", entityType: "lead", actorType: "human", actorName: "Bia", severity: "high" }],
        }}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Acme" })).toBeInTheDocument();
    expect(screen.getByText("Escala")).toBeInTheDocument();
    expect(screen.getByText("Preço de fundador")).toBeInTheDocument();
    expect(screen.getByText("Anual")).toBeInTheDocument();
    expect(screen.getByText(/Empresa, mensal, em 05\/01\/2027/)).toBeInTheDocument();
    expect(screen.getAllByText("Bia").length).toBeGreaterThan(0);
    expect(screen.getByText("Removido")).toBeInTheDocument();
    expect(screen.getByText("nunca visto")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Assinatura" })).toBeInTheDocument();
    expect(screen.getByText("Paga")).toBeInTheDocument();
    // usage: only the three newest months
    const usage = screen.getByRole("table", { name: "Uso por mês" });
    expect(within(usage).getAllByRole("row")).toHaveLength(4);
    expect(within(usage).queryByText("1")).toBeNull();
    expect(screen.getByText("Números conectados").nextElementSibling).toHaveTextContent("2");
    expect(screen.getByText("Clínica")).toBeInTheDocument();
    expect(screen.getByText("Criou · lead")).toBeInTheDocument();
    expect(screen.getByText("Alta")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Carregar mais" })).toBeInTheDocument();
  });

  it("handles an org without subscription", () => {
    inRouter(<AdminOrganizationDetailView org={{ ...detail, subscription: null, members: [], invoices: [], usage: [] }} now={NOW} activity={{ ...activity, rows: undefined }} />);
    expect(screen.getByText("Sem assinatura vinculada.")).toBeInTheDocument();
    expect(screen.getByText("Nenhuma fatura.")).toBeInTheDocument();
    expect(screen.getByText("Sem uso registrado.")).toBeInTheDocument();
  });
});

const user = (over: Partial<AdminUserRow> = {}): AdminUserRow => ({
  _id: "u1",
  name: "Ana",
  email: "ana@x.com",
  createdAt: Date.UTC(2026, 10, 1, 12),
  verified: true,
  organizations: [{ _id: "o1", name: "Acme", role: "admin", removed: false }, { _id: "o2", name: "Beta", role: "agent", removed: true }],
  organizationsCapped: false,
  lastSeenAt: NOW - 60_000,
  ...over,
});

describe("AdminUsersView", () => {
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, controls: { sort: "newest", search: "" } as UserControls, onControlsChange: noop, now: NOW };
  it("loading, empty and data (cards and table)", () => {
    const { rerender } = inRouter(<AdminUsersView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminUsersView {...base} rows={[]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Nenhum usuário ainda")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminUsersView {...base} rows={[user(), user({ _id: "u2", name: null, verified: false, organizations: [], lastSeenAt: null })]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Confirmado")).toBeInTheDocument();
    expect(screen.getByText("Não confirmado")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(screen.getByText(/Beta/).parentElement).toHaveTextContent("(removido)");
    expect(screen.getByText("Sem empresa")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminUsersView {...base} rows={[user()]} desktop /></MemoryRouter>);
    expect(screen.getByRole("table", { name: "Usuários" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Visto por último" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Usuário" })).toBeInTheDocument();
  });

  it("no name: the e-mail is the only identity line (never twice, never 'Sem nome')", () => {
    inRouter(<AdminUsersView {...base} rows={[user({ name: "ana@x.com", email: "ana@x.com", lastSeenAt: null })]} desktop />);
    const table = screen.getByRole("table", { name: "Usuários" });
    expect(within(table).getAllByText("ana@x.com")).toHaveLength(1);
    expect(screen.queryByText("Sem nome")).not.toBeInTheDocument();
    expect(within(table).getByText("Nunca")).toBeInTheDocument();
  });

  it("with a name, the e-mail is the second line, next to the verification", () => {
    inRouter(<AdminUsersView {...base} rows={[user({ verified: false })]} desktop />);
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("ana@x.com")).toBeInTheDocument();
    expect(screen.getByText("Não confirmado")).toBeInTheDocument();
  });
});

const pay = (over: Partial<AdminPaymentRow> = {}): AdminPaymentRow => ({
  _id: "p1",
  organizationId: "o1",
  organizationName: "Acme",
  kind: "subscription",
  description: "x",
  amountCents: 19_900,
  status: "overdue",
  dueDate: Date.UTC(2026, 11, 5),
  paidAt: null,
  paymentMethod: "card",
  createdAt: NOW,
  plan: "profissional",
  billingCycle: "monthly",
  subscriptionMethod: "invoice",
  chargeCents: null,
  discountPct: null,
  addons: { groupsAddon: false, extraChannels: 0, units: 1 },
  ...over,
});

describe("AdminPaymentsView", () => {
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, controls: { status: "todos", method: "todos", sort: "created" } as AdminPaymentControls, onControlsChange: noop, failures: [] as never[], now: NOW };
  it("loading and empty", () => {
    const { rerender } = inRouter(<AdminPaymentsView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminPaymentsView {...base} rows={[]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Nenhum pagamento encontrado")).toBeInTheDocument();
  });

  it("lists payments with a company link, status and amount; filter reports the choice", async () => {
    const onControlsChange = vi.fn();
    inRouter(<AdminPaymentsView {...base} onControlsChange={onControlsChange} rows={[pay()]} desktop={false} />);
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(within(screen.getByRole("list")).getByText("Em atraso")).toBeInTheDocument();
    expect(screen.getByText(/199,00/)).toBeInTheDocument();
    expect(screen.getByText(/vence em 05\/12\/2026/)).toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByLabelText("Status"), "paid");
    expect(onControlsChange).toHaveBeenCalledWith({ status: "paid", method: "todos", sort: "created" });
  });

  it("shows plan, cycle, charge method, discount and add-on chips", () => {
    inRouter(
      <AdminPaymentsView
        {...base}
        desktop={false}
        rows={[pay({ plan: "escala", billingCycle: "yearly", subscriptionMethod: "card", discountPct: 10, addons: { groupsAddon: true, extraChannels: 2, units: 3 } })]}
      />,
    );
    expect(screen.getByText("Escala")).toBeInTheDocument();
    expect(screen.getByText(/Anual · Cartão/)).toBeInTheDocument();
    expect(screen.getByText("Desconto 10%")).toBeInTheDocument();
    for (const chip of ["+2 canais", "3 unidades", "Grupos"]) expect(screen.getByText(chip)).toBeInTheDocument();
  });

  it("desktop table: plan and cycle in one cell, charge and chips on its second line, amount with the kind", () => {
    inRouter(<AdminPaymentsView {...base} rows={[pay({ billingCycle: "monthly", addons: { groupsAddon: false, extraChannels: 1, units: 1 } })]} desktop />);
    const table = screen.getByRole("table", { name: "Pagamentos" });
    for (const h of ["Empresa", "Plano", "Valor", "Status", "Vencimento", "Pagamento"]) expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    for (const gone of ["Ciclo", "Cobrança", "Extras"]) expect(within(table).queryByRole("columnheader", { name: gone })).not.toBeInTheDocument();
    expect(within(table).getByText("Profissional · Mensal")).toBeInTheDocument();
    expect(within(table).getByText("Fatura")).toBeInTheDocument();
    expect(within(table).getByText("+1 canal")).toBeInTheDocument();
    expect(within(table).getByText("Assinatura")).toBeInTheDocument();
  });

  it("desktop: paid row shows date, time and method in one cell; unpaid is a dash", () => {
    inRouter(<AdminPaymentsView {...base} rows={[pay({ status: "paid", paidAt: NOW, paymentMethod: "pix" }), pay({ _id: "p2" })]} desktop />);
    const table = screen.getByRole("table", { name: "Pagamentos" });
    expect(within(table).getByText("10/12/2026 12:00")).toBeInTheDocument();
    expect(within(table).getByText("Pix")).toBeInTheDocument();
    expect(within(table).getByText("Sem pagamento")).toBeInTheDocument();
  });

  it("summary strip only from kpis, never from the loaded page", () => {
    const kpis = {
      from: "2026-12-04",
      to: "2026-12-10",
      days: 7,
      rates: { activation: null, trialToPaid: null, activatedToPaid: null, churn: null },
      snapshot: { day: "2026-12-10", payingOrgs: 73, mrrCents: 1_234_500, arpaCents: 16_900, activatedShare: null, activeShare7d: null, activeShare30d: null, orgStickiness: null, annualShare: 0.4, cardShare: null, aiPerActivatedOrg: null, trialsExpiringShare: null, channelsPerActivatedOrg: null },
    };
    const { rerender } = inRouter(<AdminPaymentsView {...base} rows={[pay()]} desktop={false} />);
    expect(screen.queryByRole("region", { name: "Resumo da base paga" })).not.toBeInTheDocument();
    rerender(<MemoryRouter><AdminPaymentsView {...base} kpis={kpis} rows={[pay()]} desktop={false} /></MemoryRouter>);
    const strip = screen.getByRole("region", { name: "Resumo da base paga" });
    expect(within(strip).getByText("73")).toBeInTheDocument();
    expect(within(strip).getByText("40%")).toBeInTheDocument();
    expect(within(strip).getByText("—")).toBeInTheDocument(); // cartão: not measured
  });

  it("desktop table", () => {
    inRouter(<AdminPaymentsView {...base} rows={[pay({ status: "paid", paidAt: NOW })]} desktop />);
    const table = screen.getByRole("table", { name: "Pagamentos" });
    expect(within(table).getByText("Paga")).toBeInTheDocument();
    expect(within(table).getByText("Assinatura")).toBeInTheDocument();
  });

  it("webhook failures: collapsed when empty, open with the list when not", () => {
    const { rerender, container } = inRouter(<AdminPaymentsView {...base} rows={[]} desktop={false} />);
    expect(container.querySelector("details")).not.toHaveAttribute("open");
    expect(screen.getByText("Falhas de webhook")).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <AdminPaymentsView
          {...base}
          rows={[]}
          desktop={false}
          failures={[{ _id: "f1", event: "PAYMENT_CONFIRMED", receivedAt: NOW - 60_000, attempts: 3, error: "timeout", organizationId: "o1", organizationName: "Acme" }]}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector("details")).toHaveAttribute("open");
    expect(screen.getByText("PAYMENT_CONFIRMED")).toBeInTheDocument();
    expect(screen.getByText("timeout")).toBeInTheDocument();
    expect(screen.getByText(/3 tentativas/)).toBeInTheDocument();
  });
});

// ── Containers (Convex edge mocked): each page asks the right function and renders its answer ──

const h = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  asked: [] as Array<{ name: string; args: unknown }>,
  throws: [] as string[],
}));

vi.mock("convex/react", async () => {
  const server = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof server.getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = server.getFunctionName(ref);
      h.asked.push({ name, args });
      if (h.throws.includes(name)) throw new Error("backend not deployed");
      return h.answers[name];
    },
    usePaginatedQuery: (ref: Parameters<typeof server.getFunctionName>[0], args: unknown) => {
      if (args === "skip") return { results: [], status: "LoadingFirstPage", loadMore: vi.fn() };
      const name = server.getFunctionName(ref);
      h.asked.push({ name, args });
      const results = h.answers[name] as unknown[] | undefined;
      return { results: results ?? [], status: results === undefined ? "LoadingFirstPage" : "Exhausted", loadMore: vi.fn() };
    },
    useMutation: () => vi.fn(),
  };
});

const ORG_ID = "k17abcdefghijklmnopqrstuvwxyz12";

async function mountPage(path: string, route: string, load: () => Promise<React.ComponentType>) {
  const Page = await load();
  return render(
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route path={path} element={<Page />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("page containers", () => {
  beforeEach(() => {
    h.answers = {};
    h.asked = [];
    h.throws = [];
  });

  it("overview: the KPI query has a day-stable arg and its failure leaves the page working (own boundary)", async () => {
    h.answers["platformAdmin:overview"] = { snapshot, days: [{ ...emptyDay(todayKey(Date.now())), signups: 4 }] };
    h.throws = ["platformAdmin:kpis"];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await mountPage("/x", "/x?periodo=30", async () => (await import("./AdminOverviewPage")).AdminOverviewPage);
    expect(await screen.findByRole("region", { name: "Números de hoje" })).toBeInTheDocument();
    expect(screen.getByText("Empresas pagantes")).toBeInTheDocument();
    const kpiArgs = h.asked.find((q) => q.name === "platformAdmin:kpis")?.args as { now: number; days: number };
    expect(kpiArgs.days).toBe(30);
    expect(kpiArgs).toHaveProperty("now");
    expect(kpiQueryNow(kpiArgs.now)).toBe(kpiArgs.now); // already the start of the SP day
    vi.restoreAllMocks();
  });

  it("payments: a failing KPI query leaves the list working without the summary strip", async () => {
    h.answers["platformAdmin:listPayments"] = [pay()];
    h.throws = ["platformAdmin:kpis"];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await mountPage("/x", "/x", async () => (await import("./AdminPaymentsPage")).AdminPaymentsPage);
    expect(await screen.findByRole("link", { name: "Acme" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Resumo da base paga" })).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("overview: asks for two periods (capped at 120) and the online card has its own query", async () => {
    h.answers["platformAdmin:overview"] = { snapshot, days: [{ ...emptyDay(todayKey(Date.now())), signups: 4 }] };
    h.answers["platformAdmin:onlineNow"] = [{ userId: "u1", name: "Ana", email: null, organizationId: null, organizationName: "Acme", area: "painel", lastSeenAt: Date.now() }];
    await mountPage("/x", "/x?periodo=90", async () => (await import("./AdminOverviewPage")).AdminOverviewPage);
    expect(await screen.findByText("Online agora")).toBeInTheDocument();
    expect(screen.getByText("1 online")).toBeInTheDocument();
    const overview = h.asked.find((q) => q.name === "platformAdmin:overview");
    expect(overview?.args).toEqual({ days: 120 });
    const online = h.asked.find((q) => q.name === "platformAdmin:onlineNow");
    expect((online?.args as { since: number }).since % 60_000).toBe(0);
  });

  it("organizations: reads ?mostrar= into the query args", async () => {
    h.answers["platformAdmin:listOrganizations"] = [orgRow()];
    await mountPage("/x", "/x?mostrar=trial", async () => (await import("./AdminOrganizationsPage")).AdminOrganizationsPage);
    expect(await screen.findByRole("link", { name: "Acme" })).toBeInTheDocument();
    expect(h.asked.find((q) => q.name === "platformAdmin:listOrganizations")?.args).toEqual({ status: "trial" });
  });

  it("organization detail: loads the org and its activity by route id", async () => {
    h.answers["platformAdmin:getOrganization"] = detail;
    h.answers["platformAdmin:listOrgActivity"] = [];
    await mountPage("/admin/empresas/:organizationId", `/admin/empresas/${ORG_ID}`, async () => (await import("./AdminOrganizationDetailPage")).AdminOrganizationDetailPage);
    expect(await screen.findByRole("heading", { level: 1, name: "Acme" })).toBeInTheDocument();
    expect(h.asked.find((q) => q.name === "platformAdmin:getOrganization")?.args).toEqual({ organizationId: ORG_ID, now: expect.any(Number) });
    expect(h.asked.find((q) => q.name === "platformAdmin:listOrgActivity")?.args).toEqual({ organizationId: ORG_ID });
  });

  it("organization detail: a malformed id shows not found and never reaches the queries", async () => {
    await mountPage("/admin/empresas/:organizationId", "/admin/empresas/not-an-id", async () => (await import("./AdminOrganizationDetailPage")).AdminOrganizationDetailPage);
    expect(await screen.findByText("Empresa não encontrada")).toBeInTheDocument();
    expect(h.asked.some((q) => q.name === "platformAdmin:getOrganization" || q.name === "platformAdmin:listOrgActivity")).toBe(false);
  });

  it("users, payments and online render their answers", async () => {
    h.answers["platformAdmin:listUsers"] = [user()];
    await mountPage("/x", "/x", async () => (await import("./AdminUsersPage")).AdminUsersPage);
    expect(await screen.findByText("ana@x.com")).toBeInTheDocument();

    cleanup();
    h.answers["platformAdmin:listPayments"] = [pay()];
    h.answers["platformAdmin:listWebhookFailures"] = [];
    await mountPage("/x", "/x?status=overdue", async () => (await import("./AdminPaymentsPage")).AdminPaymentsPage);
    expect(await screen.findByRole("link", { name: "Acme" })).toBeInTheDocument();
    expect(h.asked.find((q) => q.name === "platformAdmin:listPayments")?.args).toEqual({ status: "overdue" });
    expect(h.asked.find((q) => q.name === "platformAdmin:listWebhookFailures")?.args).toEqual({ limit: 20 });

    cleanup();
    h.answers["platformAdmin:onlineNow"] = [];
    await mountPage("/x", "/x", async () => (await import("./AdminOnlinePage")).AdminOnlinePage);
    expect(await screen.findByText("Ninguém online")).toBeInTheDocument();
  });
});
