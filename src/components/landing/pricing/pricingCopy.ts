/**
 * Textos PT-BR da página de preços (copy aprovada em copy/precos.md). Números
 * do catálogo (planos, canal extra, add-on, pacote, teste, serviços) entram do
 * catálogo: nada de valor digitado aqui, exceto o que não existe lá (reembolso,
 * reativação do bridge, atraso). Trechos entre `**` saem em negrito na UI.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { formatCount, formatMoney } from "@/lib/format";
import { followUpDisplay } from "@/lib/pricingCatalog";
import type { PlanDisplay } from "@/lib/pricingCatalog";
import {
  EXTRA_CHANNEL_BRL,
  GROUPS_ADDON_BRL,
  PACK,
  PLANS,
  SERVICES,
  TRIAL,
  USAGE_WARN_PCT,
  type PlanKey,
} from "../../../../convex/lib/plans";

/** Fora do catálogo; vem do documento de decisão (revisar com o jurídico). */
export const BRIDGE_REACTIVATION_BRL = 190;
export const REFUND_DAYS = 7;
/** Dias de atraso a partir dos quais a conta pode ir para só leitura (decisão manual). */
export const LATE_DAYS = 7;

const brl0 = (v: number) => formatMoney(v, "BRL", { fractionDigits: 0 });

export const PLAN_AUDIENCE: Record<PlanKey, string> = defineCopy(() => ({
  essencial: t`Para quem atende sozinho ou com equipe pequena: corretor, terapeuta, consultório.`,
  profissional: t`Para clínicas, equipes comerciais, escolas e espaços de eventos.`,
  escala: t`Para quem tem volume e vários números, como imobiliária com um número por corretor.`,
  empresa: t`Para redes com várias unidades: clínicas, hotéis, casas de eventos.`,
}));

export const PLAN_SUPPORT: Record<PlanKey, string> = defineCopy(() => ({
  essencial: t`E-mail`,
  profissional: t`E-mail e WhatsApp`,
  escala: t`Prioritário`,
  empresa: t`Gerente de conta, contrato e SLA`,
}));

/** As três linhas de cada cartão (o detalhe fica em "Compare os planos"). */
export function planCardLines(plan: PlanDisplay): string[] {
  const quantidade = formatCount(plan.attendances);
  const attendances = t`${quantidade} pessoas atendidas pela IA por mês`;
  const canais = plan.channels;
  switch (plan.key) {
    case "essencial":
      return [attendances, t`${canais} canal (número de WhatsApp)`, t`Usuários ilimitados`];
    case "profissional":
      return [attendances, t`${canais} canais`, t`Grupos, setores e tradução`];
    case "escala":
      return [attendances, t`${canais} canais`, t`Suporte prioritário`];
    case "empresa":
      return [t`Relatórios com resultado por unidade`, t`Contrato, SLA e nota fiscal`, t`Gerente de conta`];
  }
}

export const allPlansBand = () => t`Em todos os planos: Atendente de IA, Copiloto, leitura de áudio e de imagem, follow-up que a IA executa, pedido de ajuda à equipe, avisos no celular, API, webhooks e MCP.`;

export const compareNote = () =>
  t`Grupos funcionam só na conexão por QR code. Instagram e Messenger contam como canal e estão em liberação gradual, conforme a aprovação da Meta. O painel da equipe e as páginas e cartões montados por você nos Relatórios chegam às contas aos poucos.`;

export const NOT_CHARGED: readonly string[] = defineCopy(() => [
  t`**Usuários:** a equipe inteira, em qualquer plano.`,
  t`**Conversas só da equipe:** não contam.`,
  t`**Grupos e campanhas:** não contam como pessoa atendida pela IA. Campanha tem a própria franquia de envios.`,
  t`**Conversar com o Copiloto:** não conta. Se você ou o Copiloto pedirem um rascunho à IA para um cliente, ele conta dentro da franquia e nunca vira excedente.`,
  t`**Mensagens, contatos, funis e leads:** sem limite.`,
  t`**Exportar os seus dados:** sempre liberado, até com a conta só para leitura.`,
]);

