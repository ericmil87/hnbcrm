// Amostras de TODOS os e-mails (com as variantes que mudam o texto) para o guard `emailLocale.test.ts`.
// Dados fictícios. Só é importado por testes (não é função Convex).
import * as T from "../emailTemplates";
import * as A from "../authEmailTemplates";
import type { UiLocale } from "./uiLocale";

type R = { subject: string; html: string };

export function renderAllEmailSamples(locale?: UiLocale): Array<[name: string, result: R]> {
  const out: Array<[string, R]> = [];
  const add = (name: string, r: R) => out.push([name, r]);
  const base = "https://app.exemplo.test";
  const L = locale;

  add("invite", T.buildTemplate("invite", { memberName: "Ana Souza", orgName: "Clínica Aurora", email: "ana@exemplo.test", tempPassword: "Abc123xyz", loginUrl: `${base}/entrar` }, L));

  for (const origin of ["human", "ai_keyword", "ai_tool", "ai_failure", "bot_suspect", "ai_budget", undefined]) {
    add(`handoffRequested:${origin ?? "none"}`, T.buildTemplate("handoffRequested", { orgName: "Clínica Aurora", leadTitle: "Marina Costa +55 11 91234-5678", origin, fromMemberName: "Atendente IA", leadUrl: `${base}/app/repasses?handoff=abc` }, L));
  }
  add("handoffRequested:human-reason", T.buildTemplate("handoffRequested", { leadTitle: "Marina Costa", origin: "human", reason: "Cliente quer falar de prazo", fromIsHuman: true, fromMemberName: "Bruno Lima", leadUrl: `${base}/app/repasses?handoff=abc` }, L));
  add("handoffRequested:pending", T.buildTemplate("handoffRequested", { orgName: "Clínica Aurora", leadTitle: "Marina Costa", origin: "ai_failure", pendingLabel: "20+", fromMemberName: "Atendente IA", leadUrl: `${base}/app/repasses?handoff=abc` }, L));

  for (const status of ["aceito", "rejeitado"]) {
    add(`handoffResolved:${status}`, T.buildTemplate("handoffResolved", { leadTitle: "Marina Costa", status, resolvedByName: "Bruno Lima", leadUrl: `${base}/app/repasses` }, L));
  }

  add("taskOverdue", T.buildTemplate("taskOverdue", { taskTitle: "Enviar proposta", dueDate: "09/11/2026", leadTitle: "Marina Costa", taskUrl: `${base}/app/tarefas?task=t1` }, L));
  add("taskOverdue:min", T.buildTemplate("taskOverdue", { taskTitle: "Enviar proposta", dueDate: "09/11/2026", taskUrl: `${base}/app/tarefas?task=t1` }, L));
  add("taskOverdueSummary:more", T.buildTemplate("taskOverdueSummary", { count: 7, tasks: [{ title: "Enviar proposta", dueDate: "09/11/2026", taskUrl: `${base}/app/tarefas?task=t1` }, { title: "Ligar para o cliente", dueDate: "10/11/2026", taskUrl: `${base}/app/tarefas?task=t2` }], appUrl: base }, L));
  add("taskOverdueSummary:all", T.buildTemplate("taskOverdueSummary", { count: 2, tasks: [{ title: "Enviar proposta", dueDate: "09/11/2026", taskUrl: `${base}/app/tarefas?task=t1` }, { title: "Ligar para o cliente", dueDate: "10/11/2026", taskUrl: `${base}/app/tarefas?task=t2` }], appUrl: base }, L));
  add("taskAssigned", T.buildTemplate("taskAssigned", { taskTitle: "Enviar proposta", dueDate: "09/11/2026", assignedByName: "Bruno Lima", leadTitle: "Marina Costa", taskUrl: `${base}/app/tarefas?task=t1` }, L));
  add("taskAssigned:min", T.buildTemplate("taskAssigned", { taskTitle: "Enviar proposta", assignedByName: "Bruno Lima", taskUrl: `${base}/app/tarefas?task=t1` }, L));
  add("taskCommentMention", T.buildTemplate("taskCommentMention", { authorName: "Bruno Lima", taskTitle: "Enviar proposta", taskId: "t1", commentExcerpt: "Pode ver isso até amanhã?", appUrl: base }, L));
  add("taskCommentMention:min", T.buildTemplate("taskCommentMention", { authorName: "Bruno Lima", taskTitle: "Enviar proposta", taskUrl: `${base}/app/tarefas?task=t1` }, L));
  for (const minutesBefore of [30, 120, undefined]) {
    add(`taskDueSoon:${minutesBefore ?? "none"}`, T.buildTemplate("taskDueSoon", { taskTitle: "Enviar proposta", taskId: "t1", dueDate: "09/11/2026", minutesBefore, appUrl: base }, L));
  }
  add("leadAssigned", T.buildTemplate("leadAssigned", { leadTitle: "Marina Costa", value: "BRL 12.500", stage: "Proposta", contactName: "Marina Costa", assignedByName: "Bruno Lima", leadUrl: `${base}/app/leads?lead=l1` }, L));
  add("leadAssigned:min", T.buildTemplate("leadAssigned", { leadTitle: "Marina Costa", assignedByName: "Bruno Lima", leadUrl: `${base}/app/leads?lead=l1` }, L));
  for (const overdue of [0, 3]) {
    add(`dailyDigest:${overdue}`, T.buildTemplate("dailyDigest", { date: "11/11/2026", orgName: "Clínica Aurora", newLeadsCount: 7, completedTasksCount: 4, pendingHandoffsCount: 2, overdueTasksCount: overdue, appUrl: base }, L));
  }
  add("formSubmission", T.buildTemplate("formSubmission", { formName: "Contato do site", contactEmail: "ana@exemplo.test", contactName: "Ana Souza", leadUrl: `${base}/app/leads?lead=l1` }, L));
  add("formSubmission:min", T.buildTemplate("formSubmission", { formName: "Contato do site", leadUrl: `${base}/app/leads?lead=l1` }, L));
  add("formConfirmation:default", T.buildTemplate("formConfirmation", { formName: "Contato do site" }, L));
  add("formConfirmation:custom", T.buildTemplate("formConfirmation", { formName: "Contato do site", subject: "Recebemos", body: "Oi {Nome}, obrigado.", submittedData: { f1: "Ana", f2: "" }, fieldLabels: { f1: "Nome", f2: "Telefone" } }, L));

  for (const missedBehavior of ["skip", "send"]) {
    add(`groupPostPending:${missedBehavior}`, T.buildTemplate("groupPostPending", { postName: "Promoção de sexta", postId: "p1", groups: "Clientes VIP, Parceiros", scheduledFor: "13/11, 09:00", text: "Aproveite as ofertas da semana.", missedBehavior, appUrl: base }, L));
  }
  add("groupPostFailed", T.buildTemplate("groupPostFailed", { postName: "Promoção de sexta", postId: "p1", reason: "Canal sem conexão", appUrl: base }, L));

  for (const [level, mode] of [["warn", "warn"], ["reached", "block"], ["reached", "warn"]] as const) {
    add(`aiSpendAlert:${level}-${mode}`, T.buildTemplate("aiSpendAlert", { level, orgName: "Clínica Aurora", month: "2026-11", costBrl: "R$ 82,10", capBrl: "R$ 100,00", pct: 82.4, mode, appUrl: base }, L));
  }
  add("planAlert", T.buildTemplate("planAlert", { orgName: "Clínica Aurora", title: "Atendimentos com IA a 80% da cota do mês", body: "Em 2026-11 você já usou 80% da cota.", appUrl: base }, L));
  add("planAlert:nobody", T.buildTemplate("planAlert", { orgName: "Clínica Aurora", title: "Cota atingida", appUrl: base }, L));

  const billing = { orgName: "Clínica Aurora", title: "Cobrança a caminho", body: "Sua assinatura renova em 14/12/2026.", appUrl: base };
  for (const [type, extra] of [
    ["plan_charge_upcoming", { amountBrl: "R$ 497,00", dueDate: "14/12/2026", planLabel: "Profissional", paymentMethod: "card", nextChargeBrl: "R$ 497,00", nextChargeDate: "14/01/2027" }],
    ["plan_charge_upcoming", { amountBrl: "R$ 497,00", dueDate: "14/12/2026", planLabel: "Profissional", paymentMethod: "invoice" }],
    ["plan_payment_received", { amountBrl: "R$ 497,00", planLabel: "Profissional", nextChargeBrl: "R$ 497,00", nextChargeDate: "14/01/2027" }],
    ["plan_payment_overdue", { dueDate: "10/11/2026" }],
    ["trial_ending", {}],
  ] as const) {
    add(`billingNotices:${type}:${(extra as any).paymentMethod ?? "-"}`, T.buildTemplate("billingNotices", { ...billing, type, ...extra, unsubUrl: `${base}/notificacoes/desativar?t=x` }, L));
    add(`billingCritical:${type}:${(extra as any).paymentMethod ?? "-"}`, T.buildTemplate("billingCritical", { ...billing, type, ...extra }, L));
  }

  for (const state of ["logged_out", "temporarily_banned", "banned", "outdated", "disconnected", "outro"]) {
    add(`channelSessionLost:${state}`, T.buildTemplate("channelSessionLost", { orgName: "Clínica Aurora", channelName: "WhatsApp Loja", phoneDisplay: "••••8753", state, detail: "Sessão encerrada no aparelho." }, L));
  }
  add("channelSessionLost:expires", T.buildTemplate("channelSessionLost", { orgName: "Clínica Aurora", channelName: "WhatsApp Loja", state: "temporarily_banned", expiresAt: Date.UTC(2026, 10, 14, 17, 30), pausedCampaigns: 2, pausedGroupPosts: 1 }, L));
  add("channelSessionLost:paused-one", T.buildTemplate("channelSessionLost", { orgName: "Clínica Aurora", channelName: "WhatsApp Loja", state: "banned", pausedCampaigns: 1 }, L));
  for (const state of ["data_access_expiring", "revoked", "error"]) {
    add(`channelSessionLost:meta:${state}`, T.buildTemplate("channelSessionLost", { orgName: "Clínica Aurora", channelName: "Página Loja Aurora", state, detail: "Detalhe do provedor.", provider: "meta_messaging" }, L));
  }
  for (const kind of ["reply", "resolved"] as const) {
    add(`supportReply:${kind}`, T.buildTemplate("supportReply", { ticketNumber: 7, ticketId: "abc123", subject: "Erro ao conectar", orgName: "Clínica Aurora", kind, appUrl: base }, L));
  }
  add("supportReply:min", T.buildTemplate("supportReply", { ticketNumber: 7, appUrl: base }, L));

  add("auth:reset", A.buildPasswordResetTemplate({ code: "48291537", expiresMinutes: 15 }, L));
  add("auth:verification", A.buildEmailVerificationTemplate({ code: "482915", expiresMinutes: 10 }, L));
  add("auth:welcome", A.buildWelcomeTemplate({ memberName: "Ana Souza", orgName: "Clínica Aurora", appUrl: base }, L));
  add("auth:welcome:noname", A.buildWelcomeTemplate({ memberName: "ana@exemplo.test", orgName: "Clínica Aurora", appUrl: base }, L));
  add("auth:addedToOrg", A.buildAddedToOrgTemplate({ memberName: "Ana Souza", orgName: "Clínica Aurora", invitedByName: "Bruno Lima", appUrl: base }, L));
  add("auth:addedToOrg:pending", A.buildAddedToOrgTemplate({ memberName: "Ana Souza", orgName: "Clínica Aurora", pendingPasswordChange: true, appUrl: base }, L));
  return out;
}
