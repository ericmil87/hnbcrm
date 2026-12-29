/**
 * Textos das notificações em PORTUGUÊS (idioma de origem do produto).
 *
 * Fonte do tipo `NotificationDictionary`: `es.ts` e `en.ts` são tipados contra
 * este objeto, então o `tsc` falha se um idioma ficar sem um texto (ou com
 * parâmetros diferentes). A LÓGICA (cortes, PII, qual frase usar) fica em
 * `lib/notificationCopy.ts`; aqui só a escrita. Os nomes já chegam saneados.
 *
 * Mudar uma frase em português muda o que a equipe lê: os testes de
 * `notificationCopy.test.ts` comparam byte a byte.
 */
export const ptBR = {
  /** Tag do `Intl` para datas/horas. */
  intl: "pt-BR",
  /** Marcadores no lugar de e-mail e telefone em trechos livres. */
  pii: { email: "[e-mail]", phone: "[telefone]" },
  /** Rótulos quando o nome vem vazio (ou é telefone/e-mail). */
  fallback: {
    someone: "Alguém",
    task: "Tarefa",
    aTask: "uma tarefa",
    contact: "Contato",
    ai: "A IA",
    group: "Grupo",
    groupLower: "grupo",
    aGroup: "um grupo",
    unnamed: "sem nome",
    aMember: "Um membro",
    sector: "o setor",
    number: "Número",
    page: "Página",
    aResource: "Um recurso",
    service: "Atendimento",
    theTime: "o horário",
    prevTime: "o horário anterior",
    newPlan: "novo",
    funnelOf: "do funil",
  },
  when: {
    today: (time: string) => `às ${time}`,
    tomorrow: (time: string) => `amanhã às ${time}`,
    yesterday: (time: string) => `ontem às ${time}`,
    onDate: (date: string, time: string) => `em ${date} às ${time}`,
  },
  /** Rótulo de horário da agenda ("qui, 27/11/2026 às 14:30 (amanhã)"). */
  slot: {
    weekdays: ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"] as readonly string[],
    date: (weekday: string, day: string, month: string, year: number) => `${weekday}, ${day}/${month}/${year}`,
    at: (date: string, time: string) => `${date} às ${time}`,
    today: "hoje",
    tomorrow: "amanhã",
    party: (label: string, people: number) => `${label} (grupo de ${people} pessoas)`,
  },
  media: {
    photo: "Foto",
    photoWith: (text: string) => `Foto: ${text}`,
    audio: "Áudio",
    audioWith: (transcript: string) => `Áudio: ${transcript}`,
    file: "Arquivo",
    /** `language` = nome do idioma de origem ("inglês"). */
    translatedFrom: (text: string, language: string) => `${text} (traduzido do ${language})`,
  },
  task_assigned: {
    titleBy: (actor: string) => `${actor} atribuiu uma tarefa a você`,
    titleNew: "Nova tarefa para você",
    due: (when: string) => ` · vence ${when}`,
  },
  task_comment_mention: {
    title: (actor: string, task: string) => `${actor} mencionou você em ${task}`,
  },
  task_due_soon: {
    snoozed: (task: string) => `Lembrete: ${task}`,
    dueNow: (task: string) => `${task} vence agora`,
    due: (task: string, when: string) => `${task} vence ${when}`,
    soon: (task: string) => `${task} vence em breve`,
    body: "Lembrete da tarefa",
  },
  task_overdue: {
    title: (task: string) => `Tarefa atrasada: ${task}`,
    body: (when: string) => `Venceu ${when}`,
  },
  handoff_requested: {
    title: (who: string, contact: string) => `${who} pediu ajuda: ${contact}`,
  },
  handoff_resolved: {
    accepted: (actor: string, contact: string) => `${actor} assumiu a conversa com ${contact}`,
    rejected: (actor: string, contact: string) => `${actor} devolveu à IA a conversa com ${contact}`,
  },
  ai_draft_pending: {
    inGroup: (group: string) => `o grupo ${group}`,
    one: (where: string) => `A IA sugeriu uma resposta para ${where}`,
    many: (n: number, where: string) => `A IA sugeriu ${n} respostas para ${where}`,
    body: "Resposta sugerida aguardando sua revisão",
  },
  campaign_completed: {
    title: (name: string) => `Campanha ${name} concluída`,
    body: (sent: number, failed: number, replied: number) =>
      `${sent} ${sent === 1 ? "enviada" : "enviadas"} · ${failed} ${failed === 1 ? "falha" : "falhas"} · ${replied} ${replied === 1 ? "resposta" : "respostas"}`,
  },
  campaign_paused: {
    title: (name: string) => `Campanha ${name} pausada por segurança`,
  },
  group_joined: {
    title: (name: string) => `Entrou no grupo ${name}`,
    body: "Marque Acompanhar para as mensagens deste grupo aparecerem em Conversas.",
  },
  group_mention: {
    keyword: (keyword: string, group: string, countSuffix: string) => `${keyword} no grupo ${group}${countSuffix}`,
    one: (group: string) => `Mencionaram você no grupo ${group}`,
    many: (n: number, group: string) => `${n} menções a você no grupo ${group}`,
  },
  group_post_pending: {
    title: (post: string) => `Aprovar publicação ${post}`,
  },
  group_post_failed: {
    paused: (post: string) => `Publicação ${post} foi pausada`,
    not_sent: (post: string) => `Publicação ${post} não foi enviada`,
    ai_failed: (post: string) => `A IA não conseguiu escrever a publicação ${post}`,
    noneReceived: "Nenhum grupo recebeu a mensagem",
  },
  group_opportunity: {
    /** Rótulo do tipo de oportunidade (`groupAgentCore.opportunityLabel` devolve o mesmo em português). */
    label: (tipo: string): string =>
      tipo === "orcamento"
        ? "Pedido de orçamento"
        : tipo === "compra"
          ? "Intenção de compra"
          : tipo === "duvida"
            ? "Dúvida sobre produto"
            : tipo === "reclamacao"
              ? "Reclamação"
              : "Oportunidade",
    title: (label: string, group: string) => `${label} no grupo ${group}`,
  },
  group_digest: {
    title: (group: string) => `Resumo do dia: ${group}`,
  },
  ai_followup_needs_human: {
    titleNamed: (contact: string) => `A IA não conseguiu fazer o follow-up: ${contact}`,
    title: "A IA não conseguiu fazer o follow-up",
    askedTeamNamed: (contact: string) => `A IA pediu ajuda da equipe no follow-up: ${contact}`,
    askedTeam: "A IA pediu ajuda da equipe no follow-up",
  },
  conversation_transferred: {
    assign: (actor: string, contact: string) => `${actor} atribuiu a conversa com ${contact} a você`,
    toDepartment: (actor: string, contact: string, department: string) =>
      `${actor} transferiu a conversa com ${contact} para ${department}`,
    toYou: (actor: string, contact: string) => `${actor} transferiu a conversa com ${contact} para você`,
  },
  conversation_returned_to_ai: {
    title: (contact: string) => `A IA voltou a atender ${contact}`,
    body: (hours: number) => `O cliente ficou ${hours} h sem resposta e a conversa saiu do seu nome`,
  },
  channel_session_lost: {
    whatsapp: (name: string) => `WhatsApp ${name} perdeu a conexão`,
    /** "Página X", sem repetir quando o nome já começa por "Página". */
    pageLabel: (label: string) => (/^página\b/i.test(label) ? label : `Página ${label}`),
    revoked: (page: string) => `A autorização da ${page} foi removida`,
    reauth: (page: string) => `${page} precisa ser reconectada`,
    reconnect: (label: string) => `Reconecte ${label} para manter o acesso`,
    reconnectBody: "Reconecte a conta para manter o acesso às mensagens.",
  },
  ai_spend_warning: {
    title: (pct: number) => `Gasto de IA em ${pct}% do teto do mês`,
    body: (cost: string, cap: string, month: string) => `Gasto aproximado ${cost} de ${cap} em ${month}.`,
  },
  ai_spend_reached: {
    blockTitle: "Teto de gastos de IA atingido: IA só sugere respostas",
    blockBody: (cost: string, cap: string) =>
      `Gasto aproximado ${cost} de ${cap}. Os outros recursos de IA ficam suspensos até o próximo mês.`,
    title: "Teto de gastos de IA atingido",
    body: (cost: string, cap: string) => `Gasto aproximado ${cost} de ${cap}. A IA continua funcionando.`,
  },
  new_message: {
    one: (contact: string) => `Mensagem nova de ${contact}`,
    many: (n: number, contact: string) => `${n} mensagens novas de ${contact}`,
  },
  plan_usage_warning: {
    meterAi: "Atendimentos IA",
    meterCampaign: "Envios de campanha",
    title: (meter: string, pct: number) => `${meter} em ${pct}% da franquia do mês`,
    body: (month: string, pct: number) => `Em ${month} você já usou ${pct}% da franquia do plano. Nada muda por enquanto.`,
  },
  plan_usage_reached: {
    aiTitle: "Franquia de atendimentos IA do mês atingida",
    aiBodyOverage: "Os próximos contatos novos usam crédito ou excedente, dentro do teto que você definiu.",
    aiBodyNoOverage:
      "Os próximos contatos novos recebem rascunho para a equipe enviar. Ligue o excedente em Configurações → Uso e fatura.",
    campaignTitle: "Franquia de envios de campanha do mês atingida",
    campaignBody: "As campanhas pausam sozinhas um pouco acima da franquia e retomam no próximo mês.",
  },
  plan_overage_cap_reached: {
    title: "Teto do excedente atingido",
    body: (cap: string) =>
      `O teto de ${cap} em excedente do mês acabou: contatos novos recebem rascunho para a equipe enviar.`,
  },
  trial_ending: {
    title: (daysLeft: number) => (daysLeft <= 1 ? "Seu teste termina amanhã" : `Seu teste termina em ${daysLeft} dias`),
    cardPendingBody: (endsAt: string) =>
      `A cobrança no cartão ainda não foi concluída. Seu teste termina em ${endsAt}; confira o cartão em Configurações › Uso e fatura.`,
    body: (endsAt: string) =>
      `O teste grátis acaba em ${endsAt}. Depois disso a conta fica em modo só leitura até você contratar um plano.`,
  },
  plan_read_only: {
    trialEndedTitle: "Seu teste terminou: conta em modo só leitura",
    trialEndedBody: (endsAt: string | undefined) =>
      `${endsAt ? `O teste acabou em ${endsAt}. ` : ""}A IA e os envios estão pausados; você continua vendo e exportando seus dados. Contrate um plano para voltar.`,
    title: "Conta em modo só leitura",
    body: "A IA e os envios estão pausados. Você continua vendo seus dados e pode exportá-los. Contrate um plano para voltar.",
  },
  plan_payment_overdue: {
    cardTitle: "Não conseguimos cobrar o seu cartão",
    charge: (amount: string | undefined) => `A cobrança${amount ? ` de ${amount}` : ""} foi recusada pelo banco.`,
    cardUntil: (charge: string, until: string) =>
      `${charge} Sua conta funciona até ${until} e depois fica em modo só leitura. Para cadastrar outro cartão, assine de novo em Configurações › Uso e fatura.`,
    cardOngoing: (charge: string) =>
      `${charge} Sua conta continua funcionando. Para trocar o cartão, vá em Configurações › Uso e fatura.`,
    title: "Pagamento em atraso",
    body: (dueDate: string | undefined) =>
      `${dueDate ? `A fatura com vencimento em ${dueDate} não foi paga. ` : "Há uma fatura vencida. "}A conta segue funcionando, mas pode passar para modo só leitura se o atraso continuar. Regularize pelo link da fatura em Configurações › Uso e fatura.`,
  },
  plan_payment_received: {
    cardTitle: "Cartão cadastrado: cobrança automática ativa",
    cardBody: (amount: string | undefined, plan: string | undefined) =>
      `Recebemos ${amount ?? "o pagamento"} no cartão novo${plan ? ` do plano ${plan}` : ""}. A forma de pagamento anterior foi encerrada; as próximas cobranças saem sozinhas no cartão.`,
    title: "Pagamento confirmado",
    body: (amount: string | undefined, plan: string | undefined) =>
      `Recebemos ${amount ?? "o pagamento"}${plan ? ` do plano ${plan}` : ""}. O recibo e a nota fiscal ficam na fatura, em Configurações › Uso e fatura.`,
  },
  plan_charge_upcoming: {
    title: "Cobrança a caminho",
    onDate: (dueDate: string) => `em ${dueDate}`,
    soon: "em breve",
    nextCharge: "a próxima cobrança",
    cardBody: (when: string, what: string) => `Sua assinatura renova ${when}: ${what}, no cartão cadastrado.`,
    invoiceBody: (when: string, what: string, plan: string | undefined) =>
      `Sua assinatura renova ${when}: ${what}${plan ? ` (plano ${plan})` : ""}. A fatura fica em Configurações › Uso e fatura.`,
  },
  plan_changed: {
    title: "Plano alterado",
    body: (plan: string) => `Sua conta agora está no plano ${plan}.`,
  },
  plan_change_scheduled: {
    title: "Troca de plano agendada",
    body: (plan: string, effectiveAt: string) =>
      `Seu plano muda para ${plan} em ${effectiveAt}, no fim do ciclo atual. Até lá, tudo segue como está.`,
  },
  plan_cancel_scheduled: {
    title: "Cancelamento agendado",
    body: (endsAt: string) =>
      `Sua assinatura termina em ${endsAt}. Até lá você usa tudo normalmente; depois a conta fica em modo só leitura, com exportação liberada. Dá para reativar antes disso.`,
  },
  plan_canceled: {
    title: "Assinatura cancelada",
    body: "A conta está em modo só leitura: você continua vendo e exportando seus dados. Para voltar, assine um plano em Configurações › Uso e fatura.",
  },
  plan_refunded: {
    duplicateTitle: "Cobrança duplicada estornada",
    duplicateBody: (amount: string | undefined) =>
      `Estornamos ${amount ?? "o valor"}: era uma cobrança da assinatura anterior, paga depois da troca de plano. Ele volta pelo mesmo meio de pagamento em alguns dias.`,
    title: "Reembolso solicitado",
    body: (amount: string | undefined) =>
      `Devolvemos ${amount ?? "o valor pago"}; ele volta pelo mesmo meio de pagamento em alguns dias. A conta ficou em modo só leitura e você ainda pode exportar seus dados.`,
  },
  appointment_no_outcome: {
    capped: (n: number) => `Mais de ${n} atendimentos de ontem ainda sem desfecho`,
    one: "1 atendimento de ontem ainda sem desfecho",
    many: (n: number) => `${n} atendimentos de ontem ainda sem desfecho`,
    body: "Marque como concluído, falta ou cancelado para a agenda ficar em dia.",
  },
  appointment_pending_approval: {
    expiredBody: "A vaga foi liberada na Agenda. Veja a fila de pendências: recuse o pedido ou marque o horário de novo para o cliente.",
    expiredOwnTitle: "Seus pedidos de horário venceram sem resposta",
    receiptTitle: (firstName: string | undefined) => (firstName ? `${firstName} enviou um comprovante para conferir` : "Chegou um comprovante para conferir"),
    receiptBody: (label: string | undefined) => `${label ? `${label}. ` : ""}A vaga não será liberada pelo prazo. Confira o arquivo na conversa e aprove ou recuse o pedido.`,
    receiptLateTitle: (firstName: string | undefined) => (firstName ? `${firstName} enviou o comprovante depois do prazo` : "Comprovante chegou depois do prazo"),
    receiptLateBody: (label: string | undefined) => `${label ? `${label}. ` : ""}A vaga já tinha sido liberada. Responda ao cliente e marque o horário de novo.`,
    expiredOne: "1 pedido de horário venceu sem resposta",
    expiredMany: (n: number) => `${n} pedidos de horário venceram sem resposta`,
    dailyCapTitle: (n: number) => `A IA atingiu o teto de ${n} ${n === 1 ? "marcação" : "marcações"} de hoje`,
    dailyCapBody: (label: string | undefined) =>
      `${label ? `${label}. ` : ""}Até amanhã, os horários que ela marcar aguardam a sua aprovação na fila de pendências da Agenda.`,
    titleNamed: (firstName: string) => `A IA reservou um horário para ${firstName} e aguarda você`,
    title: "A IA reservou um horário e aguarda você",
    body: (label: string | undefined) =>
      label
        ? `${label}. Aprove, escolha outro horário ou recuse na fila de pendências da Agenda.`
        : "Aprove, escolha outro horário ou recuse na fila de pendências da Agenda.",
  },
  appointment_ai_booked: {
    rescheduledTitle: "A IA remarcou um horário a pedido do cliente",
    rescheduledBody: (from: string | undefined, label: string | undefined) =>
      `${from ? `De ${from} ` : ""}${label ? `${from ? "para" : "Para"} ${label}. ` : ""}Já está na Agenda. Se não era para trocar, abra o horário na Agenda.`,
    cancelledTitle: "A IA cancelou um horário a pedido do cliente",
    cancelledBody: (label: string | undefined) =>
      `${label ? `${label}. ` : ""}O cliente confirmou o cancelamento na conversa e o horário foi liberado na Agenda.`,
    withdrawnTitle: "O cliente desistiu de um pedido de horário",
    withdrawnBody: (label: string | undefined) =>
      `${label ? `${label}. ` : ""}O cliente confirmou na conversa e o pedido saiu da fila de pendências.`,
    bookedTitle: "A IA marcou um horário sozinha",
    bookedBody: (label: string | undefined) =>
      `${label ? `${label}. ` : ""}Já está na Agenda. Se não era para marcar, abra o horário para remarcar ou cancelar.`,
  },
  appointment_changed_by_other: {
    group: (people: number) => `Grupo de ${people} pessoas. `,
    booked: {
      title: (who: string, what: string, when: string) => `${who} marcou: ${what}, ${when}`,
      body: (group: string) => `${group}Já está na sua agenda.`,
    },
    rescheduled: {
      title: (who: string, what: string, from: string, when: string) => `${who} remarcou: ${what}, de ${from} para ${when}`,
      body: "Confira o novo horário na Agenda.",
    },
    moved_in: {
      title: (who: string, what: string, when: string) => `${who} passou para a sua agenda: ${what}, ${when}`,
      body: "O horário era de outro profissional.",
    },
    moved_out: {
      title: (who: string, what: string, from: string) => `${who} tirou da sua agenda: ${what}, ${from}`,
      body: "O horário passou para outro profissional.",
    },
    cancelled: {
      title: (who: string, what: string, when: string) => `${who} cancelou: ${what}, ${when}`,
      body: (group: string) => `${group}O horário saiu da sua agenda.`,
    },
    undone: {
      title: (who: string, what: string, when: string) => `${who} desfez a marcação: ${what}, ${when}`,
      body: (group: string) => `${group}O horário saiu da sua agenda.`,
    },
    reinstated: {
      title: (who: string, what: string, when: string) => `${who} desfez o cancelamento: ${what}, ${when}`,
      body: "O horário voltou para a sua agenda.",
    },
    unapproved: {
      title: (who: string, what: string, when: string) => `${who} desfez a aprovação: ${what}, ${when}`,
      body: "O horário saiu da sua agenda e voltou a aguardar a equipe.",
    },
    restored: {
      title: (who: string, what: string, when: string) => `${who} desfez a remarcação: ${what}, voltou para ${when}`,
      body: "O horário anterior voltou para a sua agenda.",
    },
  },
  appointment_created: {
    approvedTitle: (who: string, when: string) => `Aprovei o pedido de ${who} para ${when} a partir de uma confirmação no WhatsApp`,
    title: (who: string, when: string) => `Marquei ${who} para ${when} a partir de uma confirmação no WhatsApp`,
    tail: "Se não era isso, abra o horário na Agenda e toque em Desfazer.",
    conflictBody: (tail: string) => `O horário já estava ocupado: foi para a fila de conflitos da Agenda. ${tail}`,
  },
  appointment_suggestion: {
    remarcou: {
      title: (who: string) => `Parece que você remarcou ${who}`,
      body: (when: string) => `${when ? `Novo horário: ${when}. ` : ""}Abra Pendências para aplicar na Agenda.`,
    },
    cancelou: {
      title: (who: string) => `Parece que você cancelou ${who}`,
      body: "Abra Pendências para cancelar também na Agenda.",
    },
    aprovar: {
      title: (who: string) => `Parece que você confirmou o pedido de ${who}`,
      body: (when: string) => `${when ? `Pedido de ${when}. ` : ""}Abra Pendências para aprovar.`,
    },
    substituir: {
      title: (who: string) => `${who} já tem um pedido: substituir?`,
      body: (from: string | undefined, when: string) =>
        `${from !== undefined ? `Pedido de ${from}` : "Pedido em outro horário"}${when ? `; você confirmou ${when}` : ""}. Abra Pendências para trocar.`,
    },
    correcao: {
      title: (who: string) => `Parece que você corrigiu o horário de ${who}`,
      body: (when: string) => `${when ? `Novo horário: ${when}. ` : ""}Abra Pendências para aplicar.`,
    },
    confirmou: {
      title: "Parece uma confirmação de horário",
      bodyWhen: (who: string, when: string) => `Marcar ${who} ${when}? Abra Pendências para marcar.`,
      body: (who: string) => `Marcar ${who}? Abra Pendências para escolher dia e hora.`,
    },
  },
  webhook_auto_disabled: {
    title: (name: string) => `Webhook ${name} desativado por falhas seguidas`,
    noName: "sem nome",
    body: "Confira o endereço em Configurações → Webhooks e reative.",
  },
  approval_requested: {
    agent: "Um agente",
    campaign: (who: string, name: string) => `${who} pede aprovação para lançar a campanha${name}`,
    groupPost: (who: string, name: string) => `${who} pede aprovação para ativar a publicação${name}`,
    optOut: (who: string) => `${who} pede aprovação para remover um opt-out`,
    custom: (who: string) => `${who} pede uma decisão sua`,
  },
  support_reply: {
    resolved: (ref: string) => `Chamado ${ref} marcado como resolvido`,
    one: (ref: string) => `O suporte respondeu o chamado ${ref}`,
    many: (ref: string, n: number) => `O suporte respondeu o chamado ${ref} (${n} mensagens)`,
  },
  catalog_flag: {
    title: (actor: string, item: string) => `${actor} sinalizou ${item}`,
    item: "um item",
    reasons: {
      price: "Conferir o preço",
      availability: "Conferir a disponibilidade",
      photo: "Conferir a foto",
      info: "Conferir as informações",
      other: "Conferir o item",
    },
  },
  private_contact_removed: {
    title: (actor: string) => `${actor} tirou do CRM um contato com negócio aberto`,
    stage: (stage: string) => `Etapa ${stage}`,
  },
  lead_assigned: {
    by: (actor: string, lead: string) => `${actor} atribuiu o lead ${lead} a você`,
    title: (lead: string) => `Lead ${lead} atribuído a você`,
  },
  appointment_conflict: {
    closed: (what: string, dateLabel: string | undefined) => `${what} fechou${dateLabel ? ` em ${dateLabel}` : ""}`,
    capacity: (what: string) => `${what} passou a comportar menos pessoas ao mesmo tempo`,
    removed: (what: string) => `${what} saiu da agenda`,
    problemTitle: "O fechamento não terminou por inteiro",
    problemBody: (cause: string, count: number) =>
      `${cause}, mas o tratamento dos agendamentos parou antes do fim (${count} já foram para a fila de pendências). Confira a Agenda e, se preciso, repita o fechamento.`,
    one: "1 agendamento precisa de novo lugar",
    many: (n: number) => `${n} agendamentos precisam de novo lugar`,
    body: (cause: string) =>
      `${cause}. Nada foi cancelado nem avisado ao cliente: escolha outro recurso ou horário na fila de pendências da Agenda.`,
  },
  push: {
    actionTake: "Assumir",
    actionOpen: "Abrir",
    lang: "pt-BR",
  },
};

/** Contrato de todo idioma: mesma forma, mesmos parâmetros. */
export type NotificationDictionary = typeof ptBR;
