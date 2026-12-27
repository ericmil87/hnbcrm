---
paths:
  - "convex/billing*.ts"
  - "convex/opsBilling.ts"
  - "convex/lib/plans.ts"
  - "convex/lib/entitlements*.ts"
  - "convex/lib/asaas*.ts"
  - "convex/lib/billing*.ts"
  - "convex/lib/checkout*.ts"
  - "convex/lib/cardCheckout.ts"
  - "convex/lib/planChange.ts"
  - "convex/lib/prorata.ts"
  - "convex/lib/refund.ts"
  - "convex/lib/readOnly.ts"
  - "convex/lib/usageMeter.ts"
  - "convex/lib/attendance*.ts"
  - "convex/lib/subscriptionDescription.ts"
  - "convex/lib/trialExtension.ts"
  - "convex/lib/vipAccount.ts"
  - "convex/lib/fileQuotas.ts"
  - "src/components/billing/**"
  - "src/components/settings/billing/**"
  - "src/lib/billing*.ts"
  - "src/lib/pricing*.ts"
  - "src/lib/checkoutForm.ts"
  - "src/lib/subscriptionManagement.ts"
  - "src/lib/upgradeQuote.ts"
  - "src/lib/usageProjection.ts"
  - "src/lib/channelsPlan.ts"
  - "src/hooks/useAccountReadOnly.ts"
---

# Planos, entitlements e medição

Leia `docs/architecture/billing.md` antes de mexer (ciclo de vida, cartão recorrente, checkout, webhook: seção "Detalhe movido das regras (billing.md)" no fim). Números: `convex/lib/plans.ts` (fonte única; o front importa, nunca copia). Serviços de vitrine (`SERVICES`) não entram em cobrança nem em entitlements.

- Ler o plano só por `resolveEntitlements`/`loadEntitlements` (`convex/lib/entitlements.ts`). Org sem `billing`, `legacy` ou sem plano = `gated:false`: todo gate novo precisa passar nesse caso sem mudar nada.
- Escrever `organizations.billing` ou `orgSubscriptions` só por `applySubscriptionChange`/`setBillingStatus` (`convex/lib/entitlementsOps.ts`); o cadastro usa `initialOrgBilling`. `source:"customer"` só mexe em `overage`; `source:"checkout"` só em campos de cobrança (nunca status/plano), salvo reembolso (`isRefundCancel`) e `isCardGraceClear`. Guard: `convex/entitlementsPort.test.ts`.
- "Avisar, não travar": gate de plano recusa só ação **nova**; nunca desliga o que já está ligado numa org pagante. `past_due` funciona como `active`. Convites e exportação nunca têm gate.
- Atendimento IA = contato distinto no mês, gravado por `recordAttendance` nos dois commits do atendente; nunca incrementar contador no claim. `agentRuns.billingClass` é decidida no claim; turno com `forceSuggest` nunca é `overage`/`credit`. Envio de campanha conta só por `bumpCampaignSends`.
- Contadores de uso em `orgUsageMonthly` (não em `aiUsageMonthly`, que daria OCC). `getMyEntitlements` é assinada em várias telas: lê só o doc da org; contagens e uso detalhado só em queries do painel "Uso e fatura".
- Nunca expor `billing` em queries que devolvem o doc da org (`getUserOrganizations` o omite). Preço/teto só para `settings:view`; nome de contato no extrato só com `contacts:view`, sem telefone/e-mail.
- Modo leitura (`read_only`/`canceled`/teste vencido): IA e envio param, inbound e exportação nunca. Gate novo reusa `lib/readOnly.ts` (`assertOutboundAllowed`, `assertPlanWritable`) e `internalSpendGate`; mensagem agendada fica `pending` (nunca `failed`), campanha pausa com `pauseCode:"plan_read_only"`. `internalBillingTick` só age em `trial` e no ciclo de vida self-service; aviso `plan_charge_upcoming` nunca para `legacy`/`quiet`. Datas de vencimento: `formatDueDay` (`lib/billingPeriod.ts`), nunca fuso SP.
- Termos: `termsAcceptances` é append-only; `TERMS_VERSION` sobe a cada publicação, `TERMS_MIN_ACCEPTED_VERSION` só quando preço/franquia/licença/reembolso mudam para TODOS. Teste no cadastro só com `BILLING_TRIAL_ON_SIGNUP="true"`; 1 por usuário (`trialGrants`).
- Asaas: só `convex/lib/asaasApi.ts` fala com a API e lê `ASAAS_API_KEY`/`ASAAS_ENV` (guard `asaasApiPort.test.ts`, padrão `$aact_` no `secretScan`); nunca logar chave, CPF/CNPJ, e-mail nem corpo de resposta. Webhook: token em tempo constante, dedupe por `eventId`, releitura na API antes de mudar estado, org resolvida pela assinatura gravada; nenhum evento coloca a org em `read_only`.
- Checkout: preço sempre no servidor (`checkoutPricing`). `legacy`, `quiet` e org sem `billing` nunca fazem self-checkout (`selfCheckoutRefusalFor`); a saída é a venda manual (`internalAsaasCreateSubscriptionForOrg`). Quem libera o plano é o pagamento CONFIRMADO relido na API, nunca o retorno do checkout. `quiet` não reativa sozinha (`REACTIVATE_QUIET_REFUSAL`); espelho de assinatura divergente só por `opsBilling:internalAsaasResyncSubscriptionMirror`.
- Mudança de plano: `classifyPlanChange`/`evaluatePlanChange` (`lib/planChange.ts`); reembolso `checkRefund` (`lib/refund.ts`). Vínculo checkout → assinatura só por `pendingCheckout` + `matchSubscription` (`lib/checkoutLink.ts`); nunca montar/gravar/logar o `link` do checkout; nunca `PUT nextDueDate` em assinatura de cartão; "a 1ª cobrança" por `earliestByDueDate`; `cardIssue` só o webhook escreve; `billing.cardGraceUntil` não tem escritor (não volte a gravar sem decisão do Eric); caminho novo do cartão recusa `quiet` e não toca `legacy` sem assinatura. Divergente/órfão = `failed` `checkout_orphan`, nunca ação automática com dinheiro.
- "Pago até" manual (`orgSubscriptions.manualPaid`, plano pago por fora do Asaas): grava só `opsBilling:internalSetManualPaidUntil`; o cron só carimba `notified`. Vencido nunca muda status, acesso nem avisa o cliente: só e-mail ao dono (`billing_manual_renewal_due`, `billingCron.internalManualPaidCheck`). Nunca expor em query do cliente.
- Descrição da assinatura no Asaas: texto só de `subscriptionDescription` (`lib/subscriptionDescription.ts`), no MESMO `updateSubscription` do PUT de valor; sem PUT, `internal.billingAsaas.internalSyncSubscriptionDescription`; PUT só de descrição por `setSubscriptionDescription` (`updatePendingPayments:false`). Add-ons em vigor só por `currentPlanAddons`.
