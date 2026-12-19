import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "react-router";
import { ArrowLeft, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SEO } from "@/components/SEO";
import { Footer } from "@/components/landing/Footer";
import { LegalIdentification } from "@/components/landing/LegalIdentification";
import { LegalTranslationNotice } from "@/components/landing/LegalTranslationNotice";
import { formatCount, formatMoney } from "@/lib/format";
import { LEGAL_ENTITY } from "@/lib/legalEntity";
import { EXTRA_CHANNEL_BRL, GROUPS_ADDON_BRL, PACK, PLAN_KEYS, PLANS, TRIAL } from "../../convex/lib/plans";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { HomeLogoLink } from "@/components/landing/HomeLogoLink";

const brl = (v: number) => formatMoney(v, "BRL", { fractionDigits: 0 });

/** Uma linha da tabela de planos (preço, canais, franquia de IA e campanhas). */
function planLine(k: (typeof PLAN_KEYS)[number]): string {
  const p = PLANS[k];
  const label = p.label;
  const monthly = brl(p.monthlyBrl);
  const perUnit = brl(p.perUnitBrl ?? 0);
  const price = k === "empresa" ? t`a partir de ${monthly} mais ${perUnit} por unidade` : monthly;
  const channelCount = p.channels;
  const channels =
    channelCount === "perUnit"
      ? t`1 canal por unidade`
      : channelCount === 1
        ? t`1 canal`
        : t`${channelCount} canais`;
  const aiCount = formatCount(p.aiAttendances);
  const aiPerUnit = p.aiAttendancesPerUnit ? formatCount(p.aiAttendancesPerUnit) : undefined;
  const ai = aiPerUnit
    ? t`${aiCount} atendimentos IA mais ${aiPerUnit} por unidade`
    : t`${aiCount} atendimentos IA`;
  const campaigns = formatCount(p.campaignSends);
  return t`${label}: ${price} por mês, ${channels}, ${ai} e ${campaigns} envios de campanha por mês.`;
}

function LegalSection({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="space-y-3 scroll-mt-24">
      <h2 className="text-xl md:text-2xl font-bold text-text-primary">{title}</h2>
      <div className="space-y-3 text-text-secondary leading-relaxed">{children}</div>
    </section>
  );
}

