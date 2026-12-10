import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { BillingPanelView, type BillingPanelViewProps } from "./BillingPanelView";
import { AttendancesStatementView } from "./AttendancesStatement";
import { OverageCardView, type OverageCardViewProps } from "./OverageCard";
import type { ChannelAndGroupUsage, Entitlements, UsageSummary } from "./billingTypes";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const noop = () => {};
const baseOverage: OverageCardViewProps = {
  enabled: false,
  capBrl: null,
  unitBrlCents: 49,
  eligibility: { canEnable: true, reason: null },
  canManage: true,
  capInput: "",
  capError: null,
  capDirty: false,
  saving: false,
  confirmOpen: false,
  confirmTitle: "Ligar o excedente?",
  confirmText: "",
  parsedCapBrl: null,
  onCapInputChange: noop,
  onToggle: noop,
  onSaveCap: noop,
  onConfirm: noop,
  onCancelConfirm: noop,
};

const ent = (over: Partial<Entitlements>): Entitlements =>
  ({
    mode: "active",
    planId: "profissional",
    planLabel: "Profissional",
    readOnly: false,
    limits: null,
    overage: { enabled: false, capBrl: null },
    ...over,
  }) as Entitlements;

const summary: UsageSummary = {
  month: "2026-11",
  periodStart: 0,
  periodEnd: 0,
  mode: "active",
  planId: "profissional",
  attendances: { total: 850, included: 850, credit: 0, overage: 0, suggestOnly: 3, overageBrlCents: 0, limit: 1000 },
  campaignSends: { used: 1200, limit: 5000 },
  credits: [{ granted: 1000, consumed: 400, remaining: 600, expiresAt: NOW + 10 * DAY, source: "pack" }],
  packBalance: 600,
  overage: { enabled: false, capBrl: null, unitBrlCents: 49 },
  byo: false,
  costUsdMicros: 0,
  byKind: {},
  subscription: { billingCycle: null, paymentStatus: null, provider: null, hasSubscription: false, currentPeriodEnd: null, nextChargeBrl: null, nextChargeAt: null },
  estimate: { planBrl: 497, extraChannelsBrl: 79, groupsAddonBrl: 0, listBrl: 576, recurringBrl: 576, overageBrl: 0, totalBrl: 576 },
};
const channelUsage: ChannelAndGroupUsage = {
  channels: { active: 2, limit: 3, truncated: false },
  aiGroups: { used: 1, limit: 10, truncated: false },
};

function renderView(over: Partial<BillingPanelViewProps>) {
  const props: BillingPanelViewProps = {
    canView: true,
    entitlements: ent({}),
    summary,
    channelUsage,
    history: [],
    now: NOW,
    planAction: <button type="button">Assinar plano</button>,
    invoices: <div>faturas</div>,
    overage: baseOverage,
    statement: <div>extrato</div>,
    ...over,
  };
  return render(
    <MemoryRouter>
      <BillingPanelView {...props} />
    </MemoryRouter>,
  );
}