export const whatIsAttendedIntro = () => t`É cada pessoa com quem a IA conversou no mês, respondendo ou escrevendo um rascunho para a sua equipe aprovar.`;

export const WHAT_IS_ATTENDED: readonly string[] = defineCopy(() => [
  t`**O mesmo cliente falando 20 vezes no mês conta 1.**`,
  t`A mesma pessoa, no mesmo contato, pelo WhatsApp e pelo Instagram conta 1.`,
  t`Resposta que falhou não conta.`,
  t`A contagem recomeça todo mês, do dia 1 ao último dia.`,
  t`Você acompanha o número em tempo real no painel Uso e fatura e pode contestar um valor em até 30 dias.`,
]);

export const quotaEndText = () => t`A IA passa a só sugerir, e a sua equipe envia. Nada é cobrado a mais. Se quiser que ela continue respondendo sozinha, ligue o excedente e escolha um teto em reais. Ao chegar no teto, ela volta a só sugerir.`;

export const THIRD_PARTY_POINTS: readonly string[] = defineCopy(() => [
  t`O canal por QR code está incluído no plano.`,
  t`Se você usar a API oficial da Meta, a Meta cobra as mensagens direto de você.`,
  t`Se usar a sua própria chave de IA, o provedor cobra direto de você, e o excedente do plano fica mais barato.`,
]);

export const DEFINITIONS: readonly { term: string; text: string }[] = defineCopy(() => [
  { term: t`Canal`, text: t`Um número de WhatsApp, ou uma conta de Instagram ou de Messenger conectada.` },
  { term: t`Envio de campanha`, text: t`Uma mensagem de campanha enviada a um contato.` },
  { term: t`Unidade`, text: t`Uma filial, casa ou hotel da rede, no plano Empresa.` },
]);

/** "Essencial: até 2 extras. Profissional: até 3. Escala e Empresa: sem teto." (do catálogo). */
export function extraChannelsLimitText(): string {
  const nomeEssencial = PLANS.essencial.label;
  const extrasEssencial = String(PLANS.essencial.maxExtraChannels);
  const nomeProfissional = PLANS.profissional.label;
  const extrasProfissional = String(PLANS.profissional.maxExtraChannels);
  const nomeEscala = PLANS.escala.label;
  const nomeEmpresa = PLANS.empresa.label;
  return t`${nomeEssencial}: até ${extrasEssencial} extras. ${nomeProfissional}: até ${extrasProfissional}. ${nomeEscala} e ${nomeEmpresa}: sem teto.`;
}

export function addonLines(): { title: string; price: string; detail: string }[] {
  const precoCanal = brl0(EXTRA_CHANNEL_BRL);
  const precoGrupos = brl0(GROUPS_ADDON_BRL);
  const maxGrupos = String(PLANS.essencial.groupsAddonMax);
  const contagemPacote = formatCount(PACK.attendances);
  const mesesPacote = PACK.months;
  const limiteCanais = extraChannelsLimitText();
  return [
    {
      title: t`Canal extra`,
      price: t`${precoCanal}/mês cada`,
      detail: t`Mais um número de WhatsApp, ou uma conta de Instagram ou Messenger. ${limiteCanais}`,
    },
    {
      title: t`Add-on Grupos (só Essencial)`,
      price: t`${precoGrupos}/mês`,
      detail: t`Até ${maxGrupos} grupos com IA e publicações programadas. Do Profissional em diante já vem incluído.`,
    },
    {
      title: t`Pacote de ${contagemPacote} pessoas atendidas`,
      price: brl0(PACK.brl),
      detail: t`Vale por ${mesesPacote} meses, para quem tem meses de pico. Para contratar, fale com a gente.`,
    },
    {
      title: t`Reativação do número por QR code`,
      price: brl0(BRIDGE_REACTIVATION_BRL),
      detail: t`Depois de um banimento. A primeira do ano é grátis.`,
    },
  ];
}

