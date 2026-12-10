import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { dayKeysEnding, emptyDay, todayKey, type AdminDayRow } from "@/lib/adminDays";
import { AdminOverviewView, type AdminSnapshot } from "./AdminOverviewPage";
import { AdminOnlineView } from "./AdminOnlinePage";
import { AdminOrganizationsView, type AdminOrgRow } from "./AdminOrganizationsPage";
import { AdminOrganizationDetailView, type AdminOrgDetail } from "./AdminOrganizationDetailPage";
import { AdminUsersView, type AdminUserRow } from "./AdminUsersPage";
import { AdminPaymentsView, type AdminPaymentRow } from "./AdminPaymentsPage";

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
    const charts = screen.getAllByRole("img");
    expect(charts).toHaveLength(9);
    for (const c of charts) expect(c).toHaveAccessibleName(/dias, total/);
    // previous equal period is covered by the 14 rows: a comparison is shown
    expect(screen.getAllByText(/vs\. período anterior|igual ao período anterior|sem registros/).length).toBeGreaterThan(0);
  });

  it("says when the history does not cover the previous period", () => {
    inRouter(<AdminOverviewView period={30} onPeriodChange={noop} now={NOW} data={{ snapshot, days: days(3, () => ({ signups: 1 })) }} />);
    expect(screen.getByText(/Sem comparação com o período anterior/)).toBeInTheDocument();
  });

  it("explains a missing snapshot but still draws the series", () => {
    inRouter(<AdminOverviewView period={7} onPeriodChange={noop} now={NOW} data={{ snapshot: null, days: days(7, () => ({ signups: 1 })) }} />);
    expect(screen.getByText(/resumo geral .* ainda não foi gerado/)).toBeInTheDocument();
    expect(screen.getAllByRole("img")).toHaveLength(9);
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
  quiet: false,
  memberCount: 3,
  memberCountCapped: false,
  owner: { name: "Bia", email: "bia@acme.com" },
  lastActivityAt: NOW - 3_600_000,
  ...over,
});

describe("AdminOrganizationsView", () => {
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, filter: "todos" as const, onFilterChange: noop, now: NOW };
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

  it("desktop table has the requested columns", () => {
    inRouter(<AdminOrganizationsView {...base} desktop rows={[orgRow({ memberCountCapped: true })]} />);
    const table = screen.getByRole("table", { name: "Empresas" });
    for (const h of ["Empresa", "Plano", "Status", "Fim do teste", "Membros", "Responsável", "Criada em", "Última atividade"]) {
      expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    }
    expect(within(table).getByText("3+")).toBeInTheDocument();
    expect(within(table).getByText("Profissional")).toBeInTheDocument();
  });

  it("filters by status and loads more", async () => {
    const onFilterChange = vi.fn();
    const onLoadMore = vi.fn();
    inRouter(<AdminOrganizationsView {...base} pageStatus="CanLoadMore" onLoadMore={onLoadMore} onFilterChange={onFilterChange} desktop={false} rows={[orgRow()]} />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Status"), "active");
    expect(onFilterChange).toHaveBeenCalledWith("active");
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
  billing: { status: "active", plan: "escala", trialEndsAt: null, periodStart: Date.UTC(2026, 11, 1, 12), extraChannels: 1, units: 2, groupsAddon: true, quiet: false, priceLockKind: "founder" },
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
};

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
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, now: NOW };
  it("loading, empty and data (cards and table)", () => {
    const { rerender } = inRouter(<AdminUsersView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminUsersView {...base} rows={[]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Nenhum usuário ainda")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminUsersView {...base} rows={[user(), user({ _id: "u2", name: null, verified: false, organizations: [], lastSeenAt: null })]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("E-mail confirmado")).toBeInTheDocument();
    expect(screen.getByText("Não confirmado")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(screen.getByText(/Beta/).parentElement).toHaveTextContent("(removido)");
    expect(screen.getByText("Sem empresa")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminUsersView {...base} rows={[user()]} desktop /></MemoryRouter>);
    expect(screen.getByRole("table", { name: "Usuários" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Visto por último" })).toBeInTheDocument();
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
  ...over,
});

describe("AdminPaymentsView", () => {
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, filter: "todos" as const, onFilterChange: noop, failures: [] as never[], now: NOW };
  it("loading and empty", () => {
    const { rerender } = inRouter(<AdminPaymentsView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminPaymentsView {...base} rows={[]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Nenhum pagamento encontrado")).toBeInTheDocument();
  });

  it("lists payments with a company link, status and amount; filter reports the choice", async () => {
    const onFilterChange = vi.fn();
    inRouter(<AdminPaymentsView {...base} onFilterChange={onFilterChange} rows={[pay()]} desktop={false} />);
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(within(screen.getByRole("list")).getByText("Em atraso")).toBeInTheDocument();
    expect(screen.getByText(/199,00/)).toBeInTheDocument();
    expect(screen.getByText(/vence em 05\/12\/2026/)).toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByLabelText("Status"), "paid");
    expect(onFilterChange).toHaveBeenCalledWith("paid");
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
}));

vi.mock("convex/react", async () => {
  const server = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof server.getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = server.getFunctionName(ref);
      h.asked.push({ name, args });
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

  it("organizations: reads ?status= into the query args", async () => {
    h.answers["platformAdmin:listOrganizations"] = [orgRow()];
    await mountPage("/x", "/x?status=trial", async () => (await import("./AdminOrganizationsPage")).AdminOrganizationsPage);
    expect(await screen.findByRole("link", { name: "Acme" })).toBeInTheDocument();
    expect(h.asked.find((q) => q.name === "platformAdmin:listOrganizations")?.args).toEqual({ status: "trial" });
  });

  it("organization detail: loads the org and its activity by route id", async () => {
    h.answers["platformAdmin:getOrganization"] = detail;
    h.answers["platformAdmin:listOrgActivity"] = [];
    await mountPage("/admin/empresas/:organizationId", `/admin/empresas/${ORG_ID}`, async () => (await import("./AdminOrganizationDetailPage")).AdminOrganizationDetailPage);
    expect(await screen.findByRole("heading", { level: 1, name: "Acme" })).toBeInTheDocument();
    expect(h.asked.find((q) => q.name === "platformAdmin:getOrganization")?.args).toEqual({ organizationId: ORG_ID });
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