describe("BillingPanelView", () => {
  it("carregando: so esqueleto", () => {
    renderView({ entitlements: undefined });
    expect(screen.getByLabelText("Carregando uso e fatura")).toBeTruthy();
  });

  it("sem permissao", () => {
    renderView({ canView: false });
    expect(screen.getByText("Você não tem acesso a esta página")).toBeTruthy();
  });

  it("entitlements null (nao e membro) nao mostra painel", () => {
    renderView({ entitlements: null });
    expect(screen.getByText("Sua conta ainda não tem um plano")).toBeTruthy();
    expect(screen.queryByText("Uso do mês")).toBeNull();
  });

  it("legacy nao mostra nada de plano", () => {
    renderView({ entitlements: ent({ mode: "legacy", planId: null, planLabel: null }) });
    expect(screen.getByText("Sua conta ainda não tem um plano")).toBeTruthy();
    expect(screen.queryByText("Uso do mês")).toBeNull();
  });

  it("plano atual mostra a composição de canais e o total mensal", () => {
    renderView({ entitlements: ent({ planId: "profissional", pricing: { listMonthlyBrl: 734, priceLock: null } as Entitlements["pricing"] }), channelUsage: { channels: { active: 2, limit: 5, truncated: false }, aiGroups: { used: 0, limit: 10, truncated: false } } });
    expect(screen.getByText("5 canais (3 incluídos + 2 extras)")).toBeTruthy();
    expect(screen.getByText(/Total: R\$\s*734,00 por mês/)).toBeTruthy();
    expect(screen.queryByText(/Tabela:/)).toBeNull();
    expect(screen.queryByText(/Grupos com IA: /)).toBeNull();
  });

  it("Essencial: Grupos com IA contratado ou não", () => {
    const usage = (groups: number): ChannelAndGroupUsage => ({ channels: { active: 1, limit: 1, truncated: false }, aiGroups: { used: 0, limit: groups, truncated: false } });
    const { unmount } = renderView({ entitlements: ent({ planId: "essencial", planLabel: "Essencial" }), channelUsage: usage(0) });
    expect(screen.getByText("Grupos com IA: não contratado")).toBeTruthy();
    unmount();
    renderView({ entitlements: ent({ planId: "essencial", planLabel: "Essencial" }), channelUsage: usage(5) });
    expect(screen.getByText("Grupos com IA: contratado")).toBeTruthy();
  });

  it("assinatura encerrada: sem tabela, composição nem medidores do plano antigo", () => {
    renderView({ entitlements: ent({ mode: "canceled", pricing: { listMonthlyBrl: 734, priceLock: null } as Entitlements["pricing"] }) });
    expect(screen.getByText("Assinatura encerrada")).toBeTruthy();
    expect(screen.queryByText(/Total: R\$/)).toBeNull();
    expect(screen.queryByText(/canais \(/)).toBeNull();
    expect(screen.queryByText("Uso do mês")).toBeNull();
  });

  it("modo leitura: sem medidores nem limites do plano", () => {
    renderView({ entitlements: ent({ mode: "read_only", readOnly: true }) });
    expect(screen.queryByText("Uso do mês")).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("limite 0: sem barra nem porcentagem, 'Não incluído no plano'", () => {
    renderView({ channelUsage: { channels: { active: 1, limit: 1, truncated: false }, aiGroups: { used: 0, limit: 0, truncated: false } } });
    expect(screen.getByText("Não incluído no plano")).toBeTruthy();
    expect(screen.getByText(/Contrate o add-on Grupos com IA/)).toBeTruthy();
    expect(screen.queryByRole("meter", { name: /Grupos com IA/ })).toBeNull();
  });

  it("plano ativo: medidores, estimativa, creditos e historico vazio", () => {
    renderView({});
    expect(screen.getByText("Profissional")).toBeTruthy();
    const meter = screen.getByRole("meter", { name: /Atendimentos IA/ });
    expect(meter.getAttribute("aria-valuenow")).toBe("850");
    expect(screen.getByText(/85% · Perto do limite/)).toBeTruthy();
    expect(screen.getByText(/Estimativa de fechamento/)).toBeTruthy();
    expect(screen.getByText(/O ciclo fecha às 21h do último dia/)).toBeTruthy();
    expect(screen.getByText("Total estimado")).toBeTruthy();
    expect(screen.getByText(/Saldo:/)).toBeTruthy();
    expect(screen.getByText("Vence em breve")).toBeTruthy();
    expect(screen.getByText("O histórico aparece depois do primeiro mês completo.")).toBeTruthy();
    expect(screen.getByText("extrato")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Assinar plano" })).toBeTruthy();
    expect(screen.getByText("faturas")).toBeTruthy();
  });

  it("teste: dias restantes calculados no front e sem fatura", () => {
    renderView({
      entitlements: ent({ mode: "trial", trialEndsAt: NOW + 12 * DAY - 1000 }),
      summary: { ...summary, mode: "trial", estimate: null },
    });
    expect(screen.getByText("Faltam 12 dias do teste grátis.")).toBeTruthy();
    expect(screen.getByText("Durante o teste grátis não há fatura.")).toBeTruthy();
  });

  it("teste com cartão mostra trialEndsAt, não a carência", () => {
    renderView({
      entitlements: ent({ mode: "trial", trialEndsAt: NOW + 4 * DAY, cardGraceUntil: NOW + 7 * DAY - 1000 }),
      summary: { ...summary, mode: "trial", estimate: null },
    });
    expect(screen.getByText("Faltam 4 dias do teste grátis.")).toBeTruthy();
  });

  it("slot do banner do checkout aparece acima do plano", () => {
    renderView({ banner: <div>retorno do checkout</div> });
    expect(screen.getByText("retorno do checkout")).toBeTruthy();
  });

  it("past_due e read_only mostram aviso", () => {
    const { unmount } = renderView({ entitlements: ent({ mode: "past_due" }) });
    expect(screen.getByText(/pagamento pendente/)).toBeTruthy();
    unmount();
    renderView({ entitlements: ent({ mode: "read_only", readOnly: true }) });
    expect(screen.getByText(/em só leitura/)).toBeTruthy();
  });

  it("assinatura aguardando o 1º pagamento e fatura em atraso", () => {
    const sub = (paymentStatus: "pending" | "overdue" | "ok") => ({
      billingCycle: "monthly" as const,
      paymentStatus,
      provider: "asaas" as const,
      hasSubscription: true,
    });
    const { unmount } = renderView({ entitlements: ent({ mode: "trial", subscription: sub("pending") }) });
    expect(screen.getByText(/Aguardando o pagamento da 1ª fatura/)).toBeTruthy();
    unmount();
    const o = renderView({ entitlements: ent({ mode: "active", subscription: sub("overdue") }) });
    expect(screen.getByText(/fatura em atraso/)).toBeTruthy();
    o.unmount();
    renderView({ entitlements: ent({ mode: "active", subscription: sub("ok") }) });
    expect(screen.queryByText(/Aguardando o pagamento/)).toBeNull();
    expect(screen.queryByText(/fatura em atraso/)).toBeNull();
  });

  it("Abrir fatura no aviso do 1º pagamento e no de atraso; sem link, sem botão", () => {
    const sub = (paymentStatus: "pending" | "overdue") => ({
      billingCycle: "monthly" as const,
      paymentStatus,
      provider: "asaas" as const,
      hasSubscription: true,
    });
    const a = renderView({ entitlements: ent({ mode: "trial", subscription: sub("pending") }), openInvoiceUrl: "https://www.asaas.com/i/1" });
    const link = screen.getByRole("link", { name: /Abrir fatura/ });
    expect(link.getAttribute("href")).toBe("https://www.asaas.com/i/1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText(/Aguardando o pagamento da 1ª fatura/).closest("div")?.contains(link)).toBe(true);
    a.unmount();
    const b = renderView({ entitlements: ent({ mode: "past_due", subscription: sub("overdue") }), openInvoiceUrl: "https://www.asaas.com/i/2" });
    expect(screen.getByRole("link", { name: /Abrir fatura/ }).getAttribute("href")).toBe("https://www.asaas.com/i/2");
    b.unmount();
    const c = renderView({ entitlements: ent({ mode: "trial", subscription: sub("pending") }), openInvoiceUrl: null });
    expect(screen.queryByRole("link", { name: /Abrir fatura/ })).toBeNull();
    c.unmount();
    renderView({ entitlements: ent({ mode: "active" }), openInvoiceUrl: "https://x" });
    expect(screen.queryByRole("link", { name: /Abrir fatura/ })).toBeNull();
  });

  it("priceLock aparece no plano", () => {
    renderView({
      entitlements: ent({ pricing: { listMonthlyBrl: 497, priceLock: { kind: "founder", discountPct: 30 } } }),
    });
    expect(screen.getByText("Preço de fundador: 30% de desconto")).toBeTruthy();
  });
});

describe("OverageCardView", () => {
  it("teste grátis: recusado com o motivo e switch desabilitado", () => {
    render(
      <OverageCardView
        {...baseOverage}
        eligibility={{ canEnable: false, reason: "O excedente fica disponível depois que você contrata um plano." }}
      />,
    );
    expect(screen.getByRole("switch").hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/depois que você contrata um plano/)).toBeTruthy();
  });

  it("sem settings:manage: desabilitado e pede administrador", () => {
    render(<OverageCardView {...baseOverage} canManage={false} />);
    expect(screen.getByRole("switch").hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Peça a um administrador/)).toBeTruthy();
  });

  it("ligar chama onToggle; aceite mostra o texto e confirma", () => {
    const onToggle = vi.fn();
    const onConfirm = vi.fn();
    render(
      <OverageCardView
        {...baseOverage}
        onToggle={onToggle}
        onConfirm={onConfirm}
        confirmOpen
        confirmText="Você será cobrado R$ 0,49 por atendimento IA além da franquia do plano, até o teto de R$ 250 por mês."
      />,
    );
    fireEvent.click(screen.getByRole("switch"));
    expect(onToggle).toHaveBeenCalledWith(true);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/R\$ 0,49 por atendimento IA além da franquia/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Aceitar e salvar" }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it("erro do teto e cobertura do teto", () => {
    const { unmount } = render(<OverageCardView {...baseOverage} capInput="x" capError="Informe o teto em reais, por exemplo 250." />);
    expect(screen.getByText("Informe o teto em reais, por exemplo 250.")).toBeTruthy();
    unmount();
    render(<OverageCardView {...baseOverage} capInput="250" parsedCapBrl={250} />);
    expect(screen.getByText(/vão até 510 atendimentos a mais/)).toBeTruthy();
  });
});

describe("AttendancesStatementView", () => {
  it("lista, rotulos e carregar mais", () => {
    const onLoadMore = vi.fn();
    render(
      <AttendancesStatementView
        month="2026-11"
        status="CanLoadMore"
        onLoadMore={onLoadMore}
        rows={[
          { id: "1", contactLabel: "Ana Souza", billing: "overage", firstAt: NOW, unitPriceBrlCents: 49 },
          { id: "2", contactLabel: "AS", billing: "suggest_only", firstAt: NOW, unitPriceBrlCents: null },
        ]}
      />,
    );
    expect(screen.getByText("Excedente")).toBeTruthy();
    expect(screen.getByText("Só sugestão")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(onLoadMore).toHaveBeenCalled();
  });

  it("vazio", () => {
    render(<AttendancesStatementView month="2026-11" status="Exhausted" rows={[]} onLoadMore={noop} />);
    expect(screen.getByText(/Nenhum atendimento IA em/)).toBeTruthy();
  });
});
