import { t } from "@lingui/core/macro";
import type { RuleCode } from "../../convex/lib/schedRules";
import { defineCopy } from "@/i18n/defineCopy";
import { AI_AND_LINK_SHORT_CAP, AI_AND_LINK_SHOW } from "./agendaClientSelfService";

/**
 * Glossário da interface (PT-BR). Fonte única para rótulos de menu, títulos de
 * página e estados vazios. Só rótulos: rotas, ids, enums e nomes de função não
 * mudam. Detalhes e justificativas: `.claude/plans/frontend-v2/03-reorganizacao-vocabulario.md` § 1.2.
 */
export const VOCAB = defineCopy(() => ({
  conversations: { one: t`conversa`, many: t`conversas`, nav: t`Conversas`, title: t`Conversas`, empty: { title: t`Nenhuma conversa ainda`, hint: t`As conversas aparecem aqui quando um cliente manda mensagem para o seu WhatsApp.` } },
  attention: {
    nav: t`Requer atenção`,
    title: t`Requer atenção`,
    subtitle: t`Conversas em que a IA pediu ajuda a alguém da equipe`,
    item: t`pedido de ajuda`,
    accept: t`Assumir conversa`,
    giveBack: t`Devolver à IA`,
    view: t`Ver conversa`,
    emptyTitle: t`Tudo em dia`,
    emptyHint: t`Quando a IA precisar de alguém da equipe, a conversa aparece aqui.`,
  },
  funnel: { one: t`funil`, many: t`funis`, nav: t`Funil`, title: t`Funil de vendas`, new: t`Novo funil`, empty: { title: t`Nenhum funil ainda`, hint: t`Crie o primeiro funil para acompanhar cada lead da primeira conversa até a venda.` } },
  stage: { one: t`etapa`, many: t`etapas`, new: t`Nova etapa` },
  lead: { one: t`lead`, many: t`leads`, new: t`Novo lead`, article: t`o` },
  contact: { one: t`contato`, many: t`contatos`, nav: t`Contatos`, new: t`Novo contato`, empty: { title: t`Nenhum contato ainda`, hint: t`Os contatos surgem quando alguém escreve para você, ou adicione o primeiro.` } },
  attendant: {
    name: t`Atendente IA`,
    short: t`a IA`,
    modeSuggest: t`Sugerir respostas`,
    modeSuggestHint: t`Você revisa antes de enviar`,
    modeAuto: t`Responder sozinha`,
    modeClassify: t`Só classificar`,
    modeClassifyHint: t`A IA acompanha a conversa, classifica o lead e move de etapa. Quem responde é a equipe.`,
    draft: t`Resposta sugerida`,
  },
  copilot: { name: t`Copiloto`, hint: t`Assistente da sua equipe` },
  translation: { name: t`Tradução automática`, hint: t`Ler e responder em outros idiomas sem sair da conversa` },
  whatsappQr: t`WhatsApp por QR code`,
  whatsappOfficial: t`WhatsApp oficial (Meta)`,
  connectNumber: t`Conectar número`,
  connectionCode: t`código de conexão`,
  channel: { one: t`canal`, many: t`canais` },
  origin: { one: t`origem`, many: t`origens`, title: t`Origem`, leadSources: t`Origens dos leads`, none: t`Sem origem`, unknown: t`Origem desconhecida` },
  label: { one: t`etiqueta`, many: t`Etiquetas` },
  followUp: { name: t`Follow-up`, many: t`Follow-ups` },
  draft: { name: t`Rascunho` },
  persona: t`Jeito de atender`,
  knowledge: t`O que a IA sabe do seu negócio`,
  qualification: {
    name: t`Qualificação`,
    budget: t`Orçamento`,
    authority: t`Quem decide`,
    need: t`Necessidade`,
    timeline: t`Prazo`,
  },
  viewMode: { board: t`Modo quadro`, list: t`Modo lista`, saved: t`Filtros salvos` },
  audit: { nav: t`Histórico de alterações`, title: t`Histórico de alterações`, empty: { title: t`Nenhuma alteração registrada`, hint: t`As alterações aparecem aqui conforme a equipe e a IA trabalham.` } },
  reports: { nav: t`Relatórios`, title: t`Relatórios`, empty: { title: t`Sem movimento neste período`, hint: t`Quando chegarem conversas no WhatsApp, os relatórios se preenchem sozinhos.` } },
  unitsAndDepartments: t`Unidades e departamentos`,
  department: { one: t`departamento`, many: t`departamentos`, title: t`Departamento` },
  industry: t`Ramo de atividade`,
  optOuts: { tab: t`Descadastrados`, hint: t`Pediu para não receber mensagens` },
  aiAgent: t`Agente de IA`,
  roles: { agent: t`Atendente`, admin: t`Administrador`, manager: t`Gerente` },
  guardrails: t`Limite de respostas seguidas`,
  modelAi: t`Modelo de IA`,
  apiKeys: t`Chaves de integração`,
  billing: { name: t`Uso e fatura` },
  webhooks: { name: t`Webhooks`, hint: t`avisos automáticos para outros sistemas` },
  agenda: { nav: t`Agenda`, title: t`Agenda`, empty: { title: t`Nada na agenda`, hint: t`Crie um evento ou uma tarefa com data para ver tudo aqui.` } },
  /**
   * Agenda v2 (módulo opcional `scheduling`). Verbo da UI = "Marcar horário", substantivo = "Agendamento".
   * Nunca "Agendar": esse verbo já é programar o envio de uma mensagem. Textos com `{variavel}` passam
   * por `fillVocab` (`src/lib/agendaCopy.ts`); os de contagem com plural ficam em funções de lá.
   */
  scheduling: {
    name: t`Agendamento`,
    one: t`agendamento`,
    many: t`agendamentos`,
    book: t`Marcar horário`,
    bookAgain: t`Marcar outro horário`,
    reschedule: t`Remarcar`,
    cancel: t`Cancelar horário`,
    undo: t`Desfazer`,
    approve: t`Aprovar`,
    decline: t`Recusar`,
    otherSlot: t`Outro horário`,
    edit: t`Editar`,
    ignore: t`Ignorar`,
    openToday: t`Abrir hoje`,
    closeToday: t`Fechar hoje`,
    blockSlot: t`Bloquear horário`,
    swapRoom: t`Trocar sala`,
    forceBook: t`Marcar mesmo assim`,
    seeOtherDay: t`Ver outro dia`,
    nextAppointment: t`Próximo horário`,
    status: {
      pending_approval: t`Aguardando aprovação`,
      scheduled: t`Marcado`,
      confirmed: t`Confirmado`,
      checked_in: t`Chegou`,
      completed: t`Atendido`,
      no_show: t`Faltou`,
      cancelled: t`Cancelado`,
      rescheduled: t`Remarcado`,
    },
    /** Proposta (aguardando aprovação) cujo horário passou: não é um status do servidor, é uma leitura da tela. */
    proposalExpired: t`Vencida`,
    origin: { ai: t`IA`, staff: t`Equipe`, link: t`Link` },
    originHint: {
      ai: t`Marcado pela IA`,
      staff: t`Marcado pela equipe`,
      link: t`Marcado pelo link público`,
    },
    resource: {
      person: { one: t`profissional`, many: t`profissionais`, title: t`Profissional` },
      room: { one: t`sala`, many: t`salas`, title: t`Sala` },
      equipment: { one: t`equipamento`, many: t`equipamentos`, title: t`Equipamento` },
      any: { one: t`recurso`, many: t`recursos`, title: t`Recurso` },
      group: t`Salas e profissionais`,
    },
    service: { one: t`serviço`, many: t`serviços`, title: t`Serviço` },
    vacancy: { label: t`vagas`, full: t`Cheio` },
    settings: {
      group: t`Agenda`,
      general: { label: t`Agendamento`, description: t`Ligar o agendamento por sala e profissional` },
      services: { label: t`Serviços`, description: t`O que o cliente marca: duração, intervalos e quem pode marcar` },
      resources: { label: t`Salas e profissionais`, description: t`Capacidade, horário semanal e membros da equipe` },
      closures: { label: t`Feriados e fechamentos`, description: t`Dias fechados e horários especiais, da organização ou de um recurso` },
      automation: { label: t`Sugestões e IA`, description: t`Horários sugeridos, o que a IA pode marcar e o que ela entende do WhatsApp` },
      provisionalTitle: t`Em preparação`,
      provisionalHint: t`Esta tela de configuração chega na próxima etapa do agendamento.`,
    },
    enable: {
      title: t`Atende com hora marcada?`,
      hint: t`Ligue o agendamento para marcar horários, ver salas e profissionais e deixar a IA ajudar.`,
      cta: t`Ativar`,
      ctaWizard: t`Configurar em 3 passos`,
      off: t`Desligar agendamento`,
      offTitle: t`Desligar agendamento?`,
      offHint: t`Os agendamentos ficam guardados, nada é apagado. A agenda volta a mostrar só compromissos e tarefas, e a IA deixa de consultar e marcar horários.`,
      offReadOnly: t`Com a conta em modo leitura, você não vai conseguir ligar de novo até renovar o plano.`,
      offConfirm: t`Desligar`,
      readOnlyWarning: t`A conta está em modo leitura: o servidor deve recusar a ativação até o plano ser renovado.`,
      needsModule: t`Ligue o agendamento para abrir «'{painel}'».`,
      on: t`Agendamento ligado`,
      onToast: t`Agendamento ligado`,
      offToast: t`Agendamento desligado`,
      failed: t`Não foi possível alterar o agendamento`,
      needsAdmin: t`Só quem administra a organização pode ligar ou desligar o agendamento.`,
      bullets: {
        slots: t`Marque horários em 3 toques, pela conversa ou pela agenda`,
        resources: t`Veja o dia por sala e por profissional, com as vagas de cada uma`,
        ai: t`A IA consulta os horários livres e reserva para você aprovar`,
      },
    },
    empty: {
      day: { title: t`Nenhum horário marcado neste dia`, hint: t`Toque em um horário livre para marcar.` },
      services: { title: t`Cadastre o primeiro serviço`, hint: t`É o que o cliente marca: sessão, consulta, corte.` },
      resources: { title: t`Cadastre a primeira sala ou profissional`, hint: t`É onde os horários acontecem: uma sala, uma cadeira, uma pessoa da equipe.` },
      pending: { title: t`Nada esperando por você`, hint: t`Horários aguardando aprovação, conflitos e atendimentos sem desfecho aparecem aqui.` },
      slots: { title: t`Nenhum horário livre neste dia`, hint: t`Escolha outro dia ou marque mesmo assim.` },
      forContact: { title: t`Nenhum horário marcado`, hint: t`Marque o primeiro horário deste contato.` },
    },
    closed: { title: t`Fechada hoje`, titleGeneric: t`Fechado hoje` },
    freeUntil: t`livre até '{hora}'`,
    capacityFull: t`'{recurso}' não tem mais vaga neste horário.`,
    ruleWarning: t`Fora do horário de '{recurso}'. Marcar mesmo assim?`,
    rules: {
      CAPACITY_EXCEEDED: t`Sem vaga neste horário`,
      DURATION_TOO_LONG: t`Duração acima do limite`,
      WRONG_ORG_OR_INACTIVE: t`Serviço ou recurso indisponível`,
      RESOURCE_CLOSED: t`Fechado neste dia`,
      OUTSIDE_HOURS: t`Fora do horário de atendimento`,
      RESOURCE_BLOCKED: t`Horário bloqueado`,
      BUFFER_OVERLAP: t`Sem o intervalo entre atendimentos`,
      INTERNAL_EVENT_OVERLAP: t`Compromisso interno no mesmo horário`,
      CLIENT_OVERLAP: t`O cliente já tem outro horário nesta hora`,
      MAX_ACTIVE_PER_CONTACT: t`O cliente já tem este serviço marcado`,
      MIN_NOTICE: t`Antecedência mínima não respeitada`,
      MAX_ADVANCE: t`Além do prazo máximo de antecedência`,
      OFF_GRID: t`Fora dos horários do serviço`,
      PAST_START: t`Horário no passado`,
      SERVICE_NOT_AI_BOOKABLE: t`Serviço que a IA não marca`,
      CLIENT_CANNOT_CANCEL: t`Este serviço não pode ser cancelado pelo cliente`,
      CLIENT_CANNOT_RESCHEDULE: t`Este serviço não pode ser remarcado pelo cliente`,
      RESCHEDULE_NOTICE: t`Antecedência mínima para remarcar não respeitada`,
      AI_DAILY_LIMIT: t`Limite diário de marcações da IA atingido`,
    } satisfies Record<RuleCode, string>,
    aiProposal: t`A IA reservou '{quando}' e aguarda você.`,
    createdFromMessage: t`Marquei '{quando}' a partir da sua mensagem.`,
    oneTapSuggestion: t`Marcar '{nome}' '{quando}'?`,
    closeImpactNone: t`Nenhum horário marcado neste dia. Pode fechar sem afetar ninguém.`,
    closeImpactDone: t`Nada é cancelado.`,
    closeAnyway: t`Fechar mesmo assim`,
    autoAck: {
      text: t`A IA vai marcar horários sem passar por você. Marcação dupla continua impossível, mas ela pode marcar algo que você não marcaria. Você pode voltar atrás quando quiser.`,
      confirm: t`Entendi, ligar`,
    },
    toast: {
      booked: t`Horário marcado`,
      rescheduled: t`Horário remarcado`,
      cancelled: t`Horário cancelado`,
      resourceClosed: t`Sala fechada`,
      resourceOpened: t`Sala aberta`,
      failed: t`Não foi possível marcar.`,
    },
    bookedBy: t`Marcado por '{quem}' às '{hora}'`,
    withCompanion: t`Vem acompanhado?`,
    // --- B2: entradas fora da página (chip e bloco); os textos da folha e do painel vivem em `lib/bookingCopy.ts`
    block: {
      title: t`Agendamentos`,
      upcoming: t`Próximos`,
      recent: t`Recentes`,
      chipNext: t`Próximo: '{quando}'`,
    },
    pendingTabs: { approval: t`Aguardando aprovação`, conflicts: t`Conflitos`, noOutcome: t`Sem desfecho`, suggestions: t`Sugestões` },
    view: { day: t`Dia`, week: t`Semana`, month: t`Mês`, list: t`Lista`, byRoom: t`Por sala`, byPerson: t`Por profissional` },
    /** B1 (configurações e assistente): textos compartilhados entre painéis, assistente e testes. Texto por TIPO para o gênero concordar (a sala, o profissional, o equipamento). */
    config: {
      capacityLabel: t`Quantas pessoas ao mesmo tempo`,
      noAccess: { title: t`Sem acesso à agenda`, hint: t`Peça a quem administra a conta a permissão para configurar a agenda.` },
      noAccessAutomation: { title: t`Sem acesso a estas configurações`, hint: t`Só quem pode gerenciar a agenda vê as regras de sugestão e da IA.` },
      emptyClosures: { title: t`Nenhum fechamento programado`, hint: t`Feriados, folgas e horários especiais aparecem aqui.` },
      kind: {
        person: {
          newTitle: t`Novo profissional`,
          created: t`Profissional criado`,
          archived: t`Profissional arquivado`,
          reactivated: t`Profissional reativado`,
          weeklyHint: t`Quando este profissional atende. Dias sem turno ficam fechados.`,
          any: t`Qualquer profissional`,
          only: t`Só profissionais que eu escolher`,
        },
        room: {
          newTitle: t`Nova sala`,
          created: t`Sala criada`,
          archived: t`Sala arquivada`,
          reactivated: t`Sala reativada`,
          weeklyHint: t`Quando esta sala está disponível. Dias sem turno ficam fechados.`,
          any: t`Qualquer sala`,
          only: t`Só salas que eu escolher`,
          exclusive: t`Ocupa a sala inteira`,
          capacityExample:
            t`Uma sala comum atende 1 pessoa por vez. Se esta comporta mais, coloque aqui: com 2, duas pessoas marcam o mesmo horário (por exemplo, um casal na sala dupla) e só então o horário fica cheio.`,
        },
        equipment: {
          newTitle: t`Novo equipamento`,
          created: t`Equipamento criado`,
          archived: t`Equipamento arquivado`,
          reactivated: t`Equipamento reativado`,
          weeklyHint: t`Quando este equipamento está disponível. Dias sem turno ficam fechados.`,
          any: t`Qualquer equipamento`,
          only: t`Só equipamentos que eu escolher`,
          exclusive: t`Ocupa o equipamento inteiro`,
          capacityExample:
            t`Um equipamento comum atende 1 pessoa por vez. Se este comporta mais, coloque aqui: com 2, duas pessoas marcam o mesmo horário e só então o horário fica cheio.`,
        },
      },
      smartModes: {
        off: { title: t`Desligada`, hint: t`Os horários livres aparecem em ordem, do mais cedo ao mais tarde.` },
        rank: {
          title: t`Destacar os melhores`,
          hint: t`Oferece primeiro os horários colados em outro atendimento, para não deixar buracos na sua agenda. Os outros continuam disponíveis.`,
        },
        restrict: {
          title: t`Oferecer só os melhores`,
          hint: t`${AI_AND_LINK_SHORT_CAP} só ${AI_AND_LINK_SHOW} os horários que fecham os buracos. Se houver poucos, completa com os melhores até o mínimo de opções.`,
        },
      },
    },
    onboarding: {
      title: t`Configurar o agendamento`,
      steps: { model: t`Como você atende?`, review: t`Revise o que preparamos`, ai: t`Como a IA participa?` },
      aiOptions: {
        off: t`Não mexe na agenda`,
        propose: t`Consulta e reserva para você aprovar`,
        auto: t`Marca sozinha`,
      },
      understandConfirmations: t`Entender as confirmações que eu mando no WhatsApp`,
    },
  },
  dashboard: { nav: t`Painel`, title: t`Painel`, empty: { title: t`Seu painel ainda está vazio`, hint: t`Quando chegarem conversas e leads, os números aparecem aqui.` } },
  tasks: { nav: t`Tarefas`, title: t`Tarefas`, empty: { title: t`Nenhuma tarefa ainda`, hint: t`Crie a primeira tarefa para organizar o trabalho da equipe.` } },
  groups: { nav: t`Grupos`, title: t`Grupos`, empty: { title: t`Nenhum grupo acompanhado`, hint: t`Escolha os grupos do WhatsApp que a equipe vai acompanhar.` } },
  forms: { nav: t`Formulários`, title: t`Formulários`, empty: { title: t`Nenhum formulário ainda`, hint: t`Crie um formulário para captar leads direto do seu site ou de um link.` } },
  campaigns: { nav: t`Campanhas`, title: t`Campanhas`, empty: { title: t`Nenhuma campanha ainda`, hint: t`Dispare mensagens para uma lista de contatos, com limites de envio e relatório por destinatário.` } },
  catalog: {
    nav: t`Produtos e serviços`,
    title: t`Produtos e serviços`,
  },
  team: { nav: t`Equipe`, title: t`Equipe`, empty: { title: t`Nenhum membro na equipe ainda`, hint: t`Convide pessoas para trabalhar com você no HNBCRM.` } },
  settings: { nav: t`Configurações`, title: t`Configurações`, empty: { title: t`Nada encontrado`, hint: t`Tente outra palavra, como “número” ou “chave”.` } },
} as const));

