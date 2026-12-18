import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { toast } from "sonner";
import { formatDayUtc } from "@/lib/format";
import { METHOD_CHANGE_HINT, type SubscriptionCycle } from "@/lib/subscriptionManagement";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { Button, buttonClassName } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import {
  EMPTY_CHECKOUT_FORM,
  applyPrefill,
  canStartCheckout,
  isPaymentProcessingMessage,
  summaryFromPreview,
  priceSourceNote,
  checkoutButtonLabel,
  checkoutSummary,
  effectiveMethod,
  safeAsaasUrl,
  toCheckoutArgs,
  validateCheckoutForm,
  type CheckoutForm,
} from "@/lib/checkoutForm";
import { changePlanMailto } from "@/lib/billingPanel";
import type { PriceLock } from "../../../../convex/lib/billingMath";
import type { PlanKey } from "../../../../convex/lib/plans";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { goToCheckout } from "./goToCheckout";
import { track } from "@/lib/analytics";
import { billingPhoneError } from "@/lib/billingPhone";
import {
  EMPTY_ADDRESS,
  cepDigits,
  lookupFor,
  lookupFromPrefill,
  lookupView,
  validateAddress,
  type AddressLookupState,
} from "@/lib/billingAddress";
import { clampExtraChannels } from "@/lib/channelsPlan";
import { quoteFromPreview } from "@/lib/upgradeQuote";
import { CheckoutModalView } from "./CheckoutModalView";

interface PlanCheckoutProps {
  organizationId: Id<"organizations">;
  mode: string;
  hasSubscription: boolean;
  planLabel: string | null;
  /** Plano e ciclo atuais (modo troca). */
  planId: PlanKey | null;
  currentCycle: SubscriptionCycle | null;
  /** Cancelamento agendado: o servidor recusa a troca até reativar. */
  canceling?: boolean;
  /** Forma de pagamento da assinatura atual (troca: upgrade no cartão vai ao checkout do Asaas). */
  paymentMethod?: "card" | "invoice" | null;
  /** Muda a cada "Tentar de novo" do banner do retorno: abre o modal de assinar. */
  openRequest?: number;
  /** Muda a cada pedido de "Adicionar canal" de fora (link da tela de números): abre com +1 canal. */
  addChannelRequest?: number;
  /** "Trocar cartão" na recusa: o painel abre a confirmação de troca de cartão. */
  onChangeCard?: () => void;
  /** O servidor indica o fluxo novo (flag do cartão da org): "Adicionar canal" e canais extras. */
  fairFlow?: boolean;
  /** Teste com a 1ª cobrança no cartão aguardando: sem botão de plano (só o aviso de pagamento do painel). */
  awaitingPayment?: boolean;
  /** Troca da forma de pagamento em curso: bloqueia trocar de plano. */
  methodChangePending?: boolean;
  priceLock: PriceLock | null;
  canManage: boolean;
  /** Relógio arredondado do painel (só decide se o preço combinado venceu). */
  now: number;
}

/**
 * Botão "Assinar plano"/"Trocar plano" do painel e o checkout (Asaas) em modal.
 *
 * Org `legacy` NÃO tem self-checkout, de propósito: o painel nem aparece para ela (o Eric
 * migra cada uma para um plano à mão), então este componente só existe com plano gravado.
 */
