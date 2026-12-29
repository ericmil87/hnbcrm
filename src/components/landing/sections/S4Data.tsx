import type { ReactNode } from "react";
import { Bubble, AttachmentBubble, MiniFunnel, PhoneNotification } from "../kit";
import { Building2, Globe, Megaphone, Users } from "lucide-react";
import { HelpRequest, SceneBox, SceneChip, SceneTag } from "./S3Parts";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

/** Perfis, dores e cenas da seção S4 (copy aprovada em 11/11/2026). As cenas são exemplos (a seção avisa uma vez, no rodapé). */

export interface ProfilePain {
  today: string;
  with: string;
  /** Nome acessível da cena. */
  sceneLabel: string;
  scene: ReactNode;
}

export interface ProfileTab {
  id: string;
  label: string;
  pains: readonly ProfilePain[];
  /** Nota fixa da aba (o que ainda não existe). */
  note?: string;
}

const FUNNEL_COLUMNS = defineCopy(() => [
  { id: "novo", title: t`Novo` },
  { id: "qualificado", title: t`Qualificado` },
  { id: "visita", title: t`Visita marcada` },
] as const);

const FUNNEL_CARDS = defineCopy(() => [
  { id: "c1", title: "Camila", columnId: "novo" },
  { id: "c2", title: "Diego", columnId: "novo" },
  { id: "c3", title: "Bia", columnId: "novo" },
  { id: "c4", title: "Tomás", columnId: "novo" },
  { id: "c5", title: "Rafael", subtitle: t`2 quartos · financiamento`, columnId: "qualificado" },
  { id: "c6", title: "Helena", columnId: "qualificado" },
  { id: "c7", title: "Lúcia", subtitle: t`Visita sábado, 10h`, columnId: "visita" },
  { id: "c8", title: "Marcos", subtitle: t`Cobertura · à vista`, columnId: "visita" },
] as const);

const UNIT_BARS = defineCopy(() => [
  { name: t`Centro`, count: 52 },
  { name: t`Norte`, count: 41 },
  { name: t`Sul`, count: 35 },
] as const);