export function faqItems(): { question: string; answer: string }[] {
  const reativacao = brl0(BRIDGE_REACTIVATION_BRL);
  const diasTeste = TRIAL.days;
  const planoTeste = PLANS[TRIAL.plan].label;
  const atendimentosTeste = formatCount(TRIAL.aiAttendances);
  const precoExpress = brl0(SERVICES.implantacao.express.brl);
  return [
    {
      question: t`O que é uma pessoa atendida pela IA?`,
      answer: t`É cada pessoa com quem a IA conversou no mês, respondendo ou escrevendo um rascunho. O mesmo cliente falando 20 vezes conta 1. Conversas só da equipe, grupos, campanhas e o Copiloto não contam.`,
    },
    { question: t`Quantos usuários posso ter?`, answer: t`Quantos quiser, em qualquer plano pago.` },
    {
      question: t`O que acontece quando a franquia acaba?`,
      answer: t`A IA passa a só sugerir respostas, e a sua equipe envia. Não cobramos nada a mais. Se quiser que ela continue sozinha, você liga o excedente e escolhe um teto em reais.`,
    },
    {
      question: t`Posso ser cobrado sem querer?`,
      answer: t`Não. O excedente vem desligado. Você recebe aviso em ${USAGE_WARN_PCT}% e 100% da franquia e vê o uso do mês em tempo real.`,
    },
    {
      question: t`Como funciona o teste?`,
      answer: t`São ${diasTeste} dias do plano ${planoTeste}, sem cartão, com ${atendimentosTeste} pessoas atendidas pela IA. No fim, a conta fica só para leitura e você exporta o que quiser. Nada é apagado. É um teste por pessoa.`,
    },
    {
      question: t`Como eu pago?`,
      answer: t`Por cobrança enviada por e-mail, com Pix, boleto ou cartão. Emitimos nota fiscal a cada pagamento.`,
    },
    {
      question: t`Posso trocar de plano?`,
      answer: t`Sim, pelo painel Uso e fatura. Para subir de plano, você paga hoje o valor cheio do plano novo e um ciclo novo começa hoje. Os dias que sobraram do plano anterior não viram crédito. Para descer, a troca vale na próxima renovação.`,
    },
    {
      question: t`Tem fidelidade? Posso cancelar?`,
      answer: t`Não tem fidelidade. Cancele quando quiser pelo painel Uso e fatura, sem multa. O acesso vale até o fim do período já pago. Nos ${REFUND_DAYS} primeiros dias depois do primeiro pagamento, você pede o reembolso integral.`,
    },
    {
      question: t`E se eu atrasar o pagamento?`,
      answer: t`Avisamos por e-mail. Se o atraso passar de ${LATE_DAYS} dias, a conta pode ficar só para leitura: a equipe continua vendo tudo e exportando, e as mensagens que chegam continuam sendo gravadas. Nunca apagamos dados por atraso.`,
    },
    {
      question: t`O preço aumenta?`,
      answer: t`O preço fica travado por 12 meses. Depois, o reajuste é anual, pela variação do IPCA, com aviso de 30 dias e direito de cancelar sem multa.`,
    },
    {
      question: t`Quanto custa o WhatsApp?`,
      answer: t`O canal por QR code está incluído no plano. Se você usar a API oficial da Meta, a Meta cobra as mensagens direto de você, sem margem nossa. O mesmo vale para a sua própria chave de IA.`,
    },
    {
      question: t`O número pode ser banido?`,
      answer: t`Pode. O QR code usa uma conexão não oficial do WhatsApp, e existe risco de banimento do número. Explicamos o risco antes de ligar e recomendamos a API oficial da Meta quando o atendimento não pode parar. Se acontecer, oferecemos a reativação por ${reativacao}, e a primeira do ano é grátis.`,
    },
    {
      question: t`Preciso ter chave de IA própria?`,
      answer: t`Não. A IA já vem incluída no plano. A chave própria é opcional, do Profissional em diante, e deixa o excedente mais barato.`,
    },
    {
      question: t`Vocês fazem a implantação?`,
      answer: t`Se você quiser, sim. É um serviço à parte, a partir de ${precoExpress}, parcelável. Também dá para montar tudo sozinho: o plano já inclui o que você precisa.`,
    },
    { question: t`Emitem nota fiscal?`, answer: t`Sim, a cada pagamento.` },
  ];
}