export function TermsPage() {
  const effectiveDate = t`8 de dezembro de 2026`;
  const planNames = PLAN_KEYS.map((k) => PLANS[k].label).join(", ");
  const trialDays = String(TRIAL.days);
  const trialPlan = PLANS[TRIAL.plan].label;
  const trialAi = formatCount(TRIAL.aiAttendances);
  const extraChannelPrice = brl(EXTRA_CHANNEL_BRL);
  const essencialLabel = PLANS.essencial.label;
  const essencialExtra = String(PLANS.essencial.maxExtraChannels);
  const profissionalLabel = PLANS.profissional.label;
  const profissionalExtra = String(PLANS.profissional.maxExtraChannels);
  const groupsPrice = brl(GROUPS_ADDON_BRL);
  const packAttendances = formatCount(PACK.attendances);
  const contactEmail = LEGAL_ENTITY.email;
  const contactMailto = `mailto:${LEGAL_ENTITY.email}`;
  const dpoEmail = LEGAL_ENTITY.dpoEmail;
  const dpoMailto = `mailto:${LEGAL_ENTITY.dpoEmail}`;

  return (
    <>
      <SEO
        title={t`Termos de Uso e Assinatura`}
        description={t`Termos de Uso e Assinatura do HNBCRM: planos, atendimentos de IA, excedente, teste, troca de plano, cancelamento, reembolso de 7 dias, só leitura, WhatsApp não oficial e proteção de dados.`}
      />
      <div className="min-h-screen bg-surface-base text-text-primary">
        {/* Header */}
        <header className="sticky top-0 z-30 bg-surface-base/85 backdrop-blur-md border-b border-border">
          <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
            <HomeLogoLink>
              <BrandLogo variant="wordmark" size="md" />
            </HomeLogoLink>
            <div className="flex items-center gap-1">
              <PublicThemeButton />
              <Link to="/">
                <Button variant="ghost" size="sm">
                  <ArrowLeft size={16} />
                  <Trans>Voltar</Trans>
                </Button>
              </Link>
            </div>
          </div>
        </header>

        <main className="max-w-3xl mx-auto px-4 py-10 md:py-16">
          {/* Title */}
          <div className="mb-10 space-y-2">
            <h1 className="text-3xl md:text-4xl font-bold text-text-primary">
              <Trans>Termos de Uso e Assinatura</Trans>
            </h1>
            <LegalTranslationNotice portugueseHref="/termos" />
            <p className="text-sm text-text-muted">
              <Trans>Vigência: {effectiveDate}</Trans>
            </p>
          </div>

          <div className="space-y-10">
            <p className="text-text-secondary leading-relaxed">
              <Trans>
                Estes Termos de Uso e Assinatura ("Termos") regem o acesso e o uso da plataforma HNBCRM
                ("HNBCRM", "plataforma" ou "serviço"), um CRM multi-tenant com colaboração entre humanos e
                agentes de IA, oferecido como serviço por assinatura (SaaS). Ao criar uma conta ou utilizar
                o serviço, você declara ter lido, compreendido e aceito estes Termos. Caso não concorde, não
                utilize a plataforma.
              </Trans>
            </p>

            <LegalSection id="objeto" title={t`1. Objeto e fornecedor`}>
              <p>
                <Trans>
                  O HNBCRM disponibiliza ferramentas de gestão de relacionamento com clientes: pipeline de
                  vendas, gestão de contatos e leads, caixa de entrada multicanal, repasses entre humanos e
                  IA, calendário, automações de comunicação, API REST, servidor MCP e webhooks. Os recursos
                  disponíveis variam conforme o plano contratado.
                </Trans>
              </p>
              <p>
                <Trans>O serviço é fornecido por:</Trans>
              </p>
              <LegalIdentification className="block not-italic text-sm text-text-secondary" />
              <p>
                <Trans>
                  Estes Termos, o plano escolhido e a{" "}
                  <Link to="/privacidade" className="text-brand-400 hover:text-brand-300 transition-colors">
                    Política de Privacidade
                  </Link>{" "}
                  formam o contrato entre você e o fornecedor.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="conta" title={t`2. Conta e cadastro`}>
              <p>
                <Trans>
                  O uso do serviço exige a criação de uma conta. Você é responsável por manter a
                  confidencialidade das suas credenciais e por todas as atividades realizadas na sua conta e
                  na sua organização. Você concorda em fornecer informações verdadeiras e mantê-las
                  atualizadas, e em notificar imediatamente qualquer uso não autorizado.
                </Trans>
              </p>
              <p>
                <Trans>
                  Administradores de uma organização são responsáveis pelos membros que convidam, pelas
                  permissões que concedem e pelas chaves de API e integrações que configuram. O acesso é
                  nominal: contas compartilhadas para contornar o plano podem levar à revisão da assinatura.
                </Trans>
              </p>
              <p>
                <Trans>
                  Quem cria a organização aceita estes Termos em nome dela e declara ter poderes para isso.
                  O aceite fica registrado com a versão, a data e a hora.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="uso-aceitavel" title={t`3. Uso aceitável`}>
              <p>
                <Trans>Ao utilizar o HNBCRM, você concorda em não:</Trans>
              </p>
              <ul className="list-disc list-inside space-y-1.5">
                <li>
                  <Trans>Violar leis aplicáveis, incluindo a legislação de proteção de dados e anti-spam;</Trans>
                </li>
                <li>
                  <Trans>
                    Enviar comunicações não solicitadas em massa, mensagens fraudulentas ou conteúdo ilícito
                    a titulares que não consentiram com o contato. O recurso de Campanhas exige, a cada
                    disparo, a declaração de que a organização possui base legal para contatar a lista;
                    a plataforma aplica automaticamente a lista de supressão (pedidos de não contato) e
                    limites de envio, mas a responsabilidade pelo consentimento é da organização;
                  </Trans>
                </li>
                <li>
                  <Trans>Tentar comprometer a segurança, a integridade ou a disponibilidade da plataforma;</Trans>
                </li>
                <li>
                  <Trans>Acessar dados de outras organizações ou contornar o isolamento multi-tenant;</Trans>
                </li>
                <li>
                  <Trans>Utilizar o serviço para finalidades que infrinjam direitos de terceiros.</Trans>
                </li>
              </ul>
              <p>
                <Trans>
                  Você é o único responsável pelo conteúdo e pelos dados que insere, importa ou processa por
                  meio do HNBCRM, bem como pela obtenção das bases legais necessárias para tratá-los.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="planos" title={t`4. Planos, franquias e atendimento IA`}>
              <p>
                <Trans>
                  Os planos são {planNames}, com usuários ilimitados em todos. Cada plano inclui canais,
                  atendimentos IA por mês e envios de campanha, conforme a tabela abaixo; os recursos de cada
                  plano estão na{" "}
                  <Link to="/precos" className="text-brand-400 hover:text-brand-300 transition-colors">
                    página de preços
                  </Link>
                  .
                </Trans>
              </p>
              <ul className="list-disc list-inside space-y-1.5 tabular-nums">
                {PLAN_KEYS.map((k) => (
                  <li key={k}>{planLine(k)}</li>
                ))}
              </ul>
              <p>
                <Trans>
                  Canal extra: {extraChannelPrice} por mês cada. O plano {essencialLabel} comporta até{" "}
                  {essencialExtra} canais extras e o {profissionalLabel}, até {profissionalExtra}; para mais
                  canais, é preciso um plano maior. O add-on Grupos do plano Essencial custa {groupsPrice} por
                  mês. O pacote de {packAttendances} atendimentos é contratado falando com a gente. As
                  mudanças na tabela não alteram os contratos em curso.
                </Trans>
              </p>
              <p id="atendimento-ia">
                <Trans>
                  <span className="text-text-primary font-medium">Atendimento IA</span> é um contato distinto
                  que a IA atendeu (respondeu ou rascunhou resposta) no mês calendário. O mesmo contato
                  atendido várias vezes no mês conta uma vez. Conversas só da equipe, grupos e campanhas não
                  contam. Conversar com o Copiloto não conta. Um rascunho que você ou o Copiloto pedem à IA
                  para um contato conta como atendimento dentro da franquia, nunca como excedente. O medidor do
                  painel "Uso e fatura" é a referência, e você pode contestar um valor em até 30 dias.
                </Trans>
              </p>
              <p id="excedente">
                <Trans>
                  <span className="text-text-primary font-medium">Excedente.</span> Quando a franquia acaba, a
                  IA passa a só sugerir respostas e a sua equipe envia; nada é cobrado além do plano. O
                  excedente só é cobrado se você o ligar e escolher um teto mensal em reais. Ao chegar no
                  teto, a IA volta a só sugerir. Avisamos em 80% e 100% da franquia, e a ativação e o teto
                  ficam registrados com data e autor.
                </Trans>
              </p>
              <p>
                <Trans>
                  <span className="text-text-primary font-medium">Terceiros.</span> A API oficial da Meta e a
                  chave de IA própria são cobradas direto de você pelo fornecedor, sem margem nossa.
                </Trans>
              </p>
            </LegalSection>

            {/* WhatsApp unofficial channel — dedicated risk section */}
            <section id="whatsapp-nao-oficial" className="scroll-mt-24">
              <div className="rounded-xl border border-semantic-warning/40 bg-semantic-warning/10 p-5 md:p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <AlertTriangle size={20} className="text-semantic-warning shrink-0" />
                  <h2 className="text-xl md:text-2xl font-bold text-text-primary">
                    <Trans>5. Canal WhatsApp não oficial (bridge)</Trans>
                  </h2>
                </div>
                <div className="space-y-3 text-text-secondary leading-relaxed">
                  <p>
                    <Trans>
                      O HNBCRM permite conectar o WhatsApp por dois transportes distintos. O primeiro é a{" "}
                      <span className="text-text-primary font-medium">WhatsApp Cloud API oficial (Meta)</span>,
                      aprovada pela Meta e sujeita às suas regras (janela de atendimento de 24 horas e
                      templates de mensagem). O segundo é um{" "}
                      <span className="text-text-primary font-medium">gateway não oficial ("bridge")</span>,
                      auto-hospedado pela organização, que se conecta ao WhatsApp por leitura de QR code
                      utilizando um protocolo não sancionado pela Meta.
                    </Trans>
                  </p>
                  <p className="text-text-primary font-medium">
                    <Trans>
                      O uso do canal bridge é opcional, ativado voluntariamente por organização (opt-in) e se
                      dá inteiramente por sua conta e risco. Ao habilitá-lo, você reconhece e concorda que:
                    </Trans>
                  </p>
                  <ul className="list-disc list-inside space-y-1.5">
                    <li>
                      <Trans>
                        O canal bridge utiliza um protocolo não autorizado pela Meta e{" "}
                        <span className="text-text-primary font-medium">
                          viola os Termos de Serviço do WhatsApp
                        </span>
                        ;
                      </Trans>
                    </li>
                    <li>
                      <Trans>
                        O número de WhatsApp conectado por esse meio{" "}
                        <span className="text-text-primary font-medium">
                          pode ser banido permanentemente
                        </span>
                        , sem aviso prévio e sem possibilidade de recurso;
                      </Trans>
                    </li>
                    <li>
                      <Trans>
                        Você assume integralmente o risco de banimento, perda de acesso, perda de dados de
                        conversas e quaisquer prejuízos decorrentes do uso desse canal;
                      </Trans>
                    </li>
                    <li>
                      <Trans>
                        O HNBCRM não se responsabiliza por banimentos, indisponibilidade, perda de acesso ao
                        número ou qualquer dano resultante do uso do canal não oficial.
                      </Trans>
                    </li>
                  </ul>
                  <p>
                    <Trans>Recomendações para reduzir — mas não eliminar — o risco:</Trans>
                  </p>
                  <ul className="list-disc list-inside space-y-1.5">
                    <li>
                      <Trans>
                        Utilize um número dedicado e descartável, nunca o número principal do seu negócio;
                      </Trans>
                    </li>
                    <li>
                      <Trans>
                        Não dispare mensagens para desconhecidos ou listas frias — é o principal gatilho de
                        banimento;
                      </Trans>
                    </li>
                    <li>
                      <Trans>
                        Faça o aquecimento gradual do número e respeite limites de envio (rate limiting);
                      </Trans>
                    </li>
                    <li>
                      <Trans>Contate apenas titulares que consentiram em receber suas mensagens.</Trans>
                    </li>
                  </ul>
                  <p>
                    <Trans>
                      A responsabilidade por operar o gateway auto-hospedado, pela infraestrutura e pela
                      conformidade legal do uso desse canal é exclusivamente da organização que o habilita.
                    </Trans>
                  </p>
                </div>
              </div>
            </section>

            <LegalSection id="instagram-messenger" title={t`5-A. Instagram e Facebook Messenger`}>
              <p>
                <Trans>
                  Os canais Instagram e Messenger usam as APIs oficiais da Meta e dependem das{" "}
                  <a
                    href="https://developers.facebook.com/terms/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    Políticas da Plataforma Meta
                  </a>
                  . Só é possível responder dentro da janela de atendimento de 24 horas após a última mensagem
                  da pessoa (7 dias quando a conversa vem de um anúncio). Não é permitido enviar mensagens
                  frias nem iniciar conversas por esses canais.
                </Trans>
              </p>
              <p>
                <Trans>
                  Enquanto o aplicativo não for aprovado pela Meta (App Review), a disponibilidade fica
                  restrita a contas que tenham papel no aplicativo.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="traducao-automatica" title={t`5-B. Tradução automática`}>
              <p>
                <Trans>
                  A tradução automática de mensagens é um recurso opcional, desligado por padrão, que só um
                  administrador da organização pode ativar. Ela gera uma versão da mensagem em outro idioma
                  para a equipe ler e, se a organização assim configurar, para o cliente receber. A tradução
                  é automática e pode conter imprecisões: o texto original sempre é mantido, e a organização
                  é responsável por revisar o que envia aos seus clientes.
                </Trans>
              </p>
              <p>
                <Trans>
                  O HNBCRM usa primeiro um mecanismo de tradução hospedado na infraestrutura da organização
                  e, na falta dele, o provedor de modelo de linguagem configurado por ela. Notas internas e
                  grupos de WhatsApp não são traduzidos.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="grupos-whatsapp" title={t`6. Grupos de WhatsApp`}>
              <p>
                <Trans>
                  O HNBCRM permite acompanhar grupos de WhatsApp do número conectado pelo canal bridge. O
                  recurso é opcional e depende de duas ativações independentes: habilitar grupos no número,
                  mediante aceite expresso de um administrador, e marcar individualmente cada grupo como
                  acompanhado.
                </Trans>
              </p>
              <p>
                <Trans>
                  <span className="text-text-primary font-medium">
                    Somente os grupos marcados como acompanhados
                  </span>{" "}
                  têm a lista de participantes e o conteúdo das mensagens armazenados na plataforma. Dos
                  demais grupos de que o número participa guardamos apenas o nome da sala, a quantidade de
                  participantes e a data da última atividade — nome e telefone de membros não são gravados.
                  Ao deixar de acompanhar um grupo, a lista de participantes é apagada e a conversa é
                  arquivada; excluir o canal remove os dados das salas daquele número.
                </Trans>
              </p>
              <p>
                <Trans>
                  <span className="text-text-primary font-medium">Mídia dos grupos:</span> você define, por
                  número e, se quiser, por grupo, quais tipos de arquivo (imagens, áudios, vídeos e
                  documentos) são baixados: sempre, nunca ou somente quando a mensagem é dirigida à sua
                  empresa (menção ao número, resposta a uma mensagem dela ou palavra-chave do assistente de
                  IA da sala) — esta é a configuração padrão. O arquivo não baixado não é armazenado; ficam
                  apenas o tipo, o nome e o tamanho, e o download sob demanda permanece disponível por até
                  14 (quatorze) dias. Ao optar por baixar sempre, você reconhece que passará a armazenar — e,
                  se a transcrição de áudio ou a leitura de imagens por IA estiverem ativas, a processar —
                  arquivos de terceiros que não se dirigiram à sua empresa, cuja base legal é de sua
                  responsabilidade, nos termos abaixo. A plataforma pode remover arquivos de mídia de grupos já
                  armazenados para liberar espaço, mantendo a mensagem no histórico.
                </Trans>
              </p>
              <p>
                <Trans>Ao acompanhar um grupo, você reconhece e concorda que:</Trans>
              </p>
              <ul className="list-disc list-inside space-y-1.5">
                <li>
                  <Trans>
                    Os participantes de um grupo são terceiros que podem nunca ter contatado a sua empresa.
                    Cabe a você, na condição de controlador, definir, documentar e manter a base legal para
                    tratar o nome, o telefone e as mensagens dessas pessoas, nos termos da Lei nº
                    13.709/2018 (LGPD). O HNBCRM atua como operador, tratando esses dados conforme as suas
                    instruções;
                  </Trans>
                </li>
                <li>
                  <Trans>
                    Os webhooks e a API que você configurar podem transmitir a sistemas externos de sua
                    escolha os identificadores dos participantes (JID e LID do WhatsApp), seus telefones e o
                    conteúdo das mensagens da sala. A escolha desses destinos, a segurança deles e a
                    conformidade legal dessa transmissão são de sua exclusiva responsabilidade;
                  </Trans>
                </li>
                <li>
                  <Trans>
                    Os recursos de IA em grupos — resumo da sala, resumo diário, radar de oportunidade e
                    respostas quando o número é mencionado — enviam o conteúdo das mensagens ao provedor de
                    modelo de linguagem configurado para a sua organização, nas mesmas condições aplicáveis
                    aos demais recursos de IA da plataforma. Esses recursos são opcionais, vêm desligados e
                    só podem ser ativados por um administrador; permitir que a IA publique na sala sem
                    revisão humana exige um aceite adicional e específico;
                  </Trans>
                </li>
                <li>
                  <Trans>
                    O envio de mensagens individuais para membros de grupos exige a declaração, a cada
                    disparo, de que você possui base legal e o consentimento necessário para contatá-los. A
                    plataforma aplica automaticamente limites de envio por grupo e por período e a lista de
                    supressão (pedidos de não contato), mas a responsabilidade pelo consentimento, pelo
                    conteúdo e por eventual caracterização de spam permanece sua. Realizado pelo canal não
                    oficial, esse tipo de disparo é o principal gatilho do banimento descrito na cláusula 5,
                    cujo risco você assume integralmente;
                  </Trans>
                </li>
                <li>
                  <Trans>
                    As requisições de titulares (confirmação, acesso, correção ou eliminação) relativas a
                    membros de grupos devem ser atendidas por você. O HNBCRM disponibiliza os meios para
                    isso: deixar de acompanhar o grupo apaga a lista de participantes e excluir o canal
                    remove os dados das salas associadas.
                  </Trans>
                </li>
              </ul>
            </LegalSection>

            <LegalSection id="teste" title={t`7. Teste gratuito, preço, reajuste e preço de fundador`}>
              <p>
                <Trans>
                  <span className="text-text-primary font-medium">Teste gratuito.</span> Quem cria uma
                  organização recebe {trialDays} dias do plano {trialPlan}, com {trialAi} atendimentos IA, sem
                  precisar informar cartão. Se você não cadastrar um cartão, não há cobrança ao fim do teste.
                  Se você cadastrar um cartão ou pagar uma fatura durante o teste, a cobrança é feita na hora e
                  o plano pago começa nesse momento (cláusula 8.3). É permitido um teste por pessoa; criar
                  contas para obter novos testes é abuso e pode levar ao encerramento. Sem cartão cadastrado,
                  ao fim do teste a conta passa a só leitura (cláusula 8) até a contratação de um plano.
                </Trans>
              </p>
              <p id="reajuste">
                <Trans>
                  <span className="text-text-primary font-medium">Preço e reajuste.</span> Os preços são em
                  reais e constam da{" "}
                  <Link to="/precos" className="text-brand-400 hover:text-brand-300 transition-colors">
                    página de preços
                  </Link>
                  . O preço contratado não muda durante os primeiros 12 meses. Depois, o valor pode ser
                  reajustado uma vez por ano pela variação do IPCA, ou por nova tabela, com aviso de 30
                  dias por e-mail e direito de cancelar sem multa antes de o novo valor valer.
                </Trans>
              </p>
              <p>
                <Trans>
                  <span className="text-text-primary font-medium">Preço de fundador.</span> Os 20 primeiros
                  novos pagantes têm 30% de desconto sobre a tabela por 12 meses corridos, contados do
                  primeiro pagamento. Ao fim desse prazo, o plano segue na tabela vigente, e perde o desconto
                  quem ficar inadimplente além do prazo da cláusula 8 ou cancelar.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="inadimplencia" title={t`8. Pagamento, renovação automática, atraso e modo só leitura`}>
              <p id="formas-de-pagamento">
                <Trans>
                  <span className="text-text-primary font-medium">8.1 Formas de pagamento.</span> Você pode pagar por cartão de crédito, com renovação automática, ou por fatura (Pix ou boleto), e emitimos nota fiscal a cada pagamento. O pagamento é processado pelo Asaas, nosso provedor de pagamentos.
                </Trans>
              </p>
              <p id="cartao-renovacao">
                <Trans>
                  <span className="text-text-primary font-medium">8.2 Cartão de crédito: renovação automática.</span> Se você escolher o cartão, a assinatura é renovada automaticamente, todo mês ou todo ano, conforme o ciclo que você escolheu. A cada renovação cobramos o valor do plano vigente no mesmo cartão, até você cancelar. Antes de confirmar, você vê o valor, o ciclo e a data da cobrança no app ou na página segura do Asaas. Ao confirmar o cadastro do cartão, você autoriza essas cobranças recorrentes. Os dados do cartão são digitados na página segura do Asaas (cláusula 8.4).
                </Trans>
              </p>
              <p id="cartao-teste">
                <Trans>
                  <span className="text-text-primary font-medium">8.3 Cartão cadastrado durante o teste gratuito.</span> Se você cadastrar o cartão ou pagar uma fatura durante o teste, a cobrança é feita na hora, no valor do plano escolhido. Confirmado o pagamento, o teste termina e o plano pago começa naquele momento, com um novo ciclo contado a partir dessa data. Quem quiser desistir pode usar o cancelamento ou o reembolso de 7 dias do primeiro pagamento (cláusula 10). Quem não cadastrar pagamento mantém o teste até o fim, quando a conta passa a só leitura (cláusula 7).
                </Trans>
              </p>
              <p id="dados-do-cartao">
                <Trans>
                  <span className="text-text-primary font-medium">8.4 Dados do cartão.</span> Os dados do cartão são informados na página segura do Asaas. O HNBCRM não recebe nem armazena número, validade ou código de segurança do cartão. Guardamos apenas a bandeira e os quatro últimos dígitos, para você reconhecer o cartão, e o resultado das cobranças.
                </Trans>
              </p>
              <p id="pix-boleto">
                <Trans>
                  <span className="text-text-primary font-medium">8.5 Pix e boleto.</span> A fatura (Pix ou boleto) continua disponível. No plano anual, é uma opção normal. No plano mensal, exige que você aceite pagar a fatura todo mês. Pagando por fatura, você recebe uma a cada ciclo e precisa pagar cada uma. Não há renovação automática nem débito sem a sua ação.
                </Trans>
              </p>
              <p id="atraso">
                <Trans>
                  <span className="text-text-primary font-medium">8.6 Cobrança recusada e atraso.</span> Se o banco recusar a cobrança no cartão,
                  avisamos por e-mail e o Asaas pode tentar de novo nos dias seguintes. Para quem já é
                  pagante, a conta continua funcionando enquanto você regulariza (por exemplo, informando
                  outro cartão). No teste, se a cobrança no cartão for recusada, o plano pago não começa e o
                  teste segue até o seu fim normal. Se o atraso de uma
                  fatura ou cobrança de quem já pagou algum ciclo passar de 7 dias, a conta{" "}
                  <span className="text-text-primary font-medium">poderá ser colocada em modo só leitura</span>
                  , por decisão nossa, caso a caso: a equipe continua vendo tudo e exportando os dados, mas a
                  IA e o envio de mensagens e campanhas ficam pausados. As mensagens que chegarem continuam
                  sendo gravadas. Pagando o valor em aberto, o acesso volta.
                </Trans>
              </p>
              <p id="avisos-cobranca">
                <Trans>
                  <span className="text-text-primary font-medium">8.7 Avisos por e-mail.</span> Enviamos aos administradores da organização dois tipos de e-mail sobre cobrança. Avisos que protegem a conta, como cartão recusado, fatura vencida, modo só leitura, cancelamento e reembolso, não podem ser desativados. Avisos de conveniência, como o recibo de pagamento e os demais avisos de cobrança, podem ser desativados em Configurações › Notificações ou por um link no próprio e-mail.
                </Trans>
              </p>
              <p id="dados-e-multa">
                <Trans>
                  <span className="text-text-primary font-medium">8.8 Dados e multa.</span> Nunca apagamos dados por atraso de pagamento. Em caso de multa e juros por atraso, valem os limites da lei.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="exportacao" title={t`9. Exportação dos dados e portabilidade`}>
              <p>
                <Trans>
                  Você pode exportar os dados da organização a qualquer momento, inclusive com a conta em
                  só leitura, com o teste encerrado ou em atraso. Guardamos os dados por 90 dias após o
                  cancelamento ou o fim do teste não contratado, para que você exporte; depois disso eles
                  podem ser eliminados, com aviso prévio, salvo obrigação legal. Os dados que você insere continuam sendo seus.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="cancelamento" title={t`10. Troca de plano, cancelamento e reembolso`}>
              <p id="troca-de-plano">
                <Trans>
                  <span className="text-text-primary font-medium">Troca de plano.</span> Você troca de plano
                  pelo painel "Uso e fatura". No upgrade, cobramos hoje só a diferença proporcional aos dias
                  restantes do ciclo, no mesmo meio de pagamento (cartão ou fatura). A data da sua cobrança
                  não muda, e o valor novo vale a partir da próxima cobrança. O plano muda quando o
                  pagamento da diferença for confirmado. Se a diferença for menor que R$ 5,00, não há
                  cobrança imediata: o plano novo vale já e o valor novo é cobrado a partir da próxima
                  renovação. No downgrade e na redução de canais, a troca vale a partir do próximo ciclo,
                  sem devolução, e até lá você continua com o plano atual. Dá para desfazer um downgrade
                  agendado antes da data. Os canais extras (R$ 79 por mês cada) e o adicional Grupos com IA
                  do plano Essencial (R$ 99 por mês) seguem a mesma regra: aumentar no meio do ciclo cobra a
                  diferença proporcional, e diminuir vale no próximo ciclo.
                </Trans>
              </p>
              <p id="trocar-cartao">
                <Trans>
                  <span className="text-text-primary font-medium">Trocar o cartão ou a forma de pagamento.</span> Você pode trocar o cartão, ou passar
                  de fatura (Pix ou boleto) para cartão automático, pelo painel "Uso e fatura". Você informa
                  o novo cartão na página segura do Asaas, e a cobrança anterior só é encerrada depois que
                  a nova for confirmada. Para voltar do cartão para a fatura, fale com a gente em{" "}
                  <a
                    href={contactMailto}
                    className="text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    {contactEmail}
                  </a>
                  .
                </Trans>
              </p>
              <p>
                <Trans>
                  <span className="text-text-primary font-medium">Cancelamento.</span> Você pode cancelar a
                  qualquer momento em Configurações › Uso e fatura, sem multa e sem fidelidade. Cancelar
                  encerra a renovação automática: não haverá novas cobranças no cartão. O acesso vale até o
                  fim do período já pago; depois a conta passa para modo leitura, com a exportação dos dados
                  liberada. Antes do fim do período você pode reativar a
                  assinatura, sem cobrança no ato. Se preferir, também atendemos pedidos de cancelamento por
                  e-mail, em{" "}
                  <a
                    href={contactMailto}
                    className="text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    {contactEmail}
                  </a>
                  . Podemos encerrar o serviço por violação destes Termos, abuso, fraude ou exigência legal,
                  com aviso prévio de 30 dias, salvo nos casos graves.
                </Trans>
              </p>
              <p id="reembolso">
                <Trans>
                  <span className="text-text-primary font-medium">Reembolso de 7 dias.</span> Para todos os
                  clientes, devolvemos o valor integral do primeiro pagamento se você pedir em até 7 dias
                  corridos depois dele, sem precisar explicar o motivo. Pelo painel, quando houver um único
                  pagamento, o reembolso é automático, pelo mesmo meio de pagamento, e a conta passa para
                  modo leitura. No cartão, o estorno é feito pelo mesmo cartão e pode levar até 10 dias
                  úteis para aparecer na fatura, conforme o prazo do emissor. Nos demais casos (por exemplo, depois de uma troca de plano), fale com a
                  gente e devolvemos o primeiro pagamento. As renovações não são reembolsáveis, salvo
                  exigência legal. Ficam
                  fora dessa garantia serviços de implantação já executados a seu pedido, atendimentos extras
                  já consumidos e taxas de terceiros (Meta, provedor de IA). O serviço é contratado para uso
                  profissional; essa garantia é uma liberalidade nossa e, quando o Código de Defesa do
                  Consumidor se aplicar ao seu caso, nada aqui reduz os direitos que ele garante.
                </Trans>
              </p>
              <p id="avisos-renovacao">
                <Trans>
                  <span className="text-text-primary font-medium">Avisos sobre renovação.</span> Quando disponível, avisamos por e-mail antes da renovação; esse aviso é uma cortesia e não é condição da cobrança. Ele pode ser desativado (cláusula 8.7), e a falta dele não impede a cobrança nem muda a data de renovação, que é a que você viu ao contratar.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="ia" title={t`11. Inteligência artificial`}>
              <p>
                <Trans>
                  As respostas geradas por IA podem conter erros. Você define a persona, os horários e os
                  repasses para a equipe, e responde pelo conteúdo enviado aos seus contatos. A IA é opcional
                  e só funciona depois de ativada por um administrador. É proibido usá-la para spam ou
                  finalidade ilícita. O conteúdo necessário à resposta é enviado ao provedor de modelo de
                  linguagem configurado, conforme a{" "}
                  <Link to="/privacidade" className="text-brand-400 hover:text-brand-300 transition-colors">
                    Política de Privacidade
                  </Link>
                  .
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="propriedade" title={t`12. Propriedade intelectual e licença de uso`}>
              <p>
                <Trans>
                  O software é licenciado para uso como serviço durante a vigência da assinatura. Esta
                  assinatura não transfere código nem direitos de propriedade intelectual. A marca, o nome, o
                  logotipo e os elementos de identidade visual "HNBCRM" não são licenciados para uso fora do
                  serviço.
                </Trans>
              </p>
              <p>
                <Trans>
                  Os dados que você insere na plataforma permanecem seus. Você concede ao HNBCRM apenas as
                  permissões necessárias para operar o serviço em seu nome.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="sla" title={t`13. Disponibilidade e suporte`}>
              <p>
                <Trans>
                  Trabalhamos para manter o serviço disponível, mas a disponibilidade é uma meta, não uma
                  garantia: ela depende de provedores como infraestrutura de nuvem, Meta e meios de
                  pagamento. Avisamos por e-mail os incidentes relevantes. O suporte é feito por e-mail em{" "}
                  <a
                    href={contactMailto}
                    className="text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    {contactEmail}
                  </a>{" "}
                  em todos os planos e, a partir do plano {profissionalLabel}, também por WhatsApp.
                </Trans>
              </p>
              <p>
                <Trans>
                  O uso de mensagens, contatos, funis e leads não tem limite de quantidade nos planos, desde
                  que dentro de um uso razoável da plataforma.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="limitacao" title={t`14. Limitação de responsabilidade`}>
              <p>
                <Trans>
                  O serviço é fornecido "conforme disponível". Na máxima extensão permitida pela lei
                  aplicável, a responsabilidade total do HNBCRM por qualquer reclamação fica limitada ao
                  valor que você pagou nos 12 meses anteriores ao fato, e não respondemos por danos indiretos
                  ou lucros cessantes, incluindo as perdas relacionadas ao canal WhatsApp não oficial da
                  cláusula 5. Isso não exclui a responsabilidade por vício do serviço que a lei não permita
                  excluir.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="lgpd" title={t`15. Proteção de dados e suboperadores`}>
              <p>
                <Trans>
                  Em relação aos dados dos seus contatos e leads, a sua organização é a controladora e o
                  HNBCRM é operador, tratando os dados conforme as suas instruções. Para operar o serviço
                  contamos com suboperadores: infraestrutura de backend (Convex), hospedagem do front
                  (Vercel), envio de e-mails (Resend), provedores de IA configurados, Meta (canais oficiais)
                  e meio de pagamento (Asaas). A lista completa e os demais detalhes estão na{" "}
                  <Link to="/privacidade" className="text-brand-400 hover:text-brand-300 transition-colors">
                    Política de Privacidade
                  </Link>
                  . O encarregado de dados atende em{" "}
                  <a
                    href={dpoMailto}
                    className="text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    {dpoEmail}
                  </a>
                  .
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="alteracoes" title={t`16. Alterações destes Termos`}>
              <p>
                <Trans>
                  Podemos atualizar estes Termos. Avisamos por e-mail e no aplicativo com 30 dias de
                  antecedência, e quem discordar pode cancelar sem multa. Mudanças materiais (preço,
                  franquias, reembolso, tratamento de dados) exigem o seu aceite ativo, e continuar usando o
                  serviço não vale como aceite delas. Mudanças não materiais (correções, esclarecimentos
                  e ajustes de redação) valem com o aviso prévio.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="foro" title={t`17. Aceite eletrônico, lei e foro`}>
              <p>
                <Trans>
                  O aceite destes Termos é feito por meio eletrônico, ao marcar a caixa de aceite no cadastro
                  ou ao clicar em aceitar quando há uma nova versão. As partes reconhecem como válidos o registro do aceite
                  (versão, data e hora) e os demais meios eletrônicos de comprovação (MP 2.200-2/2001, art. 10,
                  § 2º). Estes Termos são regidos pelas leis da República Federativa do Brasil. Fica eleito o
                  foro da comarca do domicílio do consumidor, quando houver relação de consumo, e, nos demais
                  casos, o foro da comarca do domicílio do fornecedor.
                </Trans>
              </p>
            </LegalSection>

            <LegalSection id="contato" title={t`18. Contato`}>
              <p>
                <Trans>
                  Dúvidas, cancelamento e pedidos de reembolso: {" "}
                  <a
                    href={contactMailto}
                    className="text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    {contactEmail}
                  </a>
                  . Veja também a nossa{" "}
                  <Link to="/privacidade" className="text-brand-400 hover:text-brand-300 transition-colors">
                    Política de Privacidade
                  </Link>
                  .
                </Trans>
              </p>
            </LegalSection>
          </div>
        </main>

        <Footer />
      </div>
    </>
  );
}