export function PlanCheckout({ organizationId, mode, hasSubscription, planLabel, planId, currentCycle, canceling = false, paymentMethod = null, openRequest = 0, addChannelRequest = 0, onChangeCard, fairFlow = false, awaitingPayment = false, methodChangePending = false, priceLock, canManage, now }: PlanCheckoutProps) {
  const startCheckout = useAction(api.billing.startCheckout);
  const changePlan = useAction(api.billing.changePlan);
  const lookupPostalCode = useAction(api.billing.lookupPostalCode);
  // Com assinatura ativa (ou em atraso) a troca é pelo painel; o Empresa é por contrato.
  const changeMode = hasSubscription && (mode === "active" || mode === "past_due") && planId !== null && planId !== "empresa";
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<CheckoutForm>(EMPTY_CHECKOUT_FORM);
  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [invoiceUrl, setInvoiceUrl] = useState<string | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [created, setCreated] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [priceNote, setPriceNote] = useState<string | null>(null);
  const [addressLookup, setAddressLookup] = useState<AddressLookupState>(null);
  const [declined, setDeclined] = useState<{ message: string | null; amountBrl: number | null } | null>(null);

  // Troca: começa no plano atual (o servidor diz o que é upgrade/downgrade ao escolher outro).
  const [addChannelPending, setAddChannelPending] = useState(false);
  const openModal = (addChannel = false) => {
    setAddChannelPending(addChannel);
    setForm((f) => ({ ...f, extraChannels: undefined, extraTouched: false }));
    if (changeMode) {
      setForm((f) => ({
        ...f,
        plan: planId === "essencial" || planId === "profissional" || planId === "escala" ? planId : f.plan,
        cycle: currentCycle === "yearly" ? "yearly" : "monthly",
      }));
    }
    setOpen(true);
  };

  useEffect(() => {
    if (addChannelRequest > 0 && fairFlow && canManage && changeMode && !canceling && !methodChangePending) openModal(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addChannelRequest]);

  useEffect(() => {
    if (openRequest > 0 && canManage) {
      if (changeMode && (canceling || methodChangePending)) return;
      openModal();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  // Dados de cobrança de um checkout anterior (só com o modal aberto e quem pode assinar).
  const prefill = useQuery(api.billing.getCheckoutPrefill, open && canManage && !changeMode ? { organizationId } : "skip");
  const prefilledRef = useRef(false);
  useEffect(() => {
    if (!open) {
      prefilledRef.current = false;
      return;
    }
    // Uma vez por abertura, e só nos campos ainda vazios (o usuário pode já ter começado a digitar).
    if (prefill !== undefined && !prefilledRef.current) {
      prefilledRef.current = true;
      setForm((f) => applyPrefill(f, prefill));
      // Endereço salvo: a busca já está feita (rua, bairro, cidade e UF vêm do que foi gravado).
      if (prefill?.billingAddress) setAddressLookup(lookupFromPrefill(prefill.billingAddress));
    }
  }, [open, prefill]);

  // Busca do CEP ao completar 8 dígitos (uma vez por CEP; a resposta de um CEP antigo é descartada).
  const cep = cepDigits(form.address?.postalCode ?? "");
  useEffect(() => {
    if (!open || cep.length !== 8) return;
    if (addressLookup?.cep === cep) return;
    let stale = false;
    setAddressLookup({ cep, phase: "loading" });
    lookupPostalCode({ organizationId, postalCode: cep })
      .then((result) => {
        if (!stale) setAddressLookup({ cep, phase: "done", result });
      })
      .catch(() => {
        if (!stale) setAddressLookup({ cep, phase: "done", result: { status: "unavailable" } });
      });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cep]);

  const errors = useMemo(() => validateCheckoutForm(form), [form]);
  // Valor do servidor (previewCheckout): só depende de plano/ciclo/add-on, não do que se digita.
  // O cálculo local fica como estimativa de exibição enquanto carrega.
  const previewArgs = useMemo(
    () => ({
      plan: form.plan,
      cycle: form.cycle,
      groupsAddon: form.plan === "essencial" && form.groupsAddon,
      ...(changeMode ? { mode: "change" as const } : {}),
      // Sem escolha ainda, o servidor usa os canais extras atuais da org.
      ...(form.extraChannels !== undefined ? { extraChannels: form.extraChannels } : {}),
    }),
    [form.plan, form.cycle, form.groupsAddon, form.extraChannels, changeMode],
  );
  const settledArgs = useDebouncedValue(previewArgs, 250);
  const preview = useQuery(
    api.billing.previewCheckout,
    open && organizationId ? { organizationId, ...settledArgs, now } : "skip",
  );
  const previewLoading = open && (settledArgs !== previewArgs || preview === undefined);
  const fromServer = preview !== undefined && settledArgs === previewArgs;
  const server = useMemo(
    () => (preview !== undefined ? summaryFromPreview(preview) : { summary: null, lines: [], refusal: null }),
    [preview],
  );
  // Troca de plano: upgrade/downgrade e data decididos pelo servidor (mesma regra do `changePlan`).
  const methods = preview && "methods" in preview ? (preview.methods ?? null) : null;
  const firstChargeOn = preview && "firstChargeOn" in preview ? (preview.firstChargeOn ?? null) : null;
  // O servidor só devolve `extraChannels` na prévia com o fluxo novo (flag do cartão) ligado.
  const fairServer = preview !== undefined && "extraChannels" in preview && preview.extraChannels !== undefined;
  const cardUi = !changeMode && methods?.card === true;
  const serverKind = preview && "changeKind" in preview ? (preview.changeKind ?? null) : null;
  const serverEffectiveAt = preview && "effectiveAt" in preview ? (preview.effectiveAt ?? null) : null;
  // Stepper: o que o usuário escolheu, ou o que o servidor considera hoje (troca) / zero (assinar).
  const serverExtra = preview && "extraChannels" in preview ? (preview.extraChannels ?? 0) : 0;
  const extraChannels = form.extraChannels ?? (changeMode ? serverExtra : 0);
  // "Adicionar canal": com o preview carregado, pré-seleciona o próximo canal (atuais + 1, no teto do plano).
  useEffect(() => {
    if (!addChannelPending || !fromServer || form.extraChannels !== undefined) return;
    setAddChannelPending(false);
    setForm((f) => ({ ...f, extraChannels: clampExtraChannels(f.plan, serverExtra + 1) }));
  }, [addChannelPending, fromServer, serverExtra, form.extraChannels, form.plan]);
  const summary = useMemo(
    () => checkoutSummary({ plan: form.plan, cycle: form.cycle, groupsAddon: form.groupsAddon, priceLock, now }),
    [form.plan, form.cycle, form.groupsAddon, priceLock, now],
  );

  if (!canStartCheckout(mode) && !changeMode) {
    // Sem assinatura self-service (venda manual) ou Empresa: trocar de plano é com a gente.
    // Link com estilo de botão (sem <Button> dentro de <a>).
    return (
      <a href={changePlanMailto(null, planLabel)} className={cn(buttonClassName("secondary", "md"), "w-full sm:w-auto")}>
        <Trans>Trocar plano</Trans>
      </a>
    );
  }

  const submit = async () => {
    setShowErrors(true);
    setServerError(null);
    setNotice(null);
    setDeclined(null);
    if (changeMode) {
      setSubmitting(true);
      try {
        const out = await changePlan({
          organizationId,
          plan: form.plan,
          cycle: form.cycle,
          groupsAddon: form.plan === "essencial" && form.groupsAddon ? true : undefined,
          ...(fairServer ? { extraChannels } : {}),
        });
        const when = out.effectiveAt != null ? formatDayUtc(out.effectiveAt) : null;
        if (out.status === undefined) {
          // Fluxo antigo (flag do cartão desligada): downgrade agendado, página do Asaas ou fatura.
          if (out.kind === "downgrade") {
            toast.success(when ? t`Troca agendada para ${when}` : t`Troca agendada`);
            close();
          } else if (out.checkoutUrl) {
            const asaasUrl = safeAsaasUrl(out.checkoutUrl);
            if (!asaasUrl) throw new Error("unsafe checkout url");
            setCheckoutUrl(asaasUrl);
            setCreated(true);
            goToCheckout(asaasUrl);
          } else {
            setInvoiceUrl(out.invoiceUrl);
            setCreated(true);
            if (out.invoiceUrl) window.open(out.invoiceUrl, "_blank", "noopener,noreferrer");
          }
        } else if (out.status === "declined") {
          setDeclined({ message: out.message ?? null, amountBrl: out.chargedCents != null ? out.chargedCents / 100 : null });
        } else if (out.status === "invoice") {
          setInvoiceUrl(out.invoiceUrl);
          setCreated(true);
          if (out.invoiceUrl) window.open(out.invoiceUrl, "_blank", "noopener,noreferrer");
        } else if (out.status === "processing") {
          toast.success(t`Confirmando o pagamento. O painel atualiza sozinho.`);
          close();
        } else if (out.status === "scheduled" || out.kind === "downgrade") {
          toast.success(when ? t`Troca agendada para ${when}` : t`Troca agendada`);
          close();
        } else {
          // paid / applied: o plano novo já vale.
          toast.success(t`Plano atualizado`);
          close();
        }
      } catch (e) {
        setServerError(mutationErrorMessage(e, t`Não foi possível trocar de plano. Tente de novo.`));
      } finally {
        setSubmitting(false);
      }
      return;
    }
    if (Object.keys(errors).length > 0) return;
    // Endereço de cobrança (só no cartão): CEP achado, número e, se faltarem, rua e bairro.
    if (
      cardUi &&
      effectiveMethod(form) === "card" &&
      Object.keys(validateAddress(form.address ?? EMPTY_ADDRESS, lookupView(lookupFor(addressLookup, form.address?.postalCode ?? "")))).length > 0
    ) {
      return;
    }
    // Celular (WhatsApp): obrigatório no cartão (o servidor valida de novo).
    if (billingPhoneError(form.phone ?? "", cardUi && effectiveMethod(form) === "card")) return;
    setSubmitting(true);
    try {
      const out = await startCheckout({ organizationId, ...toCheckoutArgs({ ...form, extraChannels }, { cardUi }) });
      track("checkout_started", { plan: form.plan, cycle: form.cycle, method: out.method === "card" ? "card" : "invoice" });
      const asaasUrl = safeAsaasUrl(out.checkoutUrl);
      if (out.method === "card" && asaasUrl) {
        // Cartão: página segura do Asaas na mesma aba; o link fica no modal se a navegação falhar.
        setCheckoutUrl(asaasUrl);
        setCreated(true);
        window.location.assign(asaasUrl);
        return;
      }
      if (out.method === "card") {
        setServerError(t`Não foi possível abrir a página de pagamento. Tente de novo.`);
        return;
      }
      setInvoiceUrl(out.invoiceUrl);
      setPriceNote(priceSourceNote(out.priceSource));
      setCreated(true);
      // Depois do await o navegador pode bloquear a aba: o link "Abrir fatura" fica no modal.
      if (out.invoiceUrl) window.open(out.invoiceUrl, "_blank", "noopener,noreferrer");
    } catch (e) {
      const message = mutationErrorMessage(e, t`Não foi possível criar a fatura. Tente de novo.`);
      // Pagamento já recebido e em processamento: aviso, não erro.
      if (isPaymentProcessingMessage(message)) setNotice(message);
      else setServerError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const close = () => {
    // Fatura criada: o form (documento e e-mail) não fica guardado para a próxima abertura.
    if (created) setForm(EMPTY_CHECKOUT_FORM);
    setOpen(false);
    setCreated(false);
    setInvoiceUrl(null);
    setCheckoutUrl(null);
    setServerError(null);
    setNotice(null);
    setPriceNote(null);
    setDeclined(null);
    setAddressLookup(null);
    setShowErrors(false);
  };

  return (
    <>
      {!awaitingPayment && (
      <div className="space-y-1">
        <Button
          variant={changeMode ? "secondary" : "primary"}
          className="w-full sm:w-auto"
          disabled={!canManage || (changeMode && (canceling || methodChangePending))}
          onClick={() => openModal()}
        >
          {changeMode ? t`Trocar plano` : mode === "canceled" ? t`Assinar de novo` : checkoutButtonLabel(hasSubscription)}
        </Button>
        {fairFlow && canManage && changeMode && !canceling && !methodChangePending && (
          <Button variant="ghost" size="sm" className="w-full sm:w-auto" onClick={() => openModal(true)}>
            <Trans>Adicionar canal</Trans>
          </Button>
        )}
        {mode === "trial" && !changeMode && !hasSubscription && (
          <p className="text-caption text-text-muted"><Trans>Trocar de plano e adicionar canais ficam disponíveis depois de assinar.</Trans></p>
        )}
        {!canManage && <p className="text-caption text-text-muted"><Trans>Peça a um administrador para assinar.</Trans></p>}
        {canManage && changeMode && methodChangePending && !canceling && <p className="text-caption text-text-muted">{METHOD_CHANGE_HINT}</p>}
        {canManage && changeMode && canceling && (
          <p className="text-caption text-text-muted"><Trans>Reative a assinatura para trocar de plano.</Trans></p>
        )}
      </div>
      )}
      <CheckoutModalView
        open={open}
        change={
          changeMode && planId
            ? {
                currentPlan: planId,
                currentCycle: currentCycle ?? "monthly",
                effectiveAt: fromServer ? serverEffectiveAt : null,
                selectedKind: fromServer ? serverKind : null,
                paymentMethod,
                quote: fromServer ? quoteFromPreview(preview) : null,
                declined,
                // "Trocar cartão": fecha o modal e o painel abre a confirmação de troca de cartão.
                onChangeCard: () => {
                  close();
                  onChangeCard?.();
                },
              }
            : undefined
        }
        onClose={close}
        form={{ ...form, extraChannels }}
        onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
        errors={errors}
        showErrors={showErrors}
        summary={fromServer ? server.summary : summary}
        summaryLines={server.lines}
        refusal={server.refusal}
        summaryFromServer={fromServer}
        summaryLoading={previewLoading}
        submitting={submitting}
        serverError={serverError}
        notice={notice}
        priceNote={priceNote}
        invoiceUrl={invoiceUrl}
        created={created}
        features={{ channelsStepper: fairServer }}
        methods={methods ?? undefined}
        firstChargeOn={firstChargeOn}
        inTrial={mode === "trial"}
        checkoutUrl={checkoutUrl}
        addressLookup={addressLookup}
        onSubmit={() => void submit()}
      />
    </>
  );
}