/** Termos que não podem aparecer em texto visível fora da allowlist. */
export const BANNED_UI_TERMS: ReadonlyArray<{ pattern: RegExp; use: string }> = [
  { pattern: /\bRepasses?\b/, use: "Requer atenção / pedido de ajuda" },
  { pattern: /\bHandoffs?\b/, use: "pedido de ajuda" },
  { pattern: /\bPipelines?\b/, use: "Funil" },
  { pattern: /\bBoards?\b/, use: "Funil" },
  { pattern: /\b[Aa]utopilot\b/, use: "Responder sozinha" },
  { pattern: /\bbridge\b/i, use: "WhatsApp por QR code" },
  { pattern: /\bgateway\b/i, use: "(omitir)" },
  { pattern: /\b[Pp]rovision/, use: "Conectar número" },
  { pattern: /\binst[âa]ncia\b/i, use: "(omitir)" },
  { pattern: /\bCaixa de Entrada\b/, use: "Conversas" },
  { pattern: /\b[Ee]st[áa]gios?\b/, use: "Etapa" },
  { pattern: /\bTags?\b/, use: "Etiqueta" },
  { pattern: /\bOpt-?outs?\b/i, use: "Descadastrados" },
  { pattern: /\bLogs? de Auditoria\b/, use: "Histórico de alterações" },
  { pattern: /\bEmail\b/, use: "E-mail" },
  { pattern: /\bVis[ãa]o (Kanban|Lista)\b/, use: "Modo quadro / Modo lista" },
  { pattern: /\bguarda-corpos?\b/i, use: "Limite de respostas seguidas" },
  { pattern: /\bc[óo]digo de pareamento\b/i, use: "código de conexão" },
  { pattern: /\bCloud API\b/, use: "WhatsApp oficial (Meta)" },
  { pattern: /\bAtendente (virtual|com IA)\b/, use: "Atendente IA" },
  { pattern: /\bPersona\b/, use: "Jeito de atender" },
  { pattern: /\bSetor(es)?\b/, use: "Ramo de atividade (ramo do negócio) / Departamento" },
];

/** Todos os rótulos de `VOCAB` (strings folha), para testes. */
export function vocabLabels(node: unknown = VOCAB): string[] {
  if (typeof node === "string") return [node];
  if (node && typeof node === "object") return Object.values(node).flatMap((v) => vocabLabels(v));
  return [];
}

/** Primeiro termo banido encontrado em `text`, ou `null`. */
export function findBannedTerm(text: string): { match: string; use: string } | null {
  for (const { pattern, use } of BANNED_UI_TERMS) {
    const m = pattern.exec(text);
    if (m) return { match: m[0], use };
  }
  return null;
}
