import { describe, expect, test } from "vitest";
import {
  BODY_MAX,
  COPY_TYPES,
  CONTACT_MAX,
  messagePreview,
  notificationCopy,
  safeName,
  scrubPii,
  splitGraphemes,
  truncateGraphemes,
  hasIntlSegmenter,
  type CopyInput,
} from "./notificationCopy";

// 07/11/2026 15:00 UTC = 12:00 em São Paulo.
const NOW = Date.UTC(2026, 10, 7, 15, 0);
const SP = { timeZone: "America/Sao_Paulo", now: NOW };

const golden: Array<[CopyInput, { title: string; body?: string }]> = [
  [
    { type: "task_assigned", taskTitle: "Ligar para a Ana", actorName: "Bruno", dueAt: Date.UTC(2026, 10, 7, 17, 30) },
    { title: "Bruno atribuiu uma tarefa a você", body: "Ligar para a Ana · vence às 14:30" },
  ],
  [
    { type: "task_comment_mention", taskTitle: "Proposta", actorName: "Bruno", excerpt: "@Ana pode revisar?" },
    { title: "Bruno mencionou você em Proposta", body: "@Ana pode revisar?" },
  ],
  [
    { type: "task_due_soon", taskTitle: "Ligar para a Ana", dueAt: Date.UTC(2026, 10, 7, 17, 30) },
    { title: "Ligar para a Ana vence às 14:30", body: "Lembrete da tarefa" },
  ],
  [
    { type: "task_overdue", taskTitle: "Enviar contrato", dueAt: Date.UTC(2026, 10, 6, 13, 0) },
    { title: "Tarefa atrasada: Enviar contrato", body: "Venceu ontem às 10:00" },
  ],
  [
    { type: "handoff_requested", contactName: "Ana Souza", reason: "Cliente quer desconto" },
    { title: "A IA pediu ajuda: Ana Souza", body: "Cliente quer desconto" },
  ],
  [
    { type: "handoff_requested", contactName: "Ana Souza", reason: "Assume?", fromHumanName: "Bruno" },
    { title: "Bruno pediu ajuda: Ana Souza", body: "Assume?" },
  ],
  [
    { type: "handoff_resolved", contactName: "Ana Souza", actorName: "Bruno", outcome: "accepted" },
    { title: "Bruno assumiu a conversa com Ana Souza" },
  ],
  [
    { type: "handoff_resolved", contactName: "Ana Souza", actorName: "Bruno", outcome: "rejected" },
    { title: "Bruno devolveu à IA a conversa com Ana Souza" },
  ],
  [
    { type: "ai_draft_pending", contactName: "Ana Souza" },
    { title: "A IA sugeriu uma resposta para Ana Souza", body: "Resposta sugerida aguardando sua revisão" },
  ],
  [
    { type: "ai_draft_pending", groupName: "Sementes", count: 2 },
    { title: "A IA sugeriu 2 respostas para o grupo Sementes", body: "Resposta sugerida aguardando sua revisão" },
  ],
  [
    { type: "campaign_completed", campaignName: "Black Friday", sent: 10, failed: 1, replied: 3 },
    { title: "Campanha Black Friday concluída", body: "10 enviadas · 1 falha · 3 respostas" },
  ],
  [
    { type: "campaign_paused", campaignName: "Black Friday", reason: "Muitas falhas seguidas" },
    { title: "Campanha Black Friday pausada por segurança", body: "Muitas falhas seguidas" },
  ],
  [
    { type: "group_joined", groupName: "Sementes" },
    { title: "Entrou no grupo Sementes", body: "Marque Acompanhar para as mensagens deste grupo aparecerem em Conversas." },
  ],
  [
    { type: "group_mention", groupName: "Sementes", senderName: "Carla", preview: "alguém aí?" },
    { title: "Mencionaram você no grupo Sementes", body: "Carla: alguém aí?" },
  ],
  [
    { type: "group_mention", groupName: "Sementes", senderName: "Carla", preview: "e aí?", count: 3 },
    { title: "3 menções a você no grupo Sementes", body: "Carla: e aí?" },
  ],
  [
    { type: "group_mention", groupName: "Sementes", senderName: "Carla", preview: "qual o preço?", keyword: "preço" },
    { title: "preço no grupo Sementes", body: "Carla: qual o preço?" },
  ],
  [
    { type: "group_post_pending", postName: "Bom dia", preview: "Bom dia, pessoal!" },
    { title: "Aprovar publicação Bom dia", body: "Bom dia, pessoal!" },
  ],
  [
    { type: "group_post_failed", postName: "Bom dia", reason: "Canal desconectado", kind: "paused" },
    { title: "Publicação Bom dia foi pausada", body: "Canal desconectado" },
  ],
  [
    { type: "group_post_failed", postName: "Bom dia", reason: "Nenhum grupo recebeu a mensagem", kind: "not_sent" },
    { title: "Publicação Bom dia não foi enviada", body: "Nenhum grupo recebeu a mensagem" },
  ],
  [
    { type: "group_post_failed", postName: "Bom dia", reason: "A IA não respondeu", kind: "ai_failed" },
    { title: "A IA não conseguiu escrever a publicação Bom dia", body: "A IA não respondeu" },
  ],
  [
    { type: "group_opportunity", groupName: "Sementes", label: "Intenção de compra", memberName: "Carla", summary: "quer 2 ingressos" },
    { title: "Intenção de compra no grupo Sementes", body: "Carla: quer 2 ingressos" },
  ],
  [
    { type: "group_digest", groupName: "Sementes", summary: "Pouco movimento hoje." },
    { title: "Resumo do dia: Sementes", body: "Pouco movimento hoje." },
  ],
  [
    { type: "ai_followup_needs_human", taskTitle: "Retomar contato", reason: "o cliente pediu um humano" },
    { title: "A IA não conseguiu fazer o follow-up", body: "Retomar contato · o cliente pediu um humano" },
  ],
  [
    { type: "ai_followup_needs_human", taskTitle: "Retomar contato", reason: "a IA pediu ajuda da equipe: quer falar com o dono", askedTeam: true },
    { title: "A IA pediu ajuda da equipe no follow-up", body: "Retomar contato · a IA pediu ajuda da equipe: quer falar com o dono" },
  ],
  [
    { type: "conversation_transferred", kind: "assign", actorName: "Bruno", contactName: "Ana Souza" },
    { title: "Bruno atribuiu a conversa com Ana Souza a você" },
  ],
  [
    { type: "conversation_transferred", kind: "transfer", actorName: "Bruno", contactName: "Ana Souza", note: "Ela quer boleto" },
    { title: "Bruno transferiu a conversa com Ana Souza para você", body: "Ela quer boleto" },
  ],
  [
    { type: "conversation_transferred", kind: "transfer", actorName: "Bruno", contactName: "Ana Souza", departmentName: "Financeiro" },
    { title: "Bruno transferiu a conversa com Ana Souza para Financeiro" },
  ],
  [
    { type: "channel_session_lost", provider: "whatsapp", channelName: "Principal", detail: "Sessão encerrada no celular" },
    { title: "WhatsApp Principal perdeu a conexão", body: "Sessão encerrada no celular" },
  ],
  [
    { type: "channel_session_lost", provider: "meta", channelName: "Loja / @loja", state: "reauth_required", detail: "Token expirado" },
    { title: "Página Loja / @loja precisa ser reconectada", body: "Token expirado" },
  ],
  [
    { type: "channel_session_lost", provider: "meta", channelName: "Página", state: "revoked" },
    { title: "A autorização da Página foi removida" },
  ],
  [
    { type: "channel_session_lost", provider: "meta", channelName: "Loja", state: "data_access_expiring" },
    { title: "Reconecte Loja para manter o acesso", body: "Reconecte a conta para manter o acesso às mensagens." },
  ],
  [
    { type: "private_contact_removed", actorName: "Ana", stageName: "Proposta enviada", channelName: "Comercial", phoneLast4: "••• 0077" },
    { title: "Ana tirou do CRM um contato com negócio aberto", body: "Etapa Proposta enviada · Comercial ••• 0077" },
  ],
  [
    { type: "private_contact_removed", phoneLast4: "••• 0077" },
    { title: "Alguém tirou do CRM um contato com negócio aberto", body: "Número ••• 0077" },
  ],
  [
    { type: "ai_spend_warning", pct: 80, costBrl: "R$ 80", capBrl: "R$ 100", month: "2026-11" },
    { title: "Gasto de IA em 80% do teto do mês", body: "Gasto aproximado R$ 80 de R$ 100 em 2026-11." },
  ],
  [
    { type: "ai_spend_reached", costBrl: "R$ 100", capBrl: "R$ 100", blockMode: true },
    {
      title: "Teto de gastos de IA atingido: IA só sugere respostas",
      body: "Gasto aproximado R$ 100 de R$ 100. Os outros recursos de IA ficam suspensos até o próximo mês.",
    },
  ],
  [
    { type: "ai_spend_reached", costBrl: "R$ 100", capBrl: "R$ 100", blockMode: false },
    { title: "Teto de gastos de IA atingido", body: "Gasto aproximado R$ 100 de R$ 100. A IA continua funcionando." },
  ],
  [
    { type: "plan_usage_warning", meter: "ai", pct: 80, month: "2026-11" },
    {
      title: "Atendimentos IA em 80% da franquia do mês",
      body: "Em 2026-11 você já usou 80% da franquia do plano. Nada muda por enquanto.",
    },
  ],
  [
    { type: "plan_usage_reached", meter: "ai", overageEnabled: false },
    {
      title: "Franquia de atendimentos IA do mês atingida",
      body: "Os próximos contatos novos recebem rascunho para a equipe enviar. Ligue o excedente em Configurações → Uso e fatura.",
    },
  ],
  [
    { type: "plan_overage_cap_reached", capBrl: "R$ 100,00" },
    {
      title: "Teto do excedente atingido",
      body: "O teto de R$ 100,00 em excedente do mês acabou: contatos novos recebem rascunho para a equipe enviar.",
    },
  ],
  [
    { type: "trial_ending", daysLeft: 3, endsAt: "20/12/2026" },
    {
      title: "Seu teste termina em 3 dias",
      body: "O teste grátis acaba em 20/12/2026. Depois disso a conta fica em modo só leitura até você contratar um plano.",
    },
  ],
  [
    { type: "trial_ending", daysLeft: 1, endsAt: "20/12/2026", cardPending: true },
    {
      title: "Seu teste termina amanhã",
      body: "A cobrança no cartão ainda não foi concluída. Seu teste termina em 20/12/2026; confira o cartão em Configurações › Uso e fatura.",
    },
  ],
  [
    { type: "plan_read_only" },
    {
      title: "Conta em modo só leitura",
      body: "A IA e os envios estão pausados. Você continua vendo seus dados e pode exportá-los. Contrate um plano para voltar.",
    },
  ],
  [
    { type: "plan_payment_overdue", dueDate: "05/12/2026" },
    {
      title: "Pagamento em atraso",
      body: "A fatura com vencimento em 05/12/2026 não foi paga. A conta segue funcionando, mas pode passar para modo só leitura se o atraso continuar. Regularize pelo link da fatura em Configurações › Uso e fatura.",
    },
  ],
  [
    { type: "plan_charge_upcoming", amountBrl: "R$ 497,00", dueDate: "05/12/2026", planLabel: "Profissional" },
    {
      title: "Cobrança a caminho",
      body: "Sua assinatura renova em 05/12/2026: R$ 497,00 (plano Profissional). A fatura fica em Configurações › Uso e fatura.",
    },
  ],
  [
    { type: "plan_charge_upcoming", amountBrl: "R$ 497,00", dueDate: "05/12/2026", paymentMethod: "card" },
    {
      title: "Cobrança a caminho",
      body: "Sua assinatura renova em 05/12/2026: R$ 497,00, no cartão cadastrado.",
    },
  ],
  [
    { type: "plan_payment_received", planLabel: "Profissional", amountBrl: "R$ 497,00" },
    {
      title: "Pagamento confirmado",
      body: "Recebemos R$ 497,00 do plano Profissional. O recibo e a nota fiscal ficam na fatura, em Configurações › Uso e fatura.",
    },
  ],
  [
    { type: "plan_changed", planLabel: "Escala" },
    { title: "Plano alterado", body: "Sua conta agora está no plano Escala." },
  ],
  [
    { type: "plan_change_scheduled", planLabel: "Essencial", effectiveAt: "10/12/2026" },
    {
      title: "Troca de plano agendada",
      body: "Seu plano muda para Essencial em 10/12/2026, no fim do ciclo atual. Até lá, tudo segue como está.",
    },
  ],
  [
    { type: "plan_cancel_scheduled", endsAt: "10/12/2026" },
    {
      title: "Cancelamento agendado",
      body: "Sua assinatura termina em 10/12/2026. Até lá você usa tudo normalmente; depois a conta fica em modo só leitura, com exportação liberada. Dá para reativar antes disso.",
    },
  ],
  [
    { type: "plan_canceled" },
    {
      title: "Assinatura cancelada",
      body: "A conta está em modo só leitura: você continua vendo e exportando seus dados. Para voltar, assine um plano em Configurações › Uso e fatura.",
    },
  ],
  [
    { type: "appointment_no_outcome", count: 3 },
    { title: "3 atendimentos de ontem ainda sem desfecho", body: "Marque como concluído, falta ou cancelado para a agenda ficar em dia." },
  ],
  [
    { type: "appointment_no_outcome", count: 1 },
    { title: "1 atendimento de ontem ainda sem desfecho", body: "Marque como concluído, falta ou cancelado para a agenda ficar em dia." },
  ],
  [
    { type: "appointment_no_outcome", count: 200, capped: true },
    { title: "Mais de 200 atendimentos de ontem ainda sem desfecho", body: "Marque como concluído, falta ou cancelado para a agenda ficar em dia." },
  ],
  [
    { type: "appointment_pending_approval", label: "quinta-feira, 26/11, às 10:00 (Sessão)" },
    {
      title: "A IA reservou um horário e aguarda você",
      body: "quinta-feira, 26/11, às 10:00 (Sessão). Aprove, escolha outro horário ou recuse na fila de pendências da Agenda.",
    },
  ],
  [
    { type: "appointment_pending_approval" },
    { title: "A IA reservou um horário e aguarda você", body: "Aprove, escolha outro horário ou recuse na fila de pendências da Agenda." },
  ],
  [
    { type: "appointment_pending_approval", label: "quinta-feira, 26/11, às 10:00 (Sessão)", dailyCap: 20 },
    {
      title: "A IA atingiu o teto de 20 marcações de hoje",
      body: "quinta-feira, 26/11, às 10:00 (Sessão). Até amanhã, os horários que ela marcar aguardam a sua aprovação na fila de pendências da Agenda.",
    },
  ],
  [
    { type: "appointment_pending_approval", dailyCap: 1 },
    { title: "A IA atingiu o teto de 1 marcação de hoje", body: "Até amanhã, os horários que ela marcar aguardam a sua aprovação na fila de pendências da Agenda." },
  ],
  [
    { type: "appointment_ai_booked", label: "quinta-feira, 26/11, às 10:00 (Sessão)" },
    {
      title: "A IA marcou um horário sozinha",
      body: "quinta-feira, 26/11, às 10:00 (Sessão). Já está na Agenda. Se não era para marcar, abra o horário para remarcar ou cancelar.",
    },
  ],
  [
    { type: "appointment_ai_booked", label: "quinta-feira, 26/11, às 10:00 (Sessão) (grupo de 2 pessoas)" },
    {
      title: "A IA marcou um horário sozinha",
      body: "quinta-feira, 26/11, às 10:00 (Sessão) (grupo de 2 pessoas). Já está na Agenda. Se não era para marcar, abra o horário para remarcar ou cancelar.",
    },
  ],
  [
    { type: "appointment_pending_approval", expiredOwn: true },
    { title: "Seus pedidos de horário venceram sem resposta", body: "A vaga foi liberada na Agenda. Veja a fila de pendências: recuse o pedido ou marque o horário de novo para o cliente." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "booked", actorName: "Marina", serviceName: "Corte", whenLabel: "qua, 11/12/2026 às 09:00" },
    { title: "Marina marcou: Corte, qua, 11/12/2026 às 09:00", body: "Já está na sua agenda." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "booked", actorName: "Marina", serviceName: "Corte", whenLabel: "qua, 11/12/2026 às 09:00", people: 3 },
    { title: "Marina marcou: Corte, qua, 11/12/2026 às 09:00", body: "Grupo de 3 pessoas. Já está na sua agenda." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "rescheduled", actorName: "Marina", serviceName: "Corte", fromLabel: "ter, 10/12/2026 às 14:00", whenLabel: "qua, 11/12/2026 às 09:00" },
    { title: "Marina remarcou: Corte, de ter, 10/12/2026 às 14:00 para qua, 11/12/2026 às 09:00", body: "Confira o novo horário na Agenda." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "reinstated", actorName: "Marina", serviceName: "Corte", whenLabel: "qua, 11/12/2026 às 09:00" },
    { title: "Marina desfez o cancelamento: Corte, qua, 11/12/2026 às 09:00", body: "O horário voltou para a sua agenda." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "unapproved", actorName: "Marina", serviceName: "Corte", whenLabel: "qua, 11/12/2026 às 09:00" },
    { title: "Marina desfez a aprovação: Corte, qua, 11/12/2026 às 09:00", body: "O horário saiu da sua agenda e voltou a aguardar a equipe." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "cancelled", byAi: true, serviceName: "Corte", whenLabel: "qua, 11/12/2026 às 09:00" },
    { title: "A IA cancelou: Corte, qua, 11/12/2026 às 09:00", body: "O horário saiu da sua agenda." },
  ],
  [
    { type: "appointment_changed_by_other", kind: "cancelled", actorName: "+55 11 91234-5678", serviceName: "Corte", whenLabel: "qua, 11/12/2026 às 09:00" },
    { title: "Alguém cancelou: Corte, qua, 11/12/2026 às 09:00", body: "O horário saiu da sua agenda." },
  ],
  [
    { type: "appointment_created", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00" },
    { title: "Marquei Ana Souza para qui, 27/11 às 10:00 a partir de uma confirmação no WhatsApp", body: "Se não era isso, abra o horário na Agenda e toque em Desfazer." },
  ],
  [
    { type: "appointment_created", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00", inConflict: true },
    {
      title: "Marquei Ana Souza para qui, 27/11 às 10:00 a partir de uma confirmação no WhatsApp",
      body: "O horário já estava ocupado: foi para a fila de conflitos da Agenda. Se não era isso, abra o horário na Agenda e toque em Desfazer.",
    },
  ],
  [
    { type: "appointment_created", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00", approved: true },
    { title: "Aprovei o pedido de Ana Souza para qui, 27/11 às 10:00 a partir de uma confirmação no WhatsApp", body: "Se não era isso, abra o horário na Agenda e toque em Desfazer." },
  ],
  [
    { type: "appointment_suggestion", kind: "confirmou", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00" },
    { title: "Parece uma confirmação de horário", body: "Marcar Ana Souza qui, 27/11 às 10:00? Abra Pendências para marcar." },
  ],
  [
    { type: "appointment_suggestion", kind: "confirmou", contactName: "+55 11 91234-5678" },
    { title: "Parece uma confirmação de horário", body: "Marcar Contato? Abra Pendências para escolher dia e hora." },
  ],
  [
    { type: "appointment_suggestion", kind: "remarcou", contactName: "Ana Souza", whenLabel: "sex, 28/11 às 14:30" },
    { title: "Parece que você remarcou Ana Souza", body: "Novo horário: sex, 28/11 às 14:30. Abra Pendências para aplicar na Agenda." },
  ],
  [
    { type: "appointment_suggestion", kind: "cancelou", contactName: "Ana Souza" },
    { title: "Parece que você cancelou Ana Souza", body: "Abra Pendências para cancelar também na Agenda." },
  ],
  [
    { type: "appointment_suggestion", kind: "aprovar", contactName: "Ana Souza", whenLabel: "seg, 15/06 às 10:00" },
    { title: "Parece que você confirmou o pedido de Ana Souza", body: "Pedido de seg, 15/06 às 10:00. Abra Pendências para aprovar." },
  ],
  [
    { type: "appointment_suggestion", kind: "substituir", contactName: "Ana Souza", whenLabel: "seg, 15/06 às 10:00", fromLabel: "ter, 16/06 às 14:00" },
    { title: "Ana Souza já tem um pedido: substituir?", body: "Pedido de ter, 16/06 às 14:00; você confirmou seg, 15/06 às 10:00. Abra Pendências para trocar." },
  ],
  [
    { type: "appointment_suggestion", kind: "correcao", contactName: "Ana Souza", whenLabel: "ter, 16/06 às 10:00" },
    { title: "Parece que você corrigiu o horário de Ana Souza", body: "Novo horário: ter, 16/06 às 10:00. Abra Pendências para aplicar." },
  ],
  [
    { type: "plan_refunded", amountBrl: "R$ 497,00" },
    {
      title: "Reembolso solicitado",
      body: "Devolvemos R$ 497,00; ele volta pelo mesmo meio de pagamento em alguns dias. A conta ficou em modo só leitura e você ainda pode exportar seus dados.",
    },
  ],
  [
    { type: "plan_payment_overdue" },
    {
      title: "Pagamento em atraso",
      body: "Há uma fatura vencida. A conta segue funcionando, mas pode passar para modo só leitura se o atraso continuar. Regularize pelo link da fatura em Configurações › Uso e fatura.",
    },
  ],
  [
    { type: "new_message", contactName: "Ana", count: 1, preview: "Oi!" },
    { title: "Mensagem nova de Ana", body: "Oi!" },
  ],
  [
    { type: "new_message", contactName: "Ana", count: 5, preview: "Pix? · Me manda a chave" },
    { title: "5 mensagens novas de Ana", body: "Pix? · Me manda a chave" },
  ],
  [
    { type: "lead_assigned", leadTitle: "Ana Souza", actorName: "Bruno" },
    { title: "Bruno atribuiu o lead Ana Souza a você" },
  ],
  [
    { type: "conversation_returned_to_ai", contactName: "Davi Moreira", hours: 4 },
    { title: "A IA voltou a atender Davi Moreira", body: "O cliente ficou 4 h sem resposta e a conversa saiu do seu nome" },
  ],
  [
    { type: "appointment_conflict", kind: "resource_closed", count: 3, resourceName: "Sala 1", dateLabel: "15/06" },
    {
      title: "3 agendamentos precisam de novo lugar",
      body: "Sala 1 fechou em 15/06. Nada foi cancelado nem avisado ao cliente: escolha outro recurso ou horário na fila de pendências da Agenda.",
    },
  ],
  [
    { type: "appointment_conflict", kind: "resource_closed", count: 4, resourceName: "Sala 1", dateLabel: "15/06", problem: "failed" },
    {
      title: "O fechamento não terminou por inteiro",
      body: "Sala 1 fechou em 15/06, mas o tratamento dos agendamentos parou antes do fim (4 já foram para a fila de pendências). Confira a Agenda e, se preciso, repita o fechamento.",
    },
  ],
  [
    { type: "appointment_conflict", kind: "resource_removed", count: 1 },
    {
      title: "1 agendamento precisa de novo lugar",
      body: "Um recurso saiu da agenda. Nada foi cancelado nem avisado ao cliente: escolha outro recurso ou horário na fila de pendências da Agenda.",
    },
  ],
  [
    { type: "support_reply", ticketNumber: 12, subject: "Não consigo conectar", kind: "reply" },
    { title: "O suporte respondeu o chamado #12", body: "Não consigo conectar" },
  ],
  [
    { type: "support_reply", ticketNumber: 12, subject: "Não consigo conectar", kind: "reply", count: 3 },
    { title: "O suporte respondeu o chamado #12 (3 mensagens)", body: "Não consigo conectar" },
  ],
  [{ type: "support_reply", ticketNumber: 7, kind: "resolved" }, { title: "Chamado #7 marcado como resolvido" }],
  [
    { type: "approval_requested", kind: "campaign_launch", actorName: "Agente SDR", entityName: "Black Friday", note: "Lista revisada" },
    { title: "Agente SDR pede aprovação para lançar a campanha Black Friday", body: "Lista revisada" },
  ],
  [{ type: "approval_requested", kind: "custom", note: "Desconto de 20%?" }, { title: "Um agente pede uma decisão sua", body: "Desconto de 20%?" }],
  [
    { type: "webhook_auto_disabled", webhookName: "Zapier", reason: "10 falhas seguidas em mais de 24 h." },
    { title: "Webhook Zapier desativado por falhas seguidas", body: "10 falhas seguidas em mais de 24 h." },
  ],
  [
    { type: "catalog_flag", itemName: "Sala Ipê", reason: "availability", actorName: "Bia" },
    { title: "Bia sinalizou Sala Ipê", body: "Conferir a disponibilidade" },
  ],
];

describe("notificationCopy — golden por tipo (PT-BR)", () => {
  for (const [input, expected] of golden) {
    test(`${input.type}: ${expected.title}`, () => {
      const out = notificationCopy(input, SP);
      expect(out.title).toBe(expected.title);
      expect(out.body).toBe(expected.body);
    });
  }

  test("todo tipo do formatador tem golden", () => {
    const covered = new Set(golden.map(([i]) => i.type));
    expect(COPY_TYPES.filter((t) => !covered.has(t))).toEqual([]);
  });
});

describe("atraso não promete prazo (decisão do Eric, 10/12/2026)", () => {
  test("plan_payment_overdue por fatura não fala em dias de carência", () => {
    for (const input of [{ type: "plan_payment_overdue" }, { type: "plan_payment_overdue", dueDate: "05/12/2026" }] as CopyInput[]) {
      const body = notificationCopy(input, SP).body ?? "";
      expect(body).not.toMatch(/\bdias?\b/);
      expect(body).toContain("segue funcionando");
    }
  });
});

describe("sem PII (telefone/e-mail) no texto", () => {
  const PHONE = "+55 11 98765-4321";
  const EMAIL = "ana.souza@example.com";
  test("nome que é telefone ou e-mail vira 'Contato'", () => {
    expect(notificationCopy({ type: "new_message", contactName: PHONE, count: 1 }).title).toBe("Mensagem nova de Contato");
    expect(notificationCopy({ type: "handoff_requested", contactName: EMAIL }).title).toBe("A IA pediu ajuda: Contato");
    expect(notificationCopy({ type: "lead_assigned", leadTitle: "5511987654321" }).title).toBe("Lead Contato atribuído a você");
  });
  test("trechos livres têm telefone e e-mail removidos", () => {
    for (const [input] of golden) {
      const withPii = { ...input } as Record<string, unknown>;
      for (const k of ["preview", "reason", "excerpt", "summary", "note", "detail"]) {
        if (k in withPii) withPii[k] = `me liga ${PHONE} ou ${EMAIL}`;
      }
      const out = notificationCopy(withPii as CopyInput, SP);
      const text = `${out.title} ${out.body ?? ""}`;
      expect(text).not.toMatch(/98765|4321|example\.com/);
    }
  });
  test("scrubPii não come dinheiro, data nem hora", () => {
    expect(scrubPii("R$ 1.500,00 em 06/11 às 14:30")).toBe("R$ 1.500,00 em 06/11 às 14:30");
    expect(scrubPii("CPF 123.456.789-00")).toBe("CPF [telefone]");
  });
});

describe("corte por grafema (Intl.Segmenter e fallback)", () => {
  const FAMILY = "👨‍👩‍👧‍👦";
  const FLAG = "🇧🇷";
  const THUMB = "👍🏽";
  for (const useSegmenter of [true, false]) {
    if (useSegmenter && !hasIntlSegmenter()) continue;
    const opts = { useSegmenter };
    test(`segmenter=${useSegmenter}: família, bandeira e tom de pele contam como 1`, () => {
      expect(splitGraphemes(`${FAMILY}${FLAG}${THUMB}é`, opts)).toEqual([FAMILY, FLAG, THUMB, "é"]);
    });
    test(`segmenter=${useSegmenter}: cortar nunca parte o emoji`, () => {
      const name = `Ana ${FAMILY}`.padEnd(4, "x") + FAMILY.repeat(30);
      const cut = truncateGraphemes(name, CONTACT_MAX, opts);
      const parts = splitGraphemes(cut, opts);
      expect(parts.length).toBeLessThanOrEqual(CONTACT_MAX);
      expect(parts.at(-1)).toBe("…");
      for (const p of parts.slice(4, -1)) expect(p).toBe(FAMILY);
    });
    test(`segmenter=${useSegmenter}: RTL (árabe com diacríticos) corta sem órfãos`, () => {
      const arabic = "مُحَمَّد عَبْدُ الله ".repeat(10);
      const cut = truncateGraphemes(arabic, 10, opts);
      expect(splitGraphemes(cut, opts).length).toBeLessThanOrEqual(10);
      expect(cut.endsWith("…")).toBe(true);
      // nenhum grafema começa por marca combinante
      for (const p of splitGraphemes(cut, opts)) expect(/^\p{M}/u.test(p)).toBe(false);
    });
  }
  test("corpo ≤ 140 grafemas e nome do contato ≤ 24", () => {
    const out = notificationCopy({ type: "new_message", contactName: "Maria ".repeat(10), count: 1, preview: "a".repeat(500) });
    expect(splitGraphemes(out.body!).length).toBe(BODY_MAX);
    expect(out.title).toBe(`Mensagem nova de ${truncateGraphemes("Maria ".repeat(10), CONTACT_MAX)}`);
    expect(splitGraphemes(safeName("Maria ".repeat(10), CONTACT_MAX, "Contato")).length).toBe(CONTACT_MAX);
  });
});

describe("fuso da org", () => {
  const due = Date.UTC(2026, 10, 7, 17, 30);
  test("America/Sao_Paulo × UTC", () => {
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: due }, SP).title).toBe("X vence às 14:30");
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: due }, { timeZone: "UTC", now: NOW }).title).toBe(
      "X vence às 17:30"
    );
  });
  test("fuso inválido/ausente cai em São Paulo", () => {
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: due }, { timeZone: "Marte/Olimpo", now: NOW }).title).toBe(
      "X vence às 14:30"
    );
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: due }, { now: NOW }).title).toBe("X vence às 14:30");
  });
  test("amanhã e outra data", () => {
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: due + 86_400_000 }, SP).title).toBe(
      "X vence amanhã às 14:30"
    );
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: due + 3 * 86_400_000 }, SP).title).toBe(
      "X vence em 10/11 às 14:30"
    );
  });
  test("virada do dia: 23:30 em SP é o dia seguinte em UTC", () => {
    const late = Date.UTC(2026, 10, 8, 2, 30); // 07/11 23:30 em SP
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: late }, SP).title).toBe("X vence às 23:30");
    expect(notificationCopy({ type: "task_due_soon", taskTitle: "X", dueAt: late }, { timeZone: "UTC", now: NOW }).title).toBe(
      "X vence amanhã às 02:30"
    );
  });
});

