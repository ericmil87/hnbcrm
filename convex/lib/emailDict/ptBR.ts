/**
 * Textos dos e-mails transacionais em português (fonte da verdade). `es.ts` e `en.ts` são tipados contra
 * `EmailDictionary = typeof ptBR`: faltar uma frase, ou ter parâmetros diferentes, quebra o `tsc`.
 *
 * Convenção dos parâmetros:
 * - `subject*` recebem texto PURO (já passado por `line()`), porque o assunto não leva entidades HTML.
 * - Os demais recebem HTML JÁ ESCAPADO (e, quando o nome vem em destaque, já dentro do `<strong>`):
 *   o dicionário só ordena as palavras, nunca escapa nem estiliza. Escape e marcação ficam nos templates.
 * - Dado do usuário (nomes, notas, motivos digitados) nunca é traduzido: entra como parâmetro.
 *
 * O português é BYTE A BYTE o que os templates produziam antes (guard `emailLocale.test.ts`).
 */
export const ptBR = {
  /** `Intl` do idioma para datas/horas dentro do e-mail. */
  intl: "pt-BR",
  shell: {
    htmlLang: "pt-BR",
    tagline: "HNBCRM · Humanos e IAs no mesmo time",
    managePrefs: "Gerenciar preferências de e-mail",
  },
  common: {
    email: "E-mail",
    company: "Empresa",
    lead: "Lead",
    contact: "Contato",
    task: "Tarefa",
    dueDate: "Vencimento",
    stage: "Etapa",
    value: "Valor",
    reason: "Motivo",
    viewLead: "Ver lead",
    viewTask: "Ver tarefa",
    viewChannels: "Ver canais",
    openApp: "Abrir o HNBCRM",
    viewUsageAndBilling: "Ver uso e fatura",
  },
  invite: {
    subject: (org: string) => `Você foi convidado para ${org}`,
    preheader: (name: string, org: string) => `${name}, você foi convidado para ${org} no HNBCRM.`,
    title: (org: string) => `Bem-vindo ao ${org}`,
    intro: (name: string, org: string) => `Olá ${name}, você foi convidado para fazer parte da equipe ${org} no HNBCRM.`,
    credentials: "Use as credenciais abaixo para acessar o HNBCRM. Você deverá trocar a senha no primeiro acesso.",
    tempPassword: "Senha temporária",
    cta: "Acessar o HNBCRM",
  },
  handoffRequested: {
    subjectPending: (pending: string) => `Novo pedido de ajuda (${pending} pendentes)`,
    subject: (lead: string) => `Pedido de ajuda: ${lead}`,
    preheader: (org: string | undefined, lead: string) =>
      `${org ? org + ": " : ""}pedido de ajuda pendente para o lead "${lead}".`,
    title: "Pedido de ajuda",
    body: (who: string) => `${who} pediu ajuda: a conversa precisa de uma pessoa.`,
    origin: "Origem",
    hint: "Abra o HNBCRM para ver a conversa e assumir.",
    cta: "Ver pedido de ajuda",
    origins: {
      human: "Pedido de um colega",
      ai_keyword: "O cliente pediu para falar com uma pessoa",
      ai_tool: "A IA pediu ajuda da equipe",
      ai_failure: "Falha da IA",
      bot_suspect: "Suspeita de robô do outro lado",
      ai_budget: "Teto de gastos de IA atingido",
    } as Record<string, string>,
  },
  handoffResolved: {
    /** Nome do desfecho (`status` chega como `aceito`/`rejeitado`); outro valor sai como veio. */
    statuses: { aceito: "aceito", rejeitado: "rejeitado" } as Record<string, string>,
    subject: (status: string, lead: string) => `Pedido de ajuda ${status}: ${lead}`,
    preheader: (lead: string, status: string, by: string) => `Seu pedido de ajuda para "${lead}" foi ${status} por ${by}.`,
    title: "Pedido de ajuda resolvido",
    body: (lead: string, status: string, by: string) =>
      `Seu pedido de ajuda para o lead ${lead} foi ${status} por ${by}.`,
  },
  taskOverdue: {
    subject: (task: string) => `Tarefa atrasada: ${task}`,
    preheader: (task: string) => `A tarefa "${task}" está atrasada.`,
    title: "Tarefa atrasada",
    body: "Uma tarefa atribuída a você está atrasada e precisa de atenção.",
  },
  taskOverdueSummary: {
    subject: (count: number) => `${count} tarefas atrasadas`,
    preheader: (count: number) => `Você tem ${count} tarefas atrasadas.`,
    title: "Tarefas atrasadas",
    body: (count: number) => `${count} tarefas atribuídas a você estão atrasadas e precisam de atenção.`,
    due: (date: string) => `Vencimento: ${date}`,
    more: (n: number) => `E mais ${n}.`,
    cta: "Ver tarefas",
  },
  taskAssigned: {
    subject: (task: string) => `Nova tarefa atribuída: ${task}`,
    preheader: (by: string, task: string) => `${by} atribuiu a tarefa "${task}" a você.`,
    title: "Nova tarefa atribuída",
    body: (by: string) => `${by} atribuiu uma tarefa a você.`,
  },
  taskCommentMention: {
    subject: (author: string) => `${author} mencionou você em um comentário`,
    preheader: (author: string, task: string) => `${author} mencionou você em um comentário na tarefa "${task}".`,
    title: "Você foi mencionado",
    body: (author: string, task: string) => `${author} mencionou você em um comentário na tarefa ${task}.`,
  },
  taskDueSoon: {
    subject: (task: string) => `Tarefa vence em breve: ${task}`,
    preheader: (task: string, due: string) => `A tarefa "${task}" vence em ${due}.`,
    title: "Tarefa vencendo em breve",
    body: (task: string, lead: string | undefined) => `A tarefa ${task} vence em breve${lead ? ` (lembrete de ${lead} antes)` : ""}.`,
    hours: (n: number) => `${n} h`,
    minutes: (n: number) => `${n} min`,
  },
  leadAssigned: {
    subject: (lead: string) => `Lead atribuído: ${lead}`,
    preheader: (by: string, lead: string) => `${by} atribuiu o lead "${lead}" a você.`,
    title: "Lead atribuído",
    body: (by: string) => `${by} atribuiu um lead a você.`,
  },
  dailyDigest: {
    subject: (date: string) => `Resumo diário: ${date}`,
    preheader: (org: string, leads: number, tasks: number) => `Resumo de ${org}: ${leads} novos leads, ${tasks} tarefas concluídas.`,
    title: (date: string) => `Resumo diário: ${date}`,
    intro: (org: string) => `Aqui está o resumo das atividades de ontem em ${org}.`,
    newLeads: "Novos leads",
    completedTasks: "Tarefas concluídas",
    pendingHandoffs: "Pedidos de ajuda pendentes",
    overdueTasks: "Tarefas atrasadas",
  },
  formSubmission: {
    subject: (form: string) => `Nova submissão de formulário: ${form}`,
    preheader: (form: string) => `Uma nova submissão foi recebida no formulário "${form}".`,
    title: "Nova submissão de formulário",
    body: (form: string) => `Uma nova submissão foi recebida no formulário ${form}.`,
    form: "Formulário",
  },
  groupPostPending: {
    subject: (post: string) => `Aprovar publicação: ${post}`,
    preheader: (post: string, when: string) => `A IA escreveu a publicação "${post}" para ${when}.`,
    title: "Publicação esperando aprovação",
    body: (post: string, missed: string) => `A IA escreveu o texto da publicação ${post}. ${missed}`,
    missedSend: "Sem resposta até o horário, o texto vai ser publicado do jeito que está.",
    missedSkip: "Sem resposta até o horário, a publicação deste horário é pulada.",
    post: "Publicação",
    time: "Horário",
    groups: "Grupos",
    cta: "Revisar e aprovar",
  },
  groupPostFailed: {
    subject: (post: string) => `Publicação interrompida: ${post}`,
    preheader: (post: string, reason: string) => `A publicação "${post}" parou: ${reason}`,
    title: "Publicação interrompida",
    body: (post: string) => `A publicação ${post} não pôde continuar e foi pausada.`,
    post: "Publicação",
    cta: "Abrir publicação",
  },
  aiSpendAlert: {
    subjectReached: (month: string) => `Teto de gastos de IA atingido (${month})`,
    subjectWarn: (pct: number, month: string) => `Gasto de IA em ${pct}% do teto (${month})`,
    preheader: (org: string, pct: number, month: string) => `${org}: ${pct}% do teto mensal de IA em ${month}.`,
    titleReached: "Teto de gastos de IA atingido",
    titleWarn: "Gasto de IA perto do teto",
    intro: (org: string, pct: number) => `O gasto aproximado com IA de ${org} chegou a ${pct}% do teto definido para o mês.`,
    month: "Mês",
    spend: "Gasto aproximado",
    cap: "Teto mensal",
    consequenceWarn: "Nada muda por enquanto — é só um aviso para você acompanhar.",
    consequenceBlock:
      "O teto está no modo <strong>bloquear</strong>: a IA passa a deixar as respostas como rascunho para a equipe revisar (e abre um pedido de ajuda), e os demais recursos de IA ficam suspensos até o próximo mês.",
    consequenceNotify:
      "O teto está no modo <strong>avisar</strong>: a IA continua funcionando normalmente. Se quiser que ela pare ao atingir o teto, mude o modo para bloquear.",
    approx: "Valores aproximados: custo estimado em dólar convertido pela cotação configurada.",
    cta: "Ver uso e teto",
  },
  billing: {
    subject: (title: string, org: string) => `${title} (${org})`,
    plan: "Plano",
    amount: "Valor",
    dueDate: "Vencimento",
    chargeDate: "Data da cobrança",
    paymentMethod: "Forma de pagamento",
    nextCharge: "Próxima cobrança",
    methodCard: "Cartão (cobrança automática)",
    methodInvoice: "Fatura (Pix, boleto ou cartão)",
    manageSubscription: "Gerenciar assinatura",
    viewInvoice: "Ver fatura",
    unsubPrompt: "Não quer mais estes e-mails?",
    unsubLink: "Desativar",
    criticalFooter:
      "Este aviso protege a sua conta e não pode ser desativado. Para parar de recebê-lo, um administrador pode mudar o seu papel na equipe.",
  },
  channelSessionLost: {
    states: {
      logged_out: "Deslogado (o número foi desconectado no aparelho)",
      temporarily_banned: "Banimento temporário do WhatsApp",
      banned: "Número banido pelo WhatsApp",
      outdated: "Conexão por QR code desatualizada (o WhatsApp recusou o acesso)",
      disconnected: "Fora do ar",
    } as Record<string, string>,
    stateFallback: "Sem conexão",
    subject: (label: string) => `WhatsApp ${label} perdeu a conexão`,
    preheader: (org: string, channel: string) => `${org}: o WhatsApp "${channel}" perdeu a conexão.`,
    title: "WhatsApp desconectado",
    body: (label: string, org: string) => `O número de WhatsApp ${label} de ${org} não está enviando nem recebendo mensagens.`,
    channel: "Canal",
    status: "Situação",
    expires: "Libera em",
    paused: "Pausado",
    campaigns: (n: number) => `${n} campanha(s)`,
    groupPosts: (n: number) => `${n} publicação(ões) em grupo`,
    and: " e ",
    meta: {
      subjectRevoked: (name: string) => `A autorização de ${name} foi removida`,
      subjectExpiring: (name: string) => `Reconecte ${name} para manter o acesso`,
      subjectOther: (name: string) => `${name} precisa ser reconectada`,
      preheaderExpiring: (org: string, name: string) => `${org}: reconecte — ${name}.`,
      preheaderOther: (org: string, name: string) => `${org}: a conexão precisa ser refeita — ${name}.`,
      titleExpiring: "Reconecte para manter o acesso",
      titleRevoked: "Autorização removida",
      titleOther: "Conta precisa ser reconectada",
      bodyExpiring: (name: string, org: string) =>
        `O acesso de ${name} às mensagens de ${org} está perto de expirar. Reconecte a conta para continuar sem interrupção.`,
      bodyOther: (name: string, org: string) =>
        `A conta ${name} de ${org} precisa ser reconectada. Enquanto isso, não é possível enviar mensagens por ela.`,
    },
  },
  supportReply: {
    subjectResolved: (ref: string) => `Chamado ${ref} resolvido`,
    subjectReply: (ref: string) => `Resposta do suporte no chamado ${ref}`,
    preheaderResolved: (ref: string) => `O suporte marcou o chamado ${ref} como resolvido.`,
    preheaderReply: (ref: string) => `O suporte respondeu o chamado ${ref}.`,
    titleResolved: "Chamado resolvido",
    titleReply: "O suporte respondeu",
    bodyResolved: (ref: string) =>
      `O suporte do HNBCRM marcou o seu chamado ${ref} como resolvido. Se ainda precisar de ajuda, responda pelo app.`,
    bodyReply: (ref: string) => `Há uma resposta nova do suporte do HNBCRM no seu chamado ${ref}.`,
    subject: "Assunto",
    cta: "Ver chamado",
  },
  auth: {
    reset: {
      subject: "Código para redefinir sua senha",
      preheader: (code: string) => `Seu código de redefinição de senha é ${code}.`,
      title: "Redefinir senha",
      intro: "Recebemos um pedido para redefinir a senha da sua conta no HNBCRM. Use o código abaixo na tela de redefinição.",
      expires: (minutes: number) => `Esse código expira em ${minutes} minutos.`,
      ignore: "Se você não pediu essa redefinição, pode ignorar este e-mail. Sua senha continua a mesma.",
    },
    verification: {
      subject: "Seu código de confirmação do HNBCRM",
      preheader: (code: string) => `Seu código de confirmação é ${code}.`,
      title: "Confirme seu e-mail",
      intro: "Use o código abaixo no HNBCRM para confirmar o seu e-mail e liberar o envio de materiais.",
      expires: (minutes: number) => `Esse código expira em ${minutes} minutos.`,
      ignore: "Se você não pediu este código, pode ignorar este e-mail.",
    },
    welcome: {
      subject: (firstName: string | undefined) => (firstName ? `Bem-vindo ao HNBCRM, ${firstName}` : "Bem-vindo ao HNBCRM"),
      preheader: (firstName: string | undefined, org: string) =>
        `${firstName ? firstName + ", s" : "S"}ua organização ${org} já está pronta no HNBCRM.`,
      title: (firstName: string | undefined) => (firstName ? `Bem-vindo(a) ao HNBCRM, ${firstName}` : "Bem-vindo(a) ao HNBCRM"),
      intro: (org: string) => `Sua organização ${org} já está pronta. Aqui vão os primeiros passos:`,
      stepStart: (link: (text: string) => string) => `${link("Conte sobre o seu negócio")} para o Copiloto montar a operação`,
      stepSimulator: "Teste a sua IA no simulador antes de conectar um número",
      stepConnect: "Conecte o WhatsApp e convide a equipe",
    },
    addedToOrg: {
      subject: (org: string) => `Você foi adicionado(a) à organização ${org} no HNBCRM`,
      preheader: (name: string, org: string) => `${name}, você agora faz parte de ${org} no HNBCRM.`,
      title: (name: string) => `Olá, ${name}`,
      body: (org: string, by: string | undefined) => `Você foi adicionado(a)${by ? ` por ${by}` : ""} à organização ${org} no HNBCRM.`,
      pendingPassword:
        'Entre com o seu e-mail e a senha temporária que você recebeu no primeiro convite (ou use "Esqueci a senha" na tela de entrada). Você vai criar uma senha nova no primeiro acesso e depois escolher a organização no seletor.',
      samePassword: "Entre com o mesmo e-mail e a mesma senha de sempre e escolha a organização no seletor.",
    },
  },
};

export type EmailDictionary = typeof ptBR;
