import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { errorResult, successResult } from "../utils.js";

export function registerNotificationTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_get_notification_preferences",
    "Get the current agent's notification preferences. Returns every flag (invite, handoffs, tasks, AI drafts, campaigns and WhatsApp groups) with its value (true = enabled, opt-out model) plus preset ('all' | 'mine' | 'none', falls back to the organization default), channels (explicit per-channel overrides: email/telegram/push -> flag -> boolean), pausedUntil (ms timestamp or null) and quietHours. Model: the flags control the EXTERNAL channels (e-mail, Telegram, push); the in-app bell always registers actionable notifications (tasks, handoffs, messages, mentions, drafts, lead assigned, channel lost) regardless of flags. Pause and quiet hours hold external channels only.",
    {},
    { title: "Get notification preferences", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async () => {
      try {
        const result = await client.get("/api/v1/notifications/preferences");
        return successResult(result);
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_update_notification_preferences",
    "Update notification preferences (e.g., disable dailyDigest). Only provided fields are changed; omitted fields remain unchanged. The flags control the EXTERNAL channels (e-mail, Telegram, push) for that type; turning a flag off never hides actionable notifications from the in-app bell. Preset, per-channel overrides, pause and quiet hours are changed in the app, not here.",
    {
      // Conta e equipe
      invite: z.boolean().optional().describe("Convite para entrar na organização"),
      leadAssigned: z.boolean().optional().describe("Um lead foi atribuído a você"),
      newMessage: z.boolean().optional().describe("Mensagem nova numa conversa sua"),
      dailyDigest: z.boolean().optional().describe("Resumo diário da operação"),
      // Repasses IA <-> humano
      handoffRequested: z.boolean().optional().describe("Repasse da IA para um humano foi solicitado"),
      handoffResolved: z.boolean().optional().describe("Repasse foi aceito ou rejeitado"),
      // Tarefas
      taskAssigned: z.boolean().optional().describe("Tarefa atribuída a você"),
      taskOverdue: z.boolean().optional().describe("Tarefa venceu sem ser concluída"),
      taskDueSoon: z.boolean().optional().describe("Tarefa perto do prazo (lembrete antecipado)"),
      taskCommentMention: z.boolean().optional().describe("Você foi mencionado num comentário de tarefa"),
      // Atendente IA
      aiDraftPending: z
        .boolean()
        .optional()
        .describe("Rascunho do atendente IA aguardando revisão no inbox (modo sugestão)"),
      // Campanhas de WhatsApp
      campaignCompleted: z.boolean().optional().describe("Campanha de WhatsApp terminou de enviar"),
      campaignPaused: z
        .boolean()
        .optional()
        .describe("Campanha pausada automaticamente (kill switch, canal congelado ou teto atingido)"),
      // Grupos de WhatsApp
      groupJoined: z.boolean().optional().describe("O número do CRM entrou num grupo de WhatsApp"),
      groupMention: z
        .boolean()
        .optional()
        .describe("Menção ao número do CRM num grupo, ou palavra-chave de alerta detectada na sala"),
      groupPostPending: z
        .boolean()
        .optional()
        .describe("Publicação programada em grupo aguardando aprovação antes de sair"),
      groupPostFailed: z
        .boolean()
        .optional()
        .describe("Publicação programada em grupo falhou ou foi pausada"),
      groupOpportunity: z
        .boolean()
        .optional()
        .describe("Radar de oportunidade da IA identificou um possível lead numa conversa de grupo"),
      groupDigest: z.boolean().optional().describe("Resumo diário das conversas dos grupos acompanhados"),
      // Atendente IA, conversas e canais
      aiFollowupNeedsHuman: z.boolean().optional().describe("Follow-up da IA não conseguiu seguir e precisa de um humano"),
      conversationTransferred: z.boolean().optional().describe("Uma conversa foi transferida para você"),
      channelSessionLost: z.boolean().optional().describe("Um número de WhatsApp perdeu a sessão (desconectou)"),
      aiSpendAlert: z.boolean().optional().describe("Gasto com IA atingiu um limite de alerta"),
      // Plano e cobrança
      planAlert: z.boolean().optional().describe("Uso perto ou acima de um limite do plano"),
      billingNotices: z.boolean().optional().describe("Avisos de cobrança (faturas, pagamento)"),
      // Agenda
      agendaConflict: z.boolean().optional().describe("Conflito na agenda que precisa ser resolvido"),
      agendaActivity: z.boolean().optional().describe("Agendamento criado ou sem desfecho registrado"),
      agendaApproval: z.boolean().optional().describe("Agendamento aguardando aprovação"),
      agendaAiBooked: z.boolean().optional().describe("A IA marcou um agendamento"),
      agendaChanged: z.boolean().optional().describe("Um agendamento foi remarcado ou cancelado"),
      catalogFlag: z.boolean().optional().describe("Um item do catálogo sob sua responsabilidade foi sinalizado"),
    },
    { title: "Update notification preferences", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.put("/api/v1/notifications/preferences", args);
        return successResult(result);
      } catch (e) {
        return errorResult(e);
      }
    },
  );
}
