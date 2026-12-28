import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { capitalizeLabel, phraseByGender, resolveLabels, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import type { CardGroup, WidgetId } from "../../../convex/lib/widgetCatalog";

/**
 * Textos dos cartões (título, a pergunta da galeria e o "i"), com as palavras da conta
 * (`orgLabels`). O catálogo em `convex/` não tem texto. Cada frase vem inteira: a concordância é
 * escolhida com `phraseByGender`, nunca colada. Conta sem rótulo próprio e sem ramo lê "lead",
 * "venda" e "pessoa". Chamar dentro de componentes, nunca no nível do módulo.
 */

export interface CardCopy {
  title: string;
  question: string;
  definition: string;
}

interface Words {
  l: ResolvedLabels;
  deal: string;
  deals: string;
  contact: string;
  contacts: string;
  member: string;
  /** A conta usa a palavra geral ("responsável"): os títulos falam em "pessoa". */
  genericMember: boolean;
}

function words(l: ResolvedLabels): Words {
  const general = resolveLabels({ locale: i18n.locale });
  return {
    l,
    deal: l.deal.one,
    deals: l.deal.many,
    contact: l.contact.one,
    contacts: l.contact.many,
    member: l.member.one,
    genericMember: l.member.one === general.member.one,
  };
}

const COPY: Record<WidgetId, (w: Words) => CardCopy> = {
  day_summary: () => ({
    title: t`Resumo do dia`,
    question: t`Como está o dia?`,
    definition: t`Quantos clientes esperam resposta, há quanto tempo e com quem, e o que ainda está sem responsável.`,
  }),
  needs_you: ({ l, contacts }) => ({
    title: t`Precisa de você`,
    question: t`O que depende de uma ação agora?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Filas em aberto da equipe: ${contacts} sem responsável, esperas longas, pedidos da IA, ${contacts} parados e tarefas atrasadas.`, f: t`Filas em aberto da equipe: ${contacts} sem responsável, esperas longas, pedidos da IA, ${contacts} paradas e tarefas atrasadas.` })),
  }),
  today_so_far: ({ l, deals, contacts }) => ({
    title: t`Hoje até agora`,
    question: t`Como está o movimento de hoje?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Conversas, ${contacts} novos, respostas da IA e ${deals} de hoje, comparados com um dia normal.`, f: t`Conversas, ${contacts} novas, respostas da IA e ${deals} de hoje, comparados com um dia normal.` })),
  }),
  agenda_today: () => ({
    title: t`Agenda de hoje`,
    question: t`Quem vem hoje?`,
    definition: t`Os próximos horários de hoje na Agenda e o que ainda depende de alguém: para aprovar, sem lugar ou sem desfecho.`,
  }),
  agenda_upcoming: () => ({
    title: t`Próximos compromissos`,
    question: t`O que vem nos próximos dias?`,
    definition: t`Reuniões, ligações e outros compromissos do calendário, de hoje aos próximos 6 dias. Cancelados e já encerrados não entram.`,
  }),
  catalog_sales: ({ deals }) => ({
    title: capitalizeLabel(t`${deals} pelo catálogo`),
    question: t`Quanto o catálogo rendeu este mês?`,
    definition: t`Pedidos do catálogo fechados neste mês e o valor deles. Não muda com o período.`,
  }),
  recent_activity: () => ({
    title: t`Atividade recente`,
    question: t`O que mudou na conta?`,
    definition: t`As últimas mudanças registradas na auditoria: quem fez, o quê e quando.`,
  }),
  team_now: () => ({
    title: t`Equipe agora`,
    question: t`Quem está com cliente esperando?`,
    definition: t`Foto de agora de cada pessoa. Quem tem cliente esperando há mais tempo aparece primeiro.`,
  }),
  team_response_time: () => ({
    title: t`Quanto tempo a equipe leva`,
    question: t`Quanto cada pessoa demora para responder?`,
    definition: t`Mediana por pessoa: metade levou menos que isso, metade levou mais. O tempo é corrido, inclui noite e fim de semana.`,
  }),
  team_received_closed: ({ l, contact, contacts, member, genericMember }) => ({
    title: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} recebidos e quantos fecharam`, f: t`${contacts} recebidas e quantas fecharam` })),
    question: capitalizeLabel(genericMember ? t`O que cada pessoa fez com o que recebeu?` : t`O que cada ${member} fez com o que recebeu?`),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`De cada ${contact} recebido no período, quantos fecharam até agora. ${contacts} recentes ainda podem fechar.`, f: t`De cada ${contact} recebida no período, quantas fecharam até agora. ${contacts} recentes ainda podem fechar.` })),
  }),
  my_day_summary: () => ({
    title: t`Meu dia`,
    question: t`Como está o meu dia?`,
    definition: t`Quantos dos seus clientes esperam resposta, há quanto tempo e por quem começar.`,
  }),
  my_waiting: () => ({
    title: t`Esperando sua resposta`,
    question: t`Quem está esperando por mim?`,
    definition: t`Seus clientes que escreveram por último e ainda não tiveram resposta.`,
  }),
  my_also_pending: ({ l, contacts }) => ({
    title: t`Também com você`,
    question: t`O que mais está comigo?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Seus pedidos da IA, tarefas, ${contacts} parados e ${contacts} sem contato.`, f: t`Seus pedidos da IA, tarefas, ${contacts} paradas e ${contacts} sem contato.` })),
  }),
  my_leads_by_stage: ({ l, contacts }) => ({
    title: capitalizeLabel(phraseByGender(l.contact, { m: t`Meus ${contacts}, por etapa`, f: t`Minhas ${contacts}, por etapa` })),
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`Onde estão os meus ${contacts}?`, f: t`Onde estão as minhas ${contacts}?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Seus ${contacts} em atendimento, contados pela etapa em que estão agora.`, f: t`Suas ${contacts} em atendimento, contadas pela etapa em que estão agora.` })),
  }),
  my_month: () => ({
    title: t`Meu mês`,
    question: t`Como estou neste mês?`,
    definition: t`Seus números dos últimos dias, comparados com os seus do período anterior. Com gente suficiente, aparece também a mediana da equipe, sem nomes.`,
  }),
  member_in_service: ({ l, deal, contacts }) => ({
    title: t`Em atendimento agora`,
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`Quantos ${contacts} estão com esta pessoa?`, f: t`Quantas ${contacts} estão com esta pessoa?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} abertos, sem ${deal} nem perda e não arquivados, em que a pessoa é responsável.`, f: t`${contacts} abertas, sem ${deal} nem perda e não arquivadas, em que a pessoa é responsável.` })),
  }),
  member_pending: ({ l, contacts }) => ({
    title: t`O que está pendente`,
    question: t`O que falta fazer?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Clientes esperando resposta, ${contacts} recebidos sem primeira mensagem, parados, sem contato e tarefas atrasadas.`, f: t`Clientes esperando resposta, ${contacts} recebidas sem primeira mensagem, paradas, sem contato e tarefas atrasadas.` })),
  }),
  member_response_time: ({ l, contact }) => ({
    title: t`Quanto tempo leva`,
    question: t`Quanto demora para atender?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Dois tempos: de receber o ${contact} até a primeira mensagem, e da mensagem do cliente até a resposta.`, f: t`Dois tempos: de receber a ${contact} até a primeira mensagem, e da mensagem do cliente até a resposta.` })),
  }),
  member_received: ({ l, contact, contacts }) => ({
    title: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} recebidos`, f: t`${contacts} recebidas` })),
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`O que aconteceu com os ${contacts} recebidos?`, f: t`O que aconteceu com as ${contacts} recebidas?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`De cada ${contact} recebido no período, o que aconteceu até agora.`, f: t`De cada ${contact} recebida no período, o que aconteceu até agora.` })),
  }),
  member_results: ({ l, deals, contacts }) => ({
    title: t`Resultado do período`,
    question: t`O que esta pessoa fechou?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${deals}, valor, perdas e motivos das datas escolhidas, inclusive de ${contacts} recebidos antes.`, f: t`${deals}, valor, perdas e motivos das datas escolhidas, inclusive de ${contacts} recebidas antes.` })),
  }),
  member_custom_fields: ({ l, contacts }) => ({
    title: t`Pelos seus campos`,
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`Quem são os ${contacts} desta pessoa?`, f: t`Quem são as ${contacts} desta pessoa?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} em atendimento agora, contados pelas opções dos campos da sua conta.`, f: t`${contacts} em atendimento agora, contadas pelas opções dos campos da sua conta.` })),
  }),
  what_changed: () => ({
    title: t`O que mudou`,
    question: t`O que mudou desde o período anterior?`,
    definition: t`Até três frases com os números do período: quem entrou, o que fechou e quantas respostas passaram de 1 hora.`,
  }),
  lead_outcome: ({ contact }) => ({
    title: capitalizeLabel(t`De cada ${contact} que entrou, o que aconteceu`),
    question: t`De quem entrou, quantos já compraram?`,
    definition: t`Olha só para quem entrou no período e vê onde cada um está hoje. Por isso nunca passa de 100%.`,
  }),
  new_leads: ({ l, contacts }) => ({
    title: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} novos`, f: t`${contacts} novas` })),
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`Quantos ${contacts} chegaram?`, f: t`Quantas ${contacts} chegaram?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} criados no período. Importação de planilha não entra.`, f: t`${contacts} criadas no período. Importação de planilha não entra.` })),
  }),
  sales: ({ l, deals }) => ({
    title: capitalizeLabel(t`${deals} no período`),
    question: capitalizeLabel(phraseByGender(l.deal, { m: t`Quantos ${deals} fechamos?`, f: t`Quantas ${deals} fechamos?` })),
    definition: capitalizeLabel(t`${deals} que fecharam nestas datas, mesmo que o contato seja mais antigo.`),
  }),
  sales_value: ({ l, deals }) => ({
    title: capitalizeLabel(t`Valor em ${deals}`),
    question: t`Quanto vendemos?`,
    definition: capitalizeLabel(phraseByGender(l.deal, { m: t`Soma do valor dos ${deals} que fecharam no período. Moedas diferentes não são somadas.`, f: t`Soma do valor das ${deals} que fecharam no período. Moedas diferentes não são somadas.` })),
  }),
  avg_sale_value: ({ l, deal, deals }) => ({
    title: capitalizeLabel(t`Valor médio por ${deal}`),
    question: capitalizeLabel(t`Quanto vale cada ${deal}?`),
    definition: capitalizeLabel(phraseByGender(l.deal, { m: t`Valor em ${deals} dividido por todos os ${deals} do período, inclusive os sem valor anotado.`, f: t`Valor em ${deals} dividido por todas as ${deals} do período, inclusive as sem valor anotado.` })),
  }),
  daily_movement: ({ l, deals, contacts }) => ({
    title: t`Movimento por dia`,
    question: t`Em que dias o movimento sobe?`,
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} novos e ${deals} de cada dia, cada um na própria escala.`, f: t`${contacts} novas e ${deals} de cada dia, cada um na própria escala.` })),
  }),
  daily_sales_value: ({ l, deals }) => ({
    title: t`Valor vendido por dia`,
    question: t`Quanto vendemos em cada dia?`,
    definition: capitalizeLabel(phraseByGender(l.deal, { m: t`Valor dos ${deals} que fecharam em cada dia.`, f: t`Valor das ${deals} que fecharam em cada dia.` })),
  }),
  loss_reasons: ({ l, deals, contact }) => ({
    title: t`Por que não fechou`,
    question: capitalizeLabel(t`Por que perdemos ${deals}?`),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Motivo escolhido ao marcar o ${contact} como perdido.`, f: t`Motivo escolhido ao marcar a ${contact} como perdida.` })),
  }),
  funnel_now: ({ l, contacts }) => ({
    title: t`Funil agora`,
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`Onde estão os ${contacts} em aberto?`, f: t`Onde estão as ${contacts} em aberto?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`Foto de agora dos ${contacts} em aberto, por etapa, com o valor anotado neles. Quem não vê a equipe vê só os seus. Não muda com o período.`, f: t`Foto de agora das ${contacts} em aberto, por etapa, com o valor anotado nelas. Quem não vê a equipe vê só as suas. Não muda com o período.` })),
  }),
  monthly_goal: () => ({
    title: t`Meta do mês`,
    question: t`Vamos bater a meta?`,
    definition: t`O que já foi feito no mês em relação à meta cadastrada.`,
  }),
  conversations: () => ({
    title: t`Conversas`,
    question: t`Quantas conversas começaram?`,
    definition: t`Conversas iniciadas no período.`,
  }),
  open_conversations: () => ({
    title: t`Abertas agora`,
    question: t`Quantas conversas estão em andamento?`,
    definition: t`Conversas em andamento agora. Não muda com o período.`,
  }),
  contact_kinds: () => ({
    title: t`Tipo de contato`,
    question: t`Quem está chamando?`,
    definition: t`Conversas do período por tipo de contato.`,
  }),
  response_time: () => ({
    title: t`Tempo de resposta`,
    question: t`Quanto demoramos para responder?`,
    definition: t`A resposta do meio caiu nesta faixa: metade saiu mais rápido, metade mais devagar. O tempo é corrido, inclui noite e fim de semana. Dias anteriores ao início da medição não entram.`,
  }),
  waiting_time: () => ({
    title: t`Quanto tempo a pessoa espera`,
    question: t`Quantos ficam esperando demais?`,
    definition: t`Respostas dadas no período, por quanto tempo o cliente esperou. Quem ainda está esperando não entra, nem dias anteriores ao início da medição.`,
  }),
  ai_only: () => ({
    title: t`Só a IA respondeu`,
    question: t`Quanto a IA segura sozinha?`,
    definition: t`Conversas em que nenhuma pessoa da equipe escreveu, contadas por dia. Não quer dizer que o assunto foi resolvido. Dias anteriores ao início da medição não entram.`,
  }),
  ai_team_split: () => ({
    title: t`IA e equipe`,
    question: t`Quem respondeu as conversas?`,
    definition: t`Conversas contadas por dia e divididas em só a IA, IA e equipe, e só a equipe. Dias anteriores ao início da medição não entram.`,
  }),
  ai_help_requests: () => ({
    title: t`Pedidos de ajuda da IA`,
    question: t`Quando a IA chama alguém?`,
    definition: t`Pedidos de ajuda criados no período. Dias anteriores ao início da medição não entram.`,
  }),
  peak_hours: () => ({
    title: t`Horário de pico`,
    question: t`A que horas mais escrevem?`,
    definition: t`Mensagens recebidas por dia da semana e hora, no fuso da conta. Dias anteriores ao início da medição não entram.`,
  }),
  off_hours: () => ({
    title: t`Fora do horário`,
    question: t`Quem responde à noite?`,
    definition: t`Mensagens recebidas fora de segunda a sexta, das 8h às 18h, no fuso da conta. Dias anteriores ao início da medição não entram.`,
  }),
  by_number: () => ({
    title: t`Por número`,
    question: t`Qual número recebe mais?`,
    definition: t`Mensagens recebidas em cada número conectado.`,
  }),
  by_department: () => ({
    title: t`Por departamento`,
    question: t`Como está cada departamento?`,
    definition: t`Volume, fila atual e velocidade de cada departamento.`,
  }),
  attendance: () => ({
    title: t`Comparecimento`,
    question: t`Quem marcou, veio?`,
    definition: t`Horários da agenda no período, por comparecimento e falta.`,
  }),
  sales_by_member: ({ l, deal, deals, member, genericMember }) => ({
    title: capitalizeLabel(genericMember ? t`${deals} por pessoa` : t`${deals} por ${member}`),
    question: capitalizeLabel(genericMember ? phraseByGender(l.deal, { m: t`Quantos ${deals} cada pessoa fechou?`, f: t`Quantas ${deals} cada pessoa fechou?` }) : phraseByGender(l.deal, { m: t`Quantos ${deals} cada ${member} fechou?`, f: t`Quantas ${deals} cada ${member} fechou?` })),
    definition: capitalizeLabel(phraseByGender(l.deal, { m: t`O ${deal} conta para quem era responsável quando fechou.`, f: t`A ${deal} conta para quem era responsável quando fechou.` })),
  }),
  lost_by_member: ({ l, contacts, member, genericMember }) => ({
    title: capitalizeLabel(genericMember ? t`Perdidos por pessoa` : t`Perdidos por ${member}`),
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`Com quem estavam os ${contacts} perdidos?`, f: t`Com quem estavam as ${contacts} perdidas?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} perdidos no período, por quem era responsável quando a perda foi marcada.`, f: t`${contacts} perdidas no período, por quem era responsável quando a perda foi marcada.` })),
  }),
  service_by_member: ({ deals, member, genericMember }) => ({
    title: capitalizeLabel(genericMember ? t`Atendimento por pessoa` : t`Atendimento por ${member}`),
    question: t`Com quem ficaram as conversas?`,
    definition: capitalizeLabel(genericMember ? t`Conversas e ${deals} de cada pessoa ou agente de IA, em ordem de nome.` : t`Conversas e ${deals} de cada ${member} ou agente de IA, em ordem de nome.`),
  }),
  waiting_by_member: ({ member, genericMember }) => ({
    title: capitalizeLabel(genericMember ? t`Esperando resposta, por pessoa` : t`Esperando resposta, por ${member}`),
    question: t`Quem está com conversa parada agora?`,
    definition: t`Conversas sem resposta agora, por responsável.`,
  }),
  leads_by_source: ({ l, contacts }) => ({
    title: capitalizeLabel(t`${contacts} por origem`),
    question: capitalizeLabel(phraseByGender(l.contact, { m: t`De onde vêm os ${contacts}?`, f: t`De onde vêm as ${contacts}?` })),
    definition: capitalizeLabel(phraseByGender(l.contact, { m: t`${contacts} criados no período, pela origem anotada.`, f: t`${contacts} criadas no período, pela origem anotada.` })),
  }),
  source_performance: ({ deals, contacts }) => ({
    title: t`O que cada origem trouxe`,
    question: t`Qual origem vale a pena?`,
    definition: capitalizeLabel(t`${contacts}, ${deals}, valor e gasto de cada origem.`),
  }),
  ad_spend: () => ({
    title: t`Gasto em anúncios`,
    question: t`Quanto foi gasto em anúncios?`,
    definition: t`Valor registrado por você em origem e investimento.`,
  }),
  cost_per_sale: ({ l, deal, deals }) => ({
    title: capitalizeLabel(t`Custo por ${deal}`),
    question: capitalizeLabel(t`Quanto custa cada ${deal}?`),
    definition: capitalizeLabel(phraseByGender(l.deal, { m: t`Gasto em anúncios dividido pelos ${deals} vindos de campanhas pagas. Também chamado de CAC.`, f: t`Gasto em anúncios dividido pelas ${deals} vindas de campanhas pagas. Também chamado de CAC.` })),
  }),
  ad_return: ({ l, deals }) => ({
    title: t`Retorno por real gasto`,
    question: t`Quanto volta de cada real?`,
    definition: capitalizeLabel(phraseByGender(l.deal, { m: t`Valor dos ${deals} de campanhas pagas dividido pelo gasto nelas. Também chamado de ROAS.`, f: t`Valor das ${deals} de campanhas pagas dividido pelo gasto nelas. Também chamado de ROAS.` })),
  }),
  by_custom_field: ({ contact, contacts }) => ({
    title: capitalizeLabel(t`${contacts} por campo da conta`),
    question: capitalizeLabel(t`Que tipo de ${contact} procura a sua empresa?`),
    definition: capitalizeLabel(t`${contacts} do período pelas opções de um campo da conta. O que não foi preenchido aparece à parte.`),
  }),
  unit_sales: ({ deals }) => ({
    title: capitalizeLabel(t`${deals} por unidade`),
    question: t`Qual unidade vende mais?`,
    definition: capitalizeLabel(t`${deals} que fecharam no período em cada unidade.`),
  }),
  unit_performance: ({ deals, contacts }) => ({
    title: t`Desempenho por unidade`,
    question: t`Como cada unidade se saiu?`,
    definition: capitalizeLabel(t`${contacts}, ${deals}, valor e retorno de cada unidade.`),
  }),
  tasks_mine: () => ({
    title: t`Minhas tarefas`,
    question: t`O que eu tenho para fazer?`,
    definition: t`Tarefas abertas em que você é responsável: as atrasadas, as de hoje e as próximas. "Para hoje" conta as que têm prazo hoje, mesmo que a hora já tenha passado.`,
  }),
  tasks_team: () => ({
    title: t`Tarefas da equipe`,
    question: t`Como está a carga de tarefas de cada um?`,
    definition: t`Tarefas abertas de cada pessoa e de cada agente de IA, e as que estão sem responsável. A tarefa com dois responsáveis conta para os dois e uma vez no total. "Hoje" conta as que têm prazo hoje, mesmo que a hora já tenha passado. A ordem é alfabética.`,
  }),
  tasks_period: () => ({
    title: t`Tarefas no período`,
    question: t`A equipe está dando conta das tarefas?`,
    definition: t`Tarefas criadas e concluídas em cada dia, quantas foram concluídas até o prazo e quanto tempo costumam levar da criação à conclusão. O prazo é o que a tarefa tem hoje. Tarefa excluída não entra na conta.`,
  }),
  custom_card: () => ({
    title: t`Cartão criado por você`,
    question: t`O que você quer medir?`,
    definition: t`Cartão montado com o que medir, como dividir e como mostrar.`,
  }),
};

export function cardCopy(widgetId: WidgetId, labels: ResolvedLabels): CardCopy {
  return COPY[widgetId](words(labels));
}

const GROUPS: Record<CardGroup, (w: Words) => string> = {
  today: () => t`O que precisa de atenção agora?`,
  summary: () => t`O que mudou?`,
  result: () => t`Quanto estamos vendendo?`,
  service: () => t`Como está o atendimento?`,
  team: () => t`Como está a equipe?`,
  source: ({ l, contacts }) => capitalizeLabel(phraseByGender(l.contact, { m: t`De onde vêm os ${contacts}?`, f: t`De onde vêm as ${contacts}?` })),
  custom: () => t`O que os seus campos mostram?`,
  units: () => t`Como está cada unidade?`,
  person: () => t`Como está esta pessoa?`,
  tasks: () => t`Como andam as tarefas?`,
};

/** Pergunta de cada categoria da galeria. */
export function cardGroupCopy(group: CardGroup, labels: ResolvedLabels): string {
  return GROUPS[group](words(labels));
}
