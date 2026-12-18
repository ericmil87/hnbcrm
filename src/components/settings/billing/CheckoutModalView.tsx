import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { billingPhoneError, formatBrPhone } from "@/lib/billingPhone";
import { quoteConfirmLabel, quoteNotice, cardDeclinedText, type UpgradeQuote } from "@/lib/upgradeQuote";
import { cardUiCanSubmit, effectiveMethod, formatChargeDay, safeAsaasUrl, safeHttpsUrl, submitLabel } from "@/lib/checkoutForm";
import { CreditCard, ExternalLink, Info, QrCode } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { extrasPreservingTotal } from "@/lib/channelsPlan";
import { EMPTY_ADDRESS, type AddressLookupState } from "@/lib/billingAddress";
import { BillingAddressFields } from "./BillingAddressFields";
import { ChannelsStepper } from "./ChannelsStepper";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import {
  CHECKOUT_PLANS,
  formatCpfCnpj,
  type CheckoutCycle,
  type CheckoutErrors,
  type CheckoutForm,
  type CheckoutPlan,
  type CheckoutSummary,
  type SummaryLine,
} from "@/lib/checkoutForm";
import { formatMoney } from "@/lib/format";
import { LEGAL_ENTITY } from "@/lib/legalEntity";
import { cn } from "@/lib/utils";
import { GROUPS_ADDON_BRL, PLANS, type PlanKey } from "../../../../convex/lib/plans";
import {
  changeKindLabel,
  changeNotice,
  planChangeKind,
  type ChangeKind,
  type SubscriptionCycle,
} from "@/lib/subscriptionManagement";

export const SALES_EMAIL = LEGAL_ENTITY.email;
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const PAYMENT_NOTE = `Pagamento por Pix, boleto ou cartão na página segura do Asaas. A nota fiscal sai em nome da ${LEGAL_ENTITY.name} após a confirmação.`;

const brl = (v: number) => formatMoney(v, "BRL", { fractionDigits: v % 1 === 0 ? 0 : 2 });

const CYCLE_OPTIONS = defineCopy(() => [
  { value: "monthly", label: t`Mensal` },
  { value: "yearly", label: t`Anual (2 meses grátis)` },
]);

/** Modo troca de plano (assinatura ativa): sem dados de cobrança, com upgrade/downgrade por plano. */
export interface ChangePlanContext {
  currentPlan: PlanKey;
  currentCycle: SubscriptionCycle;
  /** Início do downgrade (próxima renovação), se o servidor informar. */
  effectiveAt: number | null;
  /** Upgrade/downgrade decidido pelo servidor (`previewCheckout` modo troca); vence a regra local. */
  selectedKind?: ChangeKind | null;
  /** Cotação do servidor (pró-rata); ausente = texto de hoje. */
  quote?: UpgradeQuote | null;
  /** O cartão recusou a cobrança do upgrade (R$ cobrado, se houver). */
  declined?: { amountBrl: number | null; message?: string | null } | null;
  /** "Trocar cartão" na mensagem de recusa. */
  onChangeCard?: () => void;
  /** Forma de pagamento da assinatura atual (texto do upgrade no cartão). */
  paymentMethod?: "card" | "invoice" | null;
}

export interface CheckoutModalViewProps {
  change?: ChangePlanContext;
  open: boolean;
  onClose: () => void;
  form: CheckoutForm;
  onChange: (patch: Partial<CheckoutForm>) => void;
  errors: CheckoutErrors;
  /** Mostra os erros dos campos (depois da primeira tentativa de enviar). */
  showErrors: boolean;
  summary: CheckoutSummary | null;
  /** O valor veio do servidor (`previewCheckout`); `false` = estimativa local de exibição. */
  /** Linhas mensais do resumo (servidor). */
  summaryLines: SummaryLine[];
  /** Recusa da prévia (ex.: plano ativo): mostrada como aviso e trava o envio. */
  refusal: string | null;
  summaryFromServer: boolean;
  /** Consultando o servidor (o formulário mudou): mostra "Calculando…". */
  summaryLoading: boolean;
  submitting: boolean;
  serverError: string | null;
  /** Aviso (não é erro): ex.: pagamento recebido e em processamento. */
  notice: string | null;
  /** Fatura criada: nota sobre o preço (ex.: preço especial da conta). */
  priceNote: string | null;
  /** Depois de criada: link da 1ª fatura (a aba pode ter sido bloqueada). */
  invoiceUrl: string | null;
  created: boolean;
  onSubmit: () => void;
  /** Formas de pagamento do servidor (`previewCheckout.methods`); `card` ligado = modal com cartão. */
  methods?: { card: boolean; invoice: boolean };
  /** 1ª cobrança (AAAA-MM-DD) devolvida pela prévia. */
  firstChargeOn?: string | null;
  /** Em teste: a 1ª cobrança é no fim do teste. */
  inTrial?: boolean;
  /** Depois de criada no cartão: página segura do Asaas (a aba pode não ter aberto). Nunca guardada. */
  checkoutUrl?: string | null;
  /** Busca do CEP do endereço de cobrança (só no cartão). */
  addressLookup?: AddressLookupState;
  /** Stepper de canais: só quando o servidor indica o fluxo novo (a flag do cartão para a org). */
  features?: { channelsStepper?: boolean };
}