describe("prévia multilíngue", () => {
  test("tradução pronta usa o texto traduzido com o idioma de origem", () => {
    expect(
      messagePreview({
        content: "How much is it?",
        contentType: "text",
        translatedText: "Quanto custa?",
        metadata: { translation: { status: "done", role: "inbound", sourceLang: "en", at: 1 } },
      })
    ).toBe("Quanto custa? (traduzido do inglês)");
  });
  test("tradução pendente/falha mostra o original", () => {
    for (const status of ["pending", "failed", "skipped"]) {
      expect(
        messagePreview({
          content: "¿Cuánto cuesta?",
          contentType: "text",
          translatedText: "Quanto custa?",
          metadata: { translation: { status, role: "inbound", sourceLang: "es", at: 1 } },
        })
      ).toBe("¿Cuánto cuesta?");
    }
  });
  test("mídia vira rótulo curto", () => {
    expect(messagePreview({ content: "[imagem]", contentType: "image" })).toBe("Foto");
    expect(messagePreview({ content: "", contentType: "audio", transcriptText: "oi" })).toBe("Áudio: oi");
  });
});

describe("B3: `appointment_ai_booked` com `kind` (remarcou, cancelou, desistiu): mesmo tipo, texto do que a IA fez", () => {
  test("cada variação tem título próprio e nunca nome de cliente", () => {
    const r = notificationCopy({ type: "appointment_ai_booked", kind: "rescheduled", label: "quinta-feira, 18/06, às 14:00 (Consulta)", fromLabel: "terça-feira, 16/06, às 10:00 (Consulta)" });
    expect(r.title).toBe("A IA remarcou um horário a pedido do cliente");
    expect(r.body).toBe("De terça-feira, 16/06, às 10:00 (Consulta) para quinta-feira, 18/06, às 14:00 (Consulta). Já está na Agenda. Se não era para trocar, abra o horário na Agenda.");
    expect(notificationCopy({ type: "appointment_ai_booked", kind: "cancelled", label: "terça" }).title).toBe("A IA cancelou um horário a pedido do cliente");
    expect(notificationCopy({ type: "appointment_ai_booked", kind: "withdrawn", label: "terça" }).title).toBe("O cliente desistiu de um pedido de horário");
    // sem `kind` (e `booked`): o texto de sempre
    expect(notificationCopy({ type: "appointment_ai_booked", label: "terça" }).title).toBe("A IA marcou um horário sozinha");
    expect(notificationCopy({ type: "appointment_ai_booked", kind: "booked", label: "terça" }).title).toBe("A IA marcou um horário sozinha");
  });
});
