import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { CardGroup, WidgetId } from "../../../convex/lib/widgetCatalog";

/** Textos dos cartões (título, a pergunta da galeria e o "i"). O catálogo em `convex/` não tem texto. */

export interface CardCopy {
  title: string;
  question: string;
  definition: string;
}

export const CARD_COPY: Record<WidgetId, CardCopy> = defineCopy(() => ({
  day_summary: {
    title: t`Resumo do dia`,
    question: t`Como está o dia?`,
    definition: t`Quantos clientes esperam resposta, há quanto tempo e com quem, e o que ainda está sem responsável.`,
  },
  needs_you: {
    title: t`Precisa de você`,
    question: t`O que depende de uma ação agora?`,
    definition: t`Filas em aberto da equipe: leads sem responsável, esperas longas, pedidos da IA, leads parados e tarefas atrasadas.`,
  },
  today_so_far: {
    title: t`Hoje até agora`,
    question: t`Como está o movimento de hoje?`,
    definition: t`Conversas, leads novos, respostas da IA e vendas de hoje, comparados com um dia normal.`,
  },
  team_now: {
    title: t`Equipe agora`,
    question: t`Quem está com cliente esperando?`,
    definition: t`Foto de agora de cada pessoa. Quem tem cliente esperando há mais tempo aparece primeiro.`,
  },
  team_response_time: {
    title: t`Quanto tempo a equipe leva`,
    question: t`Quanto cada pessoa demora para responder?`,
    definition: t`Mediana por pessoa: metade levou menos que isso, metade levou mais. O tempo é corrido, inclui noite e fim de semana.`,
  },
  team_received_closed: {
    title: t`Leads recebidos e quantos fecharam`,
    question: t`O que cada pessoa fez com o que recebeu?`,
    definition: t`De cada lead recebido no período, quantos fecharam até agora. Leads recentes ainda podem fechar.`,
  },
  my_waiting: {
    title: t`Esperando sua resposta`,
    question: t`Quem está esperando por mim?`,
    definition: t`Seus clientes que escreveram por último e ainda não tiveram resposta.`,
  },
  my_also_pending: {
    title: t`Também com você`,
    question: t`O que mais está comigo?`,
    definition: t`Seus pedidos da IA, tarefas, leads parados e leads sem contato.`,
  },
  my_leads_by_stage: {
    title: t`Meus leads, por etapa`,
    question: t`Onde estão os meus leads?`,
    definition: t`Seus leads em atendimento, contados pela etapa em que estão agora.`,
  },
  my_month: {
    title: t`Meu mês`,
    question: t`Como estou neste mês?`,
    definition: t`Seus números do mês, comparados com os seus do mês anterior.`,
  },
  member_in_service: {
    title: t`Em atendimento agora`,
    question: t`Quantos leads estão com esta pessoa?`,
    definition: t`Leads abertos, sem venda nem perda e não arquivados, em que a pessoa é responsável.`,
  },
  member_pending: {
    title: t`O que está pendente`,
    question: t`O que falta fazer?`,
    definition: t`Clientes esperando resposta, leads recebidos sem primeira mensagem, parados, sem contato e tarefas atrasadas.`,
  },
  member_response_time: {
    title: t`Quanto tempo leva`,
    question: t`Quanto demora para atender?`,
    definition: t`Dois tempos: de receber o lead até a primeira mensagem, e da mensagem do cliente até a resposta.`,
  },
  member_received: {
    title: t`Leads recebidos`,
    question: t`O que aconteceu com os leads recebidos?`,
    definition: t`De cada lead recebido no período, o que aconteceu até agora.`,
  },
  member_results: {
    title: t`Resultado do período`,
    question: t`O que esta pessoa fechou?`,
    definition: t`Vendas, valor, perdas e motivos das datas escolhidas, inclusive de leads recebidos antes.`,
  },
  member_custom_fields: {
    title: t`Pelos seus campos`,
    question: t`Quem são os leads desta pessoa?`,
    definition: t`Leads em atendimento agora, contados pelas opções dos campos da sua conta.`,
  },
  what_changed: {
    title: t`O que mudou`,
    question: t`O que mudou desde o período anterior?`,
    definition: t`Até três frases sobre volume, resultado e o que pede ação, montadas pelos números do período.`,
  },
  lead_outcome: {
    title: t`De cada lead que entrou, o que aconteceu`,
    question: t`De quem entrou, quantos já compraram?`,
    definition: t`Olha só para quem entrou no período e vê onde cada um está hoje. Por isso nunca passa de 100%.`,
  },
  new_leads: {
    title: t`Leads novos`,
    question: t`Quantos leads chegaram?`,
    definition: t`Leads criados no período. Importação de planilha não entra.`,
  },
  sales: {
    title: t`Vendas no período`,
    question: t`Quantas vendas fechamos?`,
    definition: t`Vendas que fecharam nestas datas, mesmo que o contato seja mais antigo.`,
  },
  sales_value: {
    title: t`Valor em vendas`,
    question: t`Quanto vendemos?`,
    definition: t`Soma do valor das vendas que fecharam no período. Moedas diferentes não são somadas.`,
  },
  avg_sale_value: {
    title: t`Valor médio por venda`,
    question: t`Quanto vale cada venda?`,
    definition: t`Valor em vendas dividido pelo número de vendas com valor.`,
  },
  daily_movement: {
    title: t`Movimento por dia`,
    question: t`Em que dias o movimento sobe?`,
    definition: t`Leads novos e vendas de cada dia, cada um na própria escala.`,
  },
  daily_sales_value: {
    title: t`Valor vendido por dia`,
    question: t`Quanto vendemos em cada dia?`,
    definition: t`Valor das vendas que fecharam em cada dia.`,
  },
  loss_reasons: {
    title: t`Por que não fechou`,
    question: t`Por que perdemos vendas?`,
    definition: t`Motivo escolhido ao marcar o lead como perdido.`,
  },
  funnel_now: {
    title: t`Funil agora`,
    question: t`Onde estão os leads em aberto?`,
    definition: t`Foto de agora dos leads em aberto, por etapa. Não muda com o período.`,
  },
  monthly_goal: {
    title: t`Meta do mês`,
    question: t`Vamos bater a meta?`,
    definition: t`O que já foi feito no mês em relação à meta cadastrada.`,
  },
  conversations: {
    title: t`Conversas`,
    question: t`Quantas conversas começaram?`,
    definition: t`Conversas iniciadas no período.`,
  },
  open_conversations: {
    title: t`Abertas agora`,
    question: t`Quantas conversas estão em andamento?`,
    definition: t`Conversas em andamento agora. Não muda com o período.`,
  },
  contact_kinds: {
    title: t`Tipo de contato`,
    question: t`Quem está chamando?`,
    definition: t`Conversas do período por tipo de contato.`,
  },
  response_time: {
    title: t`Tempo de resposta`,
    question: t`Quanto demoramos para responder?`,
    definition: t`A resposta do meio caiu nesta faixa: metade saiu mais rápido, metade mais devagar. O tempo é corrido, inclui noite e fim de semana.`,
  },
  waiting_time: {
    title: t`Quanto tempo a pessoa espera`,
    question: t`Quantos ficam esperando demais?`,
    definition: t`Conversas que pediram resposta, por tempo de espera.`,
  },
  ai_only: {
    title: t`Só a IA respondeu`,
    question: t`Quanto a IA segura sozinha?`,
    definition: t`Conversas do dia em que nenhuma pessoa da equipe escreveu. Não quer dizer que o assunto foi resolvido.`,
  },
  ai_team_split: {
    title: t`IA e equipe`,
    question: t`Quem respondeu as conversas?`,
    definition: t`Conversas do dia divididas em só a IA, IA e equipe, e só a equipe.`,
  },
  ai_help_requests: {
    title: t`Pedidos de ajuda da IA`,
    question: t`Quando a IA chama alguém?`,
    definition: t`Pedidos de ajuda criados no período.`,
  },
  peak_hours: {
    title: t`Horário de pico`,
    question: t`A que horas mais escrevem?`,
    definition: t`Mensagens recebidas por dia da semana e hora, no fuso da conta.`,
  },
  off_hours: {
    title: t`Fora do horário`,
    question: t`Quem responde à noite?`,
    definition: t`Mensagens recebidas fora de segunda a sexta, das 8h às 18h, no fuso da conta.`,
  },
  by_number: {
    title: t`Por número`,
    question: t`Qual número recebe mais?`,
    definition: t`Mensagens recebidas em cada número conectado.`,
  },
  by_department: {
    title: t`Por departamento`,
    question: t`Como está cada departamento?`,
    definition: t`Volume, fila atual e velocidade de cada departamento.`,
  },
  attendance: {
    title: t`Comparecimento`,
    question: t`Quem marcou, veio?`,
    definition: t`Horários da agenda no período, por comparecimento e falta.`,
  },
  sales_by_member: {
    title: t`Vendas por pessoa`,
    question: t`Quantas vendas cada pessoa fechou?`,
    definition: t`A venda conta para quem era responsável quando fechou.`,
  },
  lost_by_member: {
    title: t`Perdidos por pessoa`,
    question: t`Quem perdeu o quê, e por quê?`,
    definition: t`Leads perdidos no período por responsável e motivo.`,
  },
  service_by_member: {
    title: t`Atendimento por pessoa`,
    question: t`Com quem ficaram as conversas?`,
    definition: t`Conversas e vendas de cada pessoa ou agente de IA, em ordem de nome.`,
  },
  waiting_by_member: {
    title: t`Esperando resposta, por pessoa`,
    question: t`Quem está com conversa parada agora?`,
    definition: t`Conversas sem resposta agora, por responsável.`,
  },
  leads_by_source: {
    title: t`Leads por origem`,
    question: t`De onde vêm os leads?`,
    definition: t`Leads criados no período, pela origem anotada.`,
  },
  source_performance: {
    title: t`O que cada origem trouxe`,
    question: t`Qual origem vale a pena?`,
    definition: t`Leads, vendas, valor e gasto de cada origem.`,
  },
  ad_spend: {
    title: t`Gasto em anúncios`,
    question: t`Quanto foi gasto em anúncios?`,
    definition: t`Valor registrado por você em origem e investimento.`,
  },
  cost_per_sale: {
    title: t`Custo por venda`,
    question: t`Quanto custa cada venda?`,
    definition: t`Gasto em anúncios dividido pelas vendas vindas de campanhas pagas. Também chamado de CAC.`,
  },
  ad_return: {
    title: t`Retorno por real gasto`,
    question: t`Quanto volta de cada real?`,
    definition: t`Valor das vendas de campanhas pagas dividido pelo gasto nelas. Também chamado de ROAS.`,
  },
  by_custom_field: {
    title: t`Leads por campo da conta`,
    question: t`Que tipo de lead procura a sua empresa?`,
    definition: t`Leads do período pelas opções de um campo da conta. O que não foi preenchido aparece à parte.`,
  },
  unit_sales: {
    title: t`Vendas por unidade`,
    question: t`Qual unidade vende mais?`,
    definition: t`Vendas que fecharam no período em cada unidade.`,
  },
  unit_performance: {
    title: t`Desempenho por unidade`,
    question: t`Como cada unidade se saiu?`,
    definition: t`Leads, vendas, valor e retorno de cada unidade.`,
  },
  custom_card: {
    title: t`Cartão criado por você`,
    question: t`O que você quer medir?`,
    definition: t`Cartão montado com o que medir, como dividir e como mostrar.`,
  },
}));

/** Pergunta de cada categoria da galeria. */
export const CARD_GROUP_COPY: Record<CardGroup, string> = defineCopy(() => ({
  today: t`O que precisa de atenção agora?`,
  summary: t`O que mudou?`,
  result: t`Quanto estamos vendendo?`,
  service: t`Como está o atendimento?`,
  team: t`Como está a equipe?`,
  source: t`De onde vêm os leads?`,
  custom: t`O que os seus campos mostram?`,
  units: t`Como está cada unidade?`,
  person: t`Como está esta pessoa?`,
}));