export function CheckoutModalView(p: CheckoutModalViewProps) {
  const err = (k: keyof CheckoutErrors) => (p.showErrors ? p.errors[k] : undefined);
  const change = p.change;
  const kindFor = (plan: PlanKey): ChangeKind | null =>
    change ? planChangeKind({ plan: change.currentPlan, cycle: change.currentCycle }, { plan, cycle: p.form.cycle }) : null;
  const selectedKind = change ? (change.selectedKind ?? kindFor(p.form.plan)) : null;
  const notice = change?.quote ? quoteNotice(change.quote) : change && selectedKind ? changeNotice(selectedKind, { chargeBrl: p.summary?.chargeBrl ?? null, effectiveAt: change.effectiveAt, paymentMethod: change.paymentMethod }) : null;
  const cardUi = !change && p.methods?.card === true;
  const method = effectiveMethod(p.form);
  const stepper = p.features?.channelsStepper === true;
  // O celular só é pedido no cartão (o servidor exige com `method: "card"`).
  const phoneField = cardUi;
  // Só há "diferença proporcional" quando a troca cobra algo hoje.
  const chargesToday = change?.quote ? change.quote.timing === "now" && !change.quote.belowMinimum && change.quote.prorataBrl > 0 : false;
  const firstCharge = formatChargeDay(p.firstChargeOn);
  const title = p.created ? (safeAsaasUrl(p.checkoutUrl) ? t`Página de pagamento` : t`Fatura criada`) : change ? t`Trocar plano` : t`Assinar plano`;
  const precoGrupos = brl(GROUPS_ADDON_BRL);
  const maxGrupos = String(PLANS.essencial.groupsAddonMax);
  const mailtoVendas = `mailto:${SALES_EMAIL}`;
  const valorHoje = p.summary ? brl(p.summary.chargeBrl) : "";
  const mesesPagos = p.summary?.yearly?.paidMonths;
  const mesesGratis = p.summary?.yearly?.freeMonths;
  const precoMensal = p.summary ? brl(p.summary.monthlyBrl) : "";
  const precoTabela = p.summary ? brl(p.summary.listMonthlyBrl) : "";
  const termosHref = change ? "/termos#troca-de-plano" : "/termos";
  return (
    <Modal open={p.open} onClose={p.onClose} title={title}>
      {p.created && safeAsaasUrl(p.checkoutUrl) ? (
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">
            <Trans>Estamos levando você à página segura do Asaas para informar o cartão. Se ela não abrir, use o botão abaixo.</Trans>
          </p>
          <a
            href={safeAsaasUrl(p.checkoutUrl) ?? undefined}
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <Trans>Abrir página de pagamento</Trans>
            <ExternalLink size={16} aria-hidden="true" />
          </a>
          <p className="text-caption text-text-muted"><Trans>Os dados do cartão não passam pelo HNBCRM.</Trans></p>
          <div>
            <Button variant="secondary" onClick={p.onClose}>
              <Trans>Fechar</Trans>
            </Button>
          </div>
        </div>
      ) : p.created ? (
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">
            {change ? <Trans>A fatura da troca foi criada. Pague pela página do Asaas; o plano muda assim que o pagamento for confirmado.</Trans> : <Trans>A primeira fatura foi criada. Pague pela página do Asaas; o plano é liberado assim que o pagamento for confirmado.</Trans>}
          </p>
          {safeHttpsUrl(p.invoiceUrl) ? (
            <a
              href={safeHttpsUrl(p.invoiceUrl) ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Trans>Abrir fatura</Trans>
              <ExternalLink size={16} aria-hidden="true" />
            </a>
          ) : (
            <p className="text-sm text-text-secondary"><Trans>O link da fatura vai aparecer em "Faturas" daqui a pouco.</Trans></p>
          )}
          {p.priceNote && <p className="text-sm text-text-secondary">{p.priceNote}</p>}
          <p className="text-caption text-text-muted">{PAYMENT_NOTE}</p>
          <Button variant="secondary" onClick={p.onClose}>
            <Trans>Fechar</Trans>
          </Button>
        </div>
      ) : (
        <form
          className="space-y-5"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            p.onSubmit();
          }}
        >
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-text-secondary"><Trans>Plano</Trans></legend>
            {CHECKOUT_PLANS.map((k) => {
              const selected = p.form.plan === k;
              const kind = kindFor(k);
              const isCurrent = kind === "same";
              return (
                <label
                  key={k}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-card border p-3",
                    selected ? "border-brand-500 bg-brand-500/10" : "border-border bg-surface-raised hover:bg-surface-overlay",
                  )}
                >
                  <span className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="checkout-plan"
                      value={k}
                      checked={selected}
                      disabled={isCurrent}
                      onChange={() =>
                        p.onChange({
                          plan: k as CheckoutPlan,
                          ...(stepper
                            ? {
                                // Troca de plano: mantém o total já em uso; ao assinar, só se a pessoa mexeu no stepper.
                                extraChannels: change || p.form.extraTouched ? extrasPreservingTotal(p.form.plan, p.form.extraChannels ?? 0, k) : 0,
                              }
                            : {}),
                        })
                      }
                      className="h-4 w-4 accent-brand-600"
                    />
                    <span className="text-sm font-medium text-text-primary">{PLANS[k].label}</span>
                    {kind && <span className="text-caption text-text-muted">{changeKindLabel(kind)}</span>}
                  </span>
                  {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação) */}
                  <span className="text-sm tabular-nums text-text-secondary">{brl(PLANS[k].monthlyBrl)}/mês</span>
                </label>
              );
            })}
            <p className="text-caption text-text-muted">
              <Trans>Plano Empresa é por contrato: <a href={mailtoVendas} className="text-brand-400 underline underline-offset-2">fale com a gente</a> ({SALES_EMAIL}).</Trans>
            </p>
          </fieldset>

          <div>
            <p className="mb-1 text-sm font-medium text-text-secondary"><Trans>Ciclo</Trans></p>
            <SegmentedControl
              ariaLabel={t`Ciclo de cobrança`}
              value={p.form.cycle}
              onValueChange={(v) => p.onChange({ cycle: v === "yearly" ? "yearly" : ("monthly" as CheckoutCycle) })}
              options={CYCLE_OPTIONS}
            />
          </div>

          {stepper && (
            <ChannelsStepper
              plan={p.form.plan}
              extra={p.form.extraChannels ?? 0}
              groupsAddon={p.form.groupsAddon}
              showHint={p.form.extraTouched === true}
              excludePlan={change?.currentPlan}
              onChange={(extraChannels) => p.onChange({ extraChannels, extraTouched: true })}
            />
          )}

          {p.form.plan === "essencial" && (
            <Switch
              label={stepper ? t`Grupos com IA (+ ${precoGrupos}/mês)` : t`Add-on Grupos (+ ${precoGrupos}/mês)`}
              description={t`Até ${maxGrupos} grupos com IA e publicações agendadas.`}
              checked={p.form.groupsAddon}
              onCheckedChange={(groupsAddon) => p.onChange({ groupsAddon })}
            />
          )}

          {notice && (
            <p role="status" className="rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-primary">
              {notice}
            </p>
          )}

          {cardUi && (
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium text-text-secondary"><Trans>Como pagar</Trans></legend>
              <label
                className={cn(
                  "flex min-h-11 cursor-pointer items-start gap-3 rounded-card border p-3",
                  method === "card" ? "border-brand-500 bg-brand-500/10" : "border-border bg-surface-raised hover:bg-surface-overlay",
                )}
              >
                <input
                  type="radio"
                  name="checkout-method"
                  value="card"
                  checked={method === "card"}
                  onChange={() => p.onChange({ method: "card" })}
                  className="mt-1 h-4 w-4 accent-brand-600"
                />
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text-primary">
                    <CreditCard size={16} aria-hidden="true" />
                    <Trans>Cartão de crédito · renovação automática</Trans>
                    <Badge variant="brand"><Trans>Recomendado</Trans></Badge>
                  </span>
                  <span className="block text-caption text-text-secondary">
                    <Trans>Cobrança automática: você não precisa lembrar. Cancele quando quiser no painel.</Trans>
                  </span>
                </span>
              </label>
              {p.form.cycle === "yearly" ? (
                <label
                  className={cn(
                    "flex min-h-11 cursor-pointer items-start gap-3 rounded-card border p-3",
                    method === "invoice" ? "border-brand-500 bg-brand-500/10" : "border-border bg-surface-raised hover:bg-surface-overlay",
                  )}
                >
                  <input
                    type="radio"
                    name="checkout-method"
                    value="invoice"
                    checked={method === "invoice"}
                    onChange={() => p.onChange({ method: "invoice" })}
                    className="mt-1 h-4 w-4 accent-brand-600"
                  />
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-text-primary">
                    <QrCode size={16} aria-hidden="true" />
                    <Trans>Pix ou boleto · um pagamento por ano</Trans>
                  </span>
                </label>
              ) : method === "card" ? (
                <button
                  type="button"
                  className="inline-flex min-h-9 items-center text-caption text-text-muted underline underline-offset-2 hover:text-text-primary coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  onClick={() => p.onChange({ method: "invoice", manualPaymentAck: false })}
                >
                  <Trans>Não pode usar cartão? Pagar por Pix ou boleto</Trans>
                </button>
              ) : (
                <div className="space-y-3 rounded-card border border-border bg-surface-sunken p-3 text-sm">
                  <p className="flex items-center gap-2 font-medium text-text-primary">
                    <Info size={16} className="text-semantic-info" aria-hidden="true" />
                    <Trans>Pix ou boleto no mensal</Trans>
                  </p>
                  <p className="text-text-secondary">
                    <Trans>Você recebe uma fatura todo mês e precisa pagar cada uma. Se esquecer, a conta fica em atraso.</Trans>
                  </p>
                  <Switch
                    label={t`Vou pagar a fatura todo mês`}
                    checked={p.form.manualPaymentAck === true}
                    onCheckedChange={(manualPaymentAck) => p.onChange({ manualPaymentAck })}
                  />
                  <Button type="button" variant="secondary" size="sm" onClick={() => p.onChange({ method: "card", manualPaymentAck: false })}>
                    <Trans>Voltar ao cartão</Trans>
                  </Button>
                </div>
              )}
              {p.inTrial && (
                <p className="text-caption text-text-muted">
                  {p.summary ? <Trans>Você paga hoje {valorHoje} e o plano começa agora. O teste grátis termina quando o pagamento for confirmado.</Trans> : <Trans>Você paga hoje e o plano começa agora. O teste grátis termina quando o pagamento for confirmado.</Trans>}
                </p>
              )}
            </fieldset>
          )}

          {!change && (
          <div className="space-y-3">
            <Input
              id="checkout-name"
              label={t`Nome ou razão social`}
              autoComplete="organization"
              value={p.form.billingName}
              error={err("billingName")}
              onChange={(e) => p.onChange({ billingName: e.target.value })}
            />
            <Input
              id="checkout-document"
              label={t`CPF ou CNPJ`}
              inputMode="numeric"
              autoComplete="off"
              className="tabular-nums"
              value={p.form.document}
              error={err("document")}
              onChange={(e) => p.onChange({ document: formatCpfCnpj(e.target.value) })}
            />
            <Input
              id="checkout-email"
              label={t`E-mail financeiro`}
              type="email"
              autoComplete="email"
              value={p.form.billingEmail}
              error={err("billingEmail")}
              onChange={(e) => p.onChange({ billingEmail: e.target.value })}
            />
            {phoneField && (
              <Input
                id="checkout-phone"
                label={t`Celular (WhatsApp)`}
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                className="tabular-nums"
                value={p.form.phone ?? ""}
                error={p.showErrors ? billingPhoneError(p.form.phone ?? "", cardUi && method === "card") : undefined}
                onChange={(e) => p.onChange({ phone: formatBrPhone(e.target.value) })}
              />
            )}
            {cardUi && method === "card" && (
              <BillingAddressFields
                value={p.form.address ?? EMPTY_ADDRESS}
                onChange={(address) => p.onChange({ address })}
                lookup={p.addressLookup ?? null}
                showErrors={p.showErrors}
              />
            )}
          </div>
          )}

          {p.summary && (
            <div className="rounded-card border border-border bg-surface-sunken p-3 text-sm" aria-live="polite">
              <p className="flex items-center justify-between gap-3 text-text-primary tabular-nums">
                <span>{p.form.cycle === "yearly" ? <Trans>Cobrança anual</Trans> : <Trans>Cobrança mensal</Trans>}</span>
                <strong>{brl(p.summary.chargeBrl)}</strong>
              </p>
              {p.summaryLines.length > 0 && (
                <ul className="mb-1 mt-1 space-y-0.5 text-caption text-text-muted tabular-nums" aria-label={p.form.cycle === "yearly" ? t`Composição por mês (equivalente mensal)` : t`Composição por mês`}>
                  {p.form.cycle === "yearly" && <li className="list-none text-text-secondary"><Trans>Composição, equivalente por mês:</Trans></li>}
                  {p.summaryLines.map((l) => (
                    <li key={l.id} className="flex items-center justify-between gap-3">
                      <span>{l.label}</span>
                      {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação) */}
                      <span>{brl(l.amountBrl)}/mês</span>
                    </li>
                  ))}
                </ul>
              )}
              {p.summary.yearly && (
                <p className="text-caption text-text-muted tabular-nums">
                  <Trans>Você paga {mesesPagos} meses e usa 12 ({mesesGratis} grátis). Equivale a {precoMensal}/mês.</Trans>
                </p>
              )}
              {p.summary.lockApplied && (
                <p className="text-caption text-text-muted tabular-nums">
                  <Trans>Preço combinado aplicado (tabela: {precoTabela}/mês).</Trans>
                </p>
              )}
              {cardUi && !p.inTrial && firstCharge && (
                <p className="mt-1 flex items-center justify-between gap-3 text-text-primary tabular-nums">
                  <span><Trans>Primeira cobrança: {firstCharge}</Trans></span>
                  <strong>{brl(p.summary.chargeBrl)}</strong>
                </p>
              )}
              <p className="mt-1 text-caption text-text-muted" aria-busy={p.summaryLoading}>
                {p.summaryLoading
                  ? <Trans>Calculando…</Trans>
                  : p.summaryFromServer
                    ? <Trans>Valor calculado pelo servidor.</Trans>
                    : <Trans>Estimativa: o valor final é confirmado ao criar a fatura.</Trans>}
              </p>
            </div>
          )}

          {p.refusal && (
            <p role="status" className="rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary">
              {p.refusal}
            </p>
          )}
          {p.notice && (
            <p role="status" className="rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary">
              {p.notice}
            </p>
          )}
          {change?.declined && (
            <p role="alert" className="text-sm text-semantic-error">
              {change.declined.message ?? cardDeclinedText(change.declined.amountBrl)}{" "}
              {change.onChangeCard && (
                <button type="button" className="min-h-11 underline underline-offset-2 coarse:min-h-11" onClick={change.onChangeCard}>
                  <Trans>Trocar cartão</Trans>
                </button>
              )}
            </p>
          )}
          {p.serverError && (
            <p role="alert" className="text-sm text-semantic-error">
              {p.serverError}
            </p>
          )}

          {cardUi && method === "card" ? (
            <p className="text-caption text-text-muted">
              {p.form.cycle === "yearly" ? <Trans>Você vai para a página segura do Asaas para informar o cartão. Os dados do cartão não passam pelo HNBCRM. A cobrança se repete todo ano até você cancelar em Configurações › Uso e fatura.</Trans> : <Trans>Você vai para a página segura do Asaas para informar o cartão. Os dados do cartão não passam pelo HNBCRM. A cobrança se repete todo mês até você cancelar em Configurações › Uso e fatura.</Trans>}
            </p>
          ) : change?.paymentMethod === "card" ? (
            <p className="text-caption text-text-muted"><Trans>A cobrança é feita no cartão cadastrado.</Trans></p>
          ) : (
            <p className="text-caption text-text-muted">{PAYMENT_NOTE}</p>
          )}
          <p className="text-caption text-text-muted">
            {change ? (chargesToday ? <Trans>A diferença é proporcional aos dias que faltam no ciclo. Veja os <a href={termosHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-brand-400 underline underline-offset-2 coarse:min-h-11">Termos de uso</a>.</Trans> : <Trans>Veja os <a href={termosHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-brand-400 underline underline-offset-2 coarse:min-h-11">Termos de uso</a>.</Trans>) : <Trans>Ao continuar, você aceita os <a href={termosHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-brand-400 underline underline-offset-2 coarse:min-h-11">Termos de uso</a>.</Trans>}
          </p>
          <div className="flex gap-3">
            <Button type="button" variant="secondary" className="min-h-11 flex-1" onClick={p.onClose}>
              <Trans>Cancelar</Trans>
            </Button>
            <Button type="submit" className="min-h-11 flex-1" loading={p.submitting} disabled={p.refusal !== null || p.summaryLoading || selectedKind === "same" || (cardUi && !cardUiCanSubmit(p.form))}>
              {change ? (change.quote ? quoteConfirmLabel(change.quote) : selectedKind === "upgrade" ? t`Confirmar e ir para o pagamento` : t`Confirmar troca`) : cardUi ? submitLabel(p.form) : t`Ir para o pagamento`}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
