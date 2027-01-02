import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

/**
 * What the Copilot panel says about each tool: `doing` while it runs, `done` afterwards. A tool that
 * only creates a proposal says "Propor/Propôs": nothing happens until the person confirms the card.
 * The test compares the keys with the tool registry of the backend.
 */
export interface ToolLabel {
  doing: string;
  done: string;
}

const label = (doing: string, done: string): ToolLabel => ({ doing, done });

export const TOOL_LABELS: Readonly<Record<string, ToolLabel>> = defineCopy(() => ({
  // Reads
  getPipelineOverview: label(t`Consultando o funil`, t`Consultou o funil`),
  listLeads: label(t`Listando leads`, t`Listou leads`),
  getLeadDetail: label(t`Abrindo o lead`, t`Abriu o lead`),
  searchContacts: label(t`Buscando contatos`, t`Buscou contatos`),
  getDashboardStats: label(t`Calculando métricas`, t`Calculou métricas`),
  getTeamReport: label(t`Consultando os números da equipe`, t`Consultou os números da equipe`),
  listTeamMembers: label(t`Consultando a equipe`, t`Consultou a equipe`),
  listBoardsAndStages: label(t`Consultando pipelines`, t`Consultou pipelines`),
  listQuickReplies: label(t`Consultando respostas rápidas`, t`Consultou respostas rápidas`),
  listTasks: label(t`Listando tarefas`, t`Listou tarefas`),
  listMyOpenTasks: label(t`Listando suas tarefas`, t`Listou suas tarefas`),
  listCampaigns: label(t`Listando campanhas`, t`Listou campanhas`),
  getCampaignReport: label(t`Consultando o relatório da campanha`, t`Consultou o relatório da campanha`),
  previewCampaignAudience: label(t`Calculando o público da campanha`, t`Calculou o público da campanha`),
  listGroups: label(t`Listando grupos`, t`Listou grupos`),
  getGroupDetail: label(t`Abrindo o grupo`, t`Abriu o grupo`),
  listGroupPosts: label(t`Listando publicações em grupos`, t`Listou publicações em grupos`),
  getGroupPostHistory: label(t`Consultando o histórico da publicação`, t`Consultou o histórico da publicação`),
  getConversationHistory: label(t`Lendo a conversa`, t`Leu a conversa`),
  getAttendantConfig: label(t`Lendo o atendente`, t`Leu o atendente`),
  getAttendantSetupGuide: label(t`Consultando o guia do atendente`, t`Consultou o guia do atendente`),
  getAgendaDay: label(t`Consultando a agenda`, t`Consultou a agenda`),
  listAgendaPending: label(t`Consultando pendências da agenda`, t`Consultou pendências da agenda`),
  findFreeTimes: label(t`Buscando horários livres`, t`Buscou horários livres`),
  findAgendaGaps: label(t`Buscando buracos na agenda`, t`Buscou buracos na agenda`),

  // Direct writes
  createLead: label(t`Criando lead`, t`Criou lead`),
  updateLead: label(t`Atualizando o lead`, t`Atualizou o lead`),
  moveLead: label(t`Movendo o lead`, t`Moveu o lead`),
  assignLead: label(t`Atribuindo o lead`, t`Atribuiu o lead`),
  createContact: label(t`Criando contato`, t`Criou contato`),
  createTask: label(t`Criando tarefa`, t`Criou tarefa`),
  updateTask: label(t`Atualizando tarefa`, t`Atualizou tarefa`),
  completeTask: label(t`Concluindo tarefa`, t`Concluiu tarefa`),
  snoozeTask: label(t`Adiando tarefa`, t`Adiou tarefa`),
  createBoard: label(t`Criando pipeline`, t`Criou pipeline`),
  createFieldDefinition: label(t`Criando campo personalizado`, t`Criou campo personalizado`),
  createQuickReply: label(t`Criando resposta rápida`, t`Criou resposta rápida`),
  createCampaignDraft: label(t`Criando rascunho de campanha`, t`Criou rascunho de campanha`),
  pauseCampaign: label(t`Pausando a campanha`, t`Pausou a campanha`),
  resumeCampaign: label(t`Retomando a campanha`, t`Retomou a campanha`),
  launchCampaign: label(t`Conferindo o lançamento da campanha`, t`Orientou o lançamento da campanha`),
  getGroupSummary: label(t`Resumindo o grupo`, t`Resumiu o grupo`),
  createGroupPostDraft: label(t`Criando rascunho de publicação`, t`Criou rascunho de publicação`),
  pauseGroupPost: label(t`Pausando a publicação`, t`Pausou a publicação`),
  createLeadFromGroupMember: label(t`Criando lead a partir do grupo`, t`Criou lead a partir do grupo`),
  // Runs at once or creates a proposal, depending on the conversation.
  instructAttendant: label(t`Preparando instrução ao atendente`, t`Preparou instrução ao atendente`),
  regenerateAiReply: label(t`Pedindo nova resposta ao atendente`, t`Pediu nova resposta ao atendente`),
  acceptHandoff: label(t`Assumindo o repasse`, t`Assumiu o repasse`),
  withdrawProposal: label(t`Retirando proposta`, t`Retirou proposta`),

  // Two-phase: only a proposal
  deleteLead: label(t`Propondo excluir o lead`, t`Propôs excluir o lead`),
  moveLeadsBatch: label(t`Propondo mover vários leads`, t`Propôs mover vários leads`),
  cancelCampaign: label(t`Propondo cancelar a campanha`, t`Propôs cancelar a campanha`),
  sendGroupMessage: label(t`Propondo publicar no grupo`, t`Propôs publicar no grupo`),
  activateGroupPost: label(t`Propondo ativar a publicação`, t`Propôs ativar a publicação`),
  sendCustomerReply: label(t`Propondo uma resposta ao cliente`, t`Propôs uma resposta ao cliente`),
  updateAttendantPersona: label(t`Propondo ajuste no atendente`, t`Propôs ajuste no atendente`),
  updateAttendantKnowledge: label(
    t`Propondo ajuste no conhecimento do atendente`,
    t`Propôs ajuste no conhecimento do atendente`
  ),
  setAttendantMode: label(t`Propondo o modo do atendente`, t`Propôs o modo do atendente`),
  setAttendantHours: label(t`Propondo o horário do atendente`, t`Propôs o horário do atendente`),
  setHandoffRules: label(t`Propondo regras de repasse`, t`Propôs regras de repasse`),
  setFollowUpSettings: label(t`Propondo ajuste de follow-up`, t`Propôs ajuste de follow-up`),
  setAiFeatures: label(t`Propondo ajuste de áudio e imagens`, t`Propôs ajuste de áudio e imagens`),
  bookAppointment: label(t`Propondo marcar horário`, t`Propôs marcar horário`),
  rescheduleAppointment: label(t`Propondo remarcar horário`, t`Propôs remarcar horário`),
  cancelAppointment: label(t`Propondo cancelar horário`, t`Propôs cancelar horário`),
  approveAppointment: label(t`Propondo aprovar agendamento`, t`Propôs aprovar agendamento`),
  rejectAppointment: label(t`Propondo recusar agendamento`, t`Propôs recusar agendamento`),
  setAppointmentStatus: label(
    t`Propondo mudar a situação do agendamento`,
    t`Propôs mudar a situação do agendamento`
  ),
  undoAppointmentChange: label(t`Propondo desfazer a mudança`, t`Propôs desfazer a mudança`),
  closeResourceDay: label(t`Propondo fechar a agenda do dia`, t`Propôs fechar a agenda do dia`),
  reopenResourceDay: label(t`Propondo reabrir a agenda do dia`, t`Propôs reabrir a agenda do dia`),
  resolveAgendaConflict: label(t`Propondo resolver o conflito`, t`Propôs resolver o conflito`),
}));

/** Never the raw identifier: a tool without a label reads as a generic act. */
export function toolLabel(name: string): ToolLabel {
  if (Object.prototype.hasOwnProperty.call(TOOL_LABELS, name)) return TOOL_LABELS[name];
  return label(t`Executando uma ação`, t`Executou uma ação`);
}
