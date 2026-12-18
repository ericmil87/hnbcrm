import { Link } from "react-router";
import { ArrowRight, Users } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { buttonClassName } from "@/components/ui/Button";
import { formatCount, formatMoney } from "@/lib/format";
import { allPlanDisplays, type PlanDisplay } from "@/lib/pricingCatalog";
import { cn } from "@/lib/utils";
import { PricingCalculator } from "../pricing/PricingCalculator";
import { LandingSection } from "./LandingSection";
import { LANDING_ANCHORS } from "./landingCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

const brl0 = (v: number) => formatMoney(v, "BRL", { fractionDigits: 0 });

const AUDIENCE: Record<PlanDisplay["key"], string> = defineCopy(() => ({
  essencial: t`Para quem atende sozinho ou com equipe pequena.`,
  profissional: t`Para clínicas e equipes que atendem todo dia.`,
  escala: t`Para quem tem volume e vários números.`,
  empresa: t`Para redes com várias unidades.`,
}));

const LAST_LINE: Record<PlanDisplay["key"], string> = defineCopy(() => ({
  essencial: t`Usuários ilimitados`,
  profissional: t`Grupos, departamentos, tradução e API`,
  escala: t`Suporte prioritário`,
  empresa: t`Gerente de conta`,
}));

/** Três linhas de cada cartão; números vêm do catálogo. */
export function compactPlanLines(plan: PlanDisplay): string[] {
  if (plan.key === "empresa") return [t`Central e painel por unidade`, t`Contrato e nota fiscal`, LAST_LINE.empresa];
  const numbers = typeof plan.channels === "number" ? plan.channels : 1;
  const pessoas = formatCount(plan.attendances);
  return [
    t`${pessoas} pessoas atendidas pela IA por mês`,
    numbers === 1 ? t`${numbers} número de WhatsApp` : t`${numbers} números de WhatsApp`,
    LAST_LINE[plan.key],
  ];
}

function PlanSummaryCard({ plan }: { plan: PlanDisplay }) {
  const precoUnidade = plan.perUnitBrl === null ? "" : brl0(plan.perUnitBrl);
  return (
    <li
      data-plan={plan.key}
      className={cn(
        "flex flex-col gap-2 rounded-card border bg-surface-base p-4",
        plan.featured ? "border-brand-500" : "border-border"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-lg font-bold text-text-primary">{plan.label}</h3>
        {plan.featured && <Badge variant="brand"><Trans>Mais escolhido</Trans></Badge>}
      </div>
      <p className="tabular-nums text-text-primary">
        {plan.fromPrice && <span className="text-sm text-text-secondary"><Trans>a partir de </Trans></span>}
        <span className="text-2xl font-bold">{brl0(plan.monthlyBrl)}</span>
        {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação) */}
        <span className="text-sm text-text-secondary">/mês</span>
        {plan.perUnitBrl !== null && (
          <span className="block text-sm text-text-secondary"><Trans>+ {precoUnidade} por unidade</Trans></span>
        )}
      </p>
      <p className="text-sm text-text-secondary">{AUDIENCE[plan.key]}</p>
      <ul className="mt-1 space-y-1 text-sm text-text-primary">
        {compactPlanLines(plan).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </li>
  );
}

/**
 * S6: preço em 20 segundos. Quatro cartões compactos do catálogo, a calculadora
 * reduzida (perguntas 1 e 2) e o link para a tabela completa em `/precos`.
 * O bloco de preço de fundador fica desligado (decisão da Onda 1).
 */
export function S6PriceSummary() {
  const plans = allPlanDisplays("monthly");
  return (
    <LandingSection
      id={LANDING_ANCHORS.price}
      eyebrow={t`Preço`}
      title={t`Preço em 20 segundos`}
      subtitle={t`A equipe inteira, sem cobrar por pessoa. Você paga pelas pessoas que a IA atende.`}
      tone="raised"
    >
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {plans.map((p) => (
          <PlanSummaryCard key={p.key} plan={p} />
        ))}
      </ul>

      <div className="mt-8 rounded-card border border-border bg-surface-raised p-4 md:p-6 lg:p-8">
        <h3 className="font-display text-xl font-bold text-text-primary md:text-2xl">
          <Trans>Descubra o seu plano em 20 segundos</Trans>
        </h3>
        <div className="mt-5">
          <PricingCalculator cycle="monthly" variant="compact" />
        </div>
        <div className="mt-6 space-y-2 border-t border-border pt-4 text-sm text-text-secondary">
          <p>
            <Trans>
              Atendente, Copiloto, áudio, imagem, follow-up e pedido de ajuda vêm em todos os planos. Passou da franquia? A
              IA só sugere, e a sua equipe envia. O excedente é opcional, com o teto que você escolher.
            </Trans>
          </p>
          <p className="flex items-center gap-2 font-medium text-text-primary">
            <Users className="size-4 shrink-0 text-brand-500" aria-hidden="true" />
            <Trans>O mesmo cliente falando 20 vezes no mês conta 1.</Trans>
          </p>
        </div>
      </div>

      <div className="mt-6 flex justify-center lg:justify-start">
        <Link to="/precos" className={buttonClassName("secondary", "lg")}>
          <Trans>Ver tabela completa</Trans>
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    </LandingSection>
  );
}