/**
 * Nome de cada pacote de implantação e da consultoria, no idioma da página. Em português é o mesmo
 * rótulo do catálogo (`SERVICES`, conferido em pricingCopy.test.ts); os nomes dos PLANOS continuam
 * sendo nomes próprios e não passam por aqui.
 */
export function serviceName(key: "express" | "completa" | "empresa" | "consultoria"): string {
  switch (key) {
    case "express":
      return t({ message: "Express", context: "pacote de implantação" });
    case "completa":
      return t({ message: "Completa", context: "pacote de implantação" });
    case "empresa":
      return t({ message: "Empresa", context: "pacote de implantação" });
    case "consultoria":
      return t({ message: "Consultoria sob medida", context: "pacote de implantação" });
  }
}

/** Escopo dos pacotes de implantação (preços vêm do catálogo, em `serviceDisplays`). */
export const SERVICE_COPY: Record<"express" | "completa" | "empresa", { audience: string; includes: string[] }> =
  defineCopy(() => ({
    express: {
      audience: t`Quem atende sozinho ou com equipe pequena`,
      includes: [
        t`Funil, Atendente e respostas frequentes montados com você`,
        t`Um treinamento da equipe`,
        t`Uma semana de ajustes`,
      ],
    },
    completa: {
      audience: t`Clínicas e equipes`,
      includes: [
        t`Tudo do Express`,
        t`Mais de um fluxo`,
        t`Formulário do site, campanhas e uma integração simples`,
        t`Duas semanas em modo sugestão, revisando com você`,
      ],
    },
    empresa: {
      audience: t`Redes com várias unidades`,
      includes: [
        t`Diagnóstico e duas semanas de medição`,
        t`Fluxos por unidade, departamentos e acessos`,
        t`Treinamento por equipe`,
      ],
    },
  }));

export const CUSTOM_SERVICE_COPY = defineCopy(() => ({
  audience: t`Quando o caso não cabe num pacote`,
  includes: [
    t`Diagnóstico do atendimento`,
    t`Funil e regras de pedido de ajuda`,
    t`Jeito de falar e conhecimento da IA`,
    t`Integrações (site, formulários, API)`,
    t`Treinamento`,
    t`30 dias de acompanhamento`,
  ],
}));

export function servicesSubtitle(): string {
  const parcelas = SERVICES.installments;
  return t`O plano já inclui tudo para você montar sozinho. Se preferir alguém do lado, a implantação é cobrada à parte, uma vez, e pode ser parcelada em até ${parcelas} vezes.`;
}

export function followUpText(): string {
  const f = followUpDisplay();
  const precoMensal = brl0(f.monthlyBrl);
  const horas = f.hours;
  return t`${precoMensal}/mês, com ${horas} horas de ajustes e orientação depois da implantação.`;
}

export const servicesFooter = () => t`Fazemos poucas implantações por mês. Se a agenda estiver cheia, a gente avisa o prazo antes de você contratar. A garantia de reembolso de ${REFUND_DAYS} dias vale para o plano; o trabalho de implantação já feito não é reembolsado.`;

export function ctaLabel(): string {
  const dias = TRIAL.days;
  return t`Testar ${dias} dias grátis`;
}
export const ctaNote = () => t`Sem cartão de crédito.`;

export const SEO_TITLE = (fromPrice: string) => t`Preços do HNBCRM: a partir de ${fromPrice}/mês, equipe ilimitada`;
export function seoDescription(): string {
  const dias = TRIAL.days;
  return t`Você paga pelas pessoas que a IA atende, não por usuário. ${dias} dias grátis sem cartão. Excedente só se você ligar, com teto.`;
}