/** Mini-painel de Relatórios (números ilustrativos): três KPIs e conversas por unidade. */
function ReportsPanel() {
  const max = Math.max(...UNIT_BARS.map((u) => u.count));
  return (
    <div className="flex flex-col justify-center rounded-card border border-border-subtle bg-surface-raised p-3 shadow-card">
      <p className="flex items-center justify-between gap-2 text-sm font-semibold text-text-primary">
        <Trans>Relatórios</Trans>
        <span className="text-caption font-normal text-text-muted"><Trans>números ilustrativos</Trans></span>
      </p>
      <dl className="mt-3 grid grid-cols-3 gap-2">
        {[
          [t`Primeira resposta`, t`1 min 40 s`],
          [t`Conversas hoje`, "128"],
          [t`Convertidas`, "31%"],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-field bg-surface-sunken p-2">
            <dt className="text-caption leading-tight text-text-muted">{label}</dt>
            <dd className="mt-1 text-base font-semibold tabular-nums leading-tight text-text-primary">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-caption font-semibold text-text-secondary"><Trans>Conversas por unidade</Trans></p>
      <ul className="mt-1.5 space-y-2">
        {UNIT_BARS.map((u) => (
          <li key={u.name} className="grid grid-cols-[3.25rem_1fr_2rem] items-center gap-2 text-caption">
            <span className="text-text-secondary">{u.name}</span>
            <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-surface-sunken">
              <span className="block h-full rounded-full bg-brand-600" style={{ width: `${Math.round((u.count / max) * 100)}%` }} />
            </span>
            <span className="text-right font-semibold tabular-nums text-text-primary">{u.count}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-caption text-text-secondary"><Trans>Atendidas pelo time: IA e equipe juntas.</Trans></p>
    </div>
  );
}

export const PROFILE_TABS: readonly ProfileTab[] = defineCopy(() => [
  {
    id: "clinica",
    label: t`Clínica e consultório`,
    pains: [
      {
        today: t`Paciente chama às 22h e só tem resposta no dia seguinte.`,
        with: t`O Atendente responde na hora, do jeito da sua clínica, e a recepção confirma o horário.`,
        sceneLabel: t`Exemplo: paciente pergunta o preço à noite`,
        scene: (
          <SceneBox>
            <Bubble variant="in" label={t`Paciente`} time="22:07" enter>
              <Trans>Quanto custa a consulta com a dermatologista?</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Atendente IA`} time="22:07" enter enterDelayMs={400}>
              <Trans>A consulta é R$ 350. Qual dia e período ficam melhor para você? A recepção confirma o horário amanhã cedo.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`A recepção atende telefone, balcão e WhatsApp ao mesmo tempo.`,
        with: t`Quando a IA não sabe, ela passa para a recepção com o resumo da conversa pronto.`,
        sceneLabel: t`Exemplo: pedido de ajuda para a recepção`,
        scene: (
          <SceneBox>
            <HelpRequest title={t`Carla quer saber se o convênio cobre o procedimento`} enter />
            <Bubble variant="out" label={t`Recepção`} time="10:31" enter enterDelayMs={400}>
              <Trans>Assumi. Vou conferir com o convênio e já te respondo.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`Quem pediu orçamento some, e ninguém lembra de voltar a falar.`,
        with: t`A IA volta a falar com quem sumiu e, antes de mandar, lê a conversa de novo. Se o cliente já resolveu, ela não manda.`,
        sceneLabel: t`Exemplo: retorno agendado pela IA`,
        scene: (
          <SceneBox>
            <Bubble variant="system" enter>
              <Trans>Retorno agendado pela IA · quinta, 10h</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Atendente IA`} time={t`quinta, 10:00`} enter enterDelayMs={400}>
              <Trans>Oi, Bruno! Ficou alguma dúvida sobre o orçamento do clareamento?</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
    ],
  },
  {
    id: "terapeuta",
    label: t`Terapeuta e autônomo`,
    pains: [
      {
        today: t`A mensagem chega no meio da sessão, e o cliente desiste de esperar.`,
        with: t`A IA escreve a resposta e você aprova com um toque quando sair da sessão.`,
        sceneLabel: t`Exemplo: sugestão da IA para aprovar`,
        scene: (
          <SceneBox>
            <Bubble variant="in" label={t`Cliente`} time="15:20" enter>
              <Trans>Oi! Você atende online? Qual o valor?</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Sugestão da IA`} time="15:20" enter enterDelayMs={400}>
              <Trans>Atendo online e presencial. A sessão é R$ 150. Quer que eu te passe os horários?</Trans>
              <br />
              <SceneTag><Trans>Aprovar</Trans></SceneTag>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`O comprovante do Pix se perde no meio da conversa.`,
        with: t`O cliente manda o print e a IA lê. Quem confirma o pagamento é você.`,
        sceneLabel: t`Exemplo: comprovante enviado pelo cliente`,
        scene: (
          <SceneBox>
            <AttachmentBubble variant="in" kind="image" name="comprovante.jpg" label={t`Cliente`} time="18:02" enter />
            <Bubble variant="ai" label={t`Atendente IA`} time="18:02" enter enterDelayMs={400}>
              <Trans>Recebi o seu comprovante de R$ 150. A Júlia confirma o pagamento e te avisa.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`Você só vê o que ficou pendente quando abre o computador.`,
        with: t`No Telegram, você recebe os pedidos de ajuda e o resumo do dia, e resolve dali mesmo.`,
        sceneLabel: t`Exemplo: aviso do Copiloto no Telegram`,
        scene: (
          <SceneBox className="justify-center">
            <PhoneNotification
              app="Telegram"
              time="08:00"
              title={t`Copiloto`}
              body={t`Bom dia. Dois pedidos de ajuda esperam por você e há um retorno para hoje.`}
              actions={[{ label: t`Aceitar`, primary: true }, { label: t`Instruir a IA` }]}
              enter
            />
          </SceneBox>
        ),
      },
    ],
  },
  {
    id: "corretor",
    label: t`Corretor e imobiliária`,
    note: t`Estamos construindo com corretores: distribuição automática de leads e envio de book e planta ainda não existem.`,
    pains: [
      {
        today: t`O lead do anúncio chega à noite e esfria até de manhã.`,
        with: t`O Atendente responde no primeiro minuto e já pergunta valor, prazo e financiamento.`,
        sceneLabel: t`Exemplo: lead do anúncio à noite`,
        scene: (
          <SceneBox>
            <div className="flex flex-wrap gap-1.5">
              <SceneChip icon={Megaphone}><Trans>Anúncio · Apto 2 quartos</Trans></SceneChip>
            </div>
            <Bubble variant="in" label={t`Cliente`} time="21:40" enter>
              <Trans>Vi o apartamento de 2 quartos. Podemos conversar?</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Atendente IA`} time="21:40" enter enterDelayMs={400}>
              <Trans>Claro, Rafael! Para eu te ajudar melhor: você pensa em financiar? E para quando seria a mudança?</Trans>
            </Bubble>
            <Bubble variant="in" label={t`Cliente`} time="21:42" enter enterDelayMs={800}>
              <Trans>Vou financiar, sim. A mudança seria em uns 3 meses.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`O lead some depois do primeiro contato.`,
        with: t`A IA volta a falar na data certa e não manda se o lead já resolveu.`,
        sceneLabel: t`Exemplo: retorno ao lead na segunda`,
        scene: (
          <SceneBox>
            <Bubble variant="system" enter>
              <Trans>Retorno agendado pela IA · Rafael · segunda, 10h</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Atendente IA`} time={t`segunda, 10:00`} enter enterDelayMs={400}>
              <Trans>Oi, Rafael! Conseguiu ver a simulação do financiamento?</Trans>
            </Bubble>
            <Bubble variant="in" label="Rafael" time="10:12" enter enterDelayMs={800}>
              <Trans>Vi sim! Pode marcar uma visita no sábado?</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`Você não sabe em que pé está cada lead.`,
        with: t`Cada lead na sua etapa do Funil, com a conversa junto. Você vê quem espera visita e quem ainda precisa de resposta.`,
        sceneLabel: t`Exemplo: Funil com leads`,
        scene: <MiniFunnel columns={FUNNEL_COLUMNS} cards={FUNNEL_CARDS} enter label={t`Funil de exemplo`} className="h-full [&>div]:h-full [&>div>div]:min-h-[12rem]" />,
      },
    ],
  },
  {
    id: "comunidade",
    label: t`Comunidade e eventos`,
    pains: [
      {
        today: t`Os grupos de WhatsApp ficam parados durante a semana.`,
        with: t`Publicações programadas nos grupos, com texto seu ou mensagem do dia escrita pela IA, com aprovação se você quiser. Só na conexão por QR code.`,
        sceneLabel: t`Exemplo: mensagem do dia no grupo`,
        scene: (
          <SceneBox>
            <div className="flex flex-wrap gap-1.5">
              <SceneChip icon={Users}><Trans>Grupo · Roda de conversa</Trans></SceneChip>
            </div>
            <Bubble variant="system" enter>
              <Trans>Publicação programada · 07:30</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Mensagem do dia`} time="07:30" enter enterDelayMs={400}>
              <Trans>Bom dia! Sábado tem roda de conversa às 16h. Traga quem você quiser.</Trans>
            </Bubble>
            <Bubble variant="in" label="Marina" time="07:41" enter enterDelayMs={800}>
              <Trans>Eu vou! Levo a Paula junto.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`Toda hora alguém pergunta a data do próximo encontro.`,
        with: t`No grupo, a IA só responde quando é mencionada. Ela consulta a agenda que você indicar e manda o flyer.`,
        sceneLabel: t`Exemplo: a IA responde no grupo quando é mencionada`,
        scene: (
          <SceneBox>
            <div className="flex flex-wrap gap-1.5">
              <SceneChip icon={Users}><Trans>Grupo · Roda de conversa</Trans></SceneChip>
            </div>
            <Bubble variant="in" label={t`Membro do grupo`} time="12:15" enter>
              <Trans>@Assistente quando é o próximo encontro?</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Atendente IA`} time="12:15" enter enterDelayMs={400}>
              <Trans>Dia 22, às 19h, no espaço de sempre. Quer que eu mande o flyer?</Trans>
            </Bubble>
            <Bubble variant="in" label={t`Membro do grupo`} time="12:16" enter enterDelayMs={800}>
              <Trans>Quero, obrigado!</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`Quem se inscreve pelo site fica sem resposta.`,
        with: t`O formulário do site cria o lead no Funil, e as boas-vindas saem no WhatsApp.`,
        sceneLabel: t`Exemplo: boas-vindas após inscrição pelo site`,
        scene: (
          <SceneBox>
            <div className="flex flex-wrap gap-1.5">
              <SceneChip icon={Globe}><Trans>Formulário do site</Trans></SceneChip>
            </div>
            <Bubble variant="system" enter>
              <Trans>Lead novo no Funil · Patrícia</Trans>
            </Bubble>
            <Bubble variant="ai" label={t`Atendente IA`} time="09:03" enter enterDelayMs={400}>
              <Trans>Oi, Patrícia! Recebi sua inscrição. Posso te mandar os detalhes do encontro?</Trans>
            </Bubble>
            <Bubble variant="in" label="Patrícia" time="09:05" enter enterDelayMs={800}>
              <Trans>Pode sim! Estou ansiosa.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
    ],
  },
  {
    id: "rede",
    label: t`Rede com várias unidades`,
    pains: [
      {
        today: t`Cada unidade atende de um jeito.`,
        with: t`Unidade e departamento em cada conversa, com fila e transferência com nota.`,
        sceneLabel: t`Exemplo: conversa transferida entre departamentos`,
        scene: (
          <SceneBox>
            <div className="flex flex-wrap gap-1.5">
              <SceneChip icon={Building2}><Trans>Unidade Centro</Trans></SceneChip>
              <SceneChip><Trans>Departamento Reservas</Trans></SceneChip>
            </div>
            <Bubble variant="in" label={t`Hóspede`} time="18:20" enter>
              <Trans>Vou chegar só às 23h. Tem problema?</Trans>
            </Bubble>
            <Bubble variant="system" enter enterDelayMs={400}>
              <Trans>Transferida para Recepção, com a nota "Hóspede chega às 23h."</Trans>
            </Bubble>
            <Bubble variant="out" label={t`Recepção`} time="18:24" enter enterDelayMs={800}>
              <Trans>Tudo certo, já vi a nota. Deixamos o seu check-in pronto para as 23h.</Trans>
            </Bubble>
          </SceneBox>
        ),
      },
      {
        today: t`O gestor não enxerga a operação.`,
        with: t`Os Relatórios mostram a primeira resposta, as conversas por unidade e por departamento e quantas foram convertidas.`,
        sceneLabel: t`Exemplo: tela de Relatórios`,
        scene: <ReportsPanel />,
      },
      {
        today: t`O hóspede escreve em outro idioma.`,
        with: t`A equipe lê e responde em português. A mensagem sai no idioma do cliente. Tradução automática é módulo opcional.`,
        sceneLabel: t`Exemplo: tradução automática`,
        scene: (
          <SceneBox>
            <div className="flex flex-wrap gap-1.5">
              <SceneChip icon={Globe}><Trans>Idioma · inglês</Trans></SceneChip>
            </div>
            <Bubble variant="in" label={t`Cliente`} time="20:40" enter>
              Hi! Do you have a room for two this Friday?
              <span className="mt-1 block border-t border-border-subtle pt-1 text-caption text-text-secondary">
                <span className="font-semibold"><Trans>Traduzido:</Trans></span> <Trans>Oi! Vocês têm quarto para dois nesta sexta?</Trans>
              </span>
            </Bubble>
            <Bubble variant="out" label={t`Equipe`} time="20:41" enter enterDelayMs={400}>
              <Trans>Temos, sim. Quer que eu reserve?</Trans>
              <br />
              <SceneTag><Trans>Sai em inglês</Trans></SceneTag>
            </Bubble>
          </SceneBox>
        ),
      },
    ],
  },
]);
