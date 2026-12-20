import { Check } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { buttonClassName } from "@/components/ui/Button";
import { ContactRequestButton } from "../ContactRequestForm";
import { formatMoney } from "@/lib/format";
import { followUpDisplay, serviceDisplays, type ServiceDisplay } from "@/lib/pricingCatalog";
import { cn } from "@/lib/utils";
import { SERVICES, type ServiceKey } from "../../../../convex/lib/plans";
import { serviceName } from "../pricing/pricingCopy";
import { LandingSection } from "./LandingSection";
import { LANDING_ANCHORS } from "./landingCopy";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

const brl0 = (v: number) => formatMoney(v, "BRL", { fractionDigits: 0 });

/** Escopo de cada pacote (copy aprovada; valores vêm do catálogo). */
const PACKAGE_COPY: Record<ServiceKey, { audience: string; includes: string[] }> = defineCopy(() => ({
  express: {
    audience: tr`Para quem atende sozinho ou com equipe pequena.`,
    includes: [
      tr`Funil, Atendente e respostas frequentes montados com você`,
      tr`Um treinamento com a sua equipe`,
      tr`Uma semana de ajustes depois de ligar`,
    ],
  },
  completa: {
    audience: tr`Para clínicas e equipes.`,
    includes: [
      tr`Tudo do Express, com mais de um fluxo de atendimento`,
      tr`Formulário do site, campanhas e uma integração simples`,
      tr`Duas semanas com a IA em modo sugestão, revisando com você`,
    ],
  },
  empresa: {
    audience: tr`Para redes com várias unidades.`,
    includes: [
      tr`Diagnóstico e duas semanas de medição antes de mudar`,
      tr`Fluxos por unidade, departamentos e regras de acesso`,
      tr`Treinamento por equipe`,
    ],
  },
}));

const CUSTOM_COPY = defineCopy(() => ({
  audience: tr`Quando o seu caso não cabe num pacote.`,
  includes: [
    tr`Diagnóstico do atendimento que você tem hoje`,
    tr`Desenho do Funil e das regras de pedido de ajuda`,
    tr`Jeito de falar e o que a IA precisa saber`,
    tr`Integrações: site, formulários e API`,
    tr`Treinamento da equipe`,
    tr`Acompanhamento nos primeiros 30 dias`,
  ],
}));

function Includes({ items }: { items: readonly string[] }) {
  return (
    <ul className="space-y-2">
      {items.map((t) => (
        <li key={t} className="flex items-start gap-2 text-sm text-text-primary">
          <Check className="mt-0.5 size-4 shrink-0 text-semantic-success" aria-hidden="true" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}

function PackageCard({ pkg }: { pkg: ServiceDisplay }) {
  const copy = PACKAGE_COPY[pkg.key];
  const nome = serviceName(pkg.key);
  const precoUnidade = pkg.perUnitBrl === null ? "" : brl0(pkg.perUnitBrl);
  return (
    <li data-service={pkg.key} className="flex flex-col gap-3 rounded-card border border-border bg-surface-raised p-4">
      <h3 className="font-display text-lg font-bold text-text-primary"><Trans>Implantação {nome}</Trans></h3>
      <p className="tabular-nums text-text-primary">
        <span className="text-2xl font-bold">{brl0(pkg.brl)}</span>
        {pkg.perUnitBrl !== null && (
          <span className="block text-sm text-text-secondary"><Trans>+ {precoUnidade} por unidade adicional</Trans></span>
        )}
      </p>
      <p className="text-sm text-text-secondary">{copy.audience}</p>
      <div className="flex-1">
        <Includes items={copy.includes} />
      </div>
    </li>
  );
}

/**
 * S7: "Feito com você". Pacotes de implantação, acompanhamento e consultoria
 * sob medida, sempre como opcional. Valores de `SERVICES` (catálogo). Os botões
 * abrem o formulário de contato (`ContactRequestForm`), que cria lead na equipe do HNBCRM.
 */
export function S7Services() {
  const packages = serviceDisplays();
  const followUp = followUpDisplay();
  const parcelas = SERVICES.installments;
  const mensal = brl0(followUp.monthlyBrl);
  const horas = followUp.hours;
  return (
    <LandingSection
      id={LANDING_ANCHORS.services}
      eyebrow={tr`Opcional`}
      title={tr`Quer que a gente monte junto?`}
      subtitle={tr`Você pode fazer tudo sozinho, conversando com o Copiloto. Se preferir alguém do lado, a implantação é à parte e pode ser parcelada em até ${parcelas} vezes.`}
    >
      <ul className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {packages.map((p) => (
          <PackageCard key={p.key} pkg={p} />
        ))}
      </ul>

      <div
        data-service="consultoria"
        className={cn("mt-4 flex flex-col gap-3 rounded-card border-2 border-brand-500 bg-surface-raised p-5 shadow-card md:p-6")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-xl font-bold text-text-primary">{serviceName("consultoria")}</h3>
          <Badge variant="brand"><Trans>Sob orçamento</Trans></Badge>
        </div>
        <p className="text-sm text-text-secondary">{CUSTOM_COPY.audience}</p>
        <div className="md:max-w-2xl">
          <Includes items={CUSTOM_COPY.includes} />
        </div>
        <ContactRequestButton topic="consultoria" variant="primary" size="lg" className="w-full sm:w-auto sm:self-start">
          <Trans>Pedir orçamento</Trans>
        </ContactRequestButton>
      </div>

      <p className="mt-6 text-text-primary">
        <Trans>
          <strong>Acompanhamento mensal:</strong>{" "}
          <span className="tabular-nums">
            {mensal}/mês, com {horas} horas de ajustes e orientação depois da implantação.
          </span>{" "}
          Opcional.
        </Trans>
      </p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <ContactRequestButton topic="implantacao" variant="secondary" size="lg">
          <Trans>Falar com a gente</Trans>
        </ContactRequestButton>
      </div>

      <p className="mt-6 max-w-2xl text-sm text-text-muted">
        <Trans>
          Fazemos poucas implantações por mês para cuidar bem de cada uma. Se a agenda estiver cheia, a gente avisa o prazo
          antes de você contratar.
        </Trans>
      </p>
    </LandingSection>
  );
}
