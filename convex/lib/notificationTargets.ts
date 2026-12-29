/**
 * Destino (rota dentro do app) de um aviso, por tipo. FONTE ÚNICA: o push
 * (`webPush.pushTargetPath`) e o clique do sino no front importam daqui.
 * Pura, sem ctx.
 */
import type { NotificationType } from "./notify";

export type NotificationTargetData = {
  conversationId?: string;
  handoffId?: string;
  taskId?: string;
  metaConnectionId?: string;
  /** `data` livre do aviso (só `metaConnectionId` é lido). */
  data?: Record<string, unknown>;
};

export function notificationTargetPath(type: NotificationType | string, d: NotificationTargetData): string {
  const conversation = d.conversationId ? `/app/entrada?conversation=${d.conversationId}` : null;
  switch (type) {
    case "handoff_requested":
      return d.handoffId ? `/app/repasses?handoff=${d.handoffId}` : (conversation ?? "/app/repasses");
    case "new_message":
    case "conversation_transferred":
    case "conversation_returned_to_ai":
    case "ai_draft_pending":
      return conversation ?? "/app/entrada";
    case "group_mention":
      return conversation ?? "/app/grupos";
    // Contatos fora do CRM: o resumo por número fica em Configurações › Números conectados.
    case "private_contact_removed":
      return "/app/configuracoes?secao=channels";
    case "channel_session_lost": {
      const isMeta = Boolean(d.metaConnectionId ?? d.data?.metaConnectionId);
      return `/app/configuracoes?secao=${isMeta ? "instagram" : "channels"}`;
    }
    // Agenda v2: outra pessoa mexeu no horário do profissional: abre o agendamento (`?appt=`); cancelado também abre (histórico).
    // Quando o horário saiu da agenda dele (cancelado, desfeito, passou para outro profissional) o agendamento pode não ser mais visível
    // para um `view_own`: o link vai para a Agenda no dia, sem `appt`.
    case "appointment_changed_by_other": {
      const gone = d.data?.change === "cancelled" || d.data?.change === "moved_out" || d.data?.change === "undone";
      const day = typeof d.data?.localDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.data.localDate) ? d.data.localDate : null;
      if (gone) return day ? `/app/calendario?data=${day}` : "/app/calendario";
      return typeof d.data?.appointmentId === "string" ? `/app/calendario?appt=${d.data.appointmentId}` : day ? `/app/calendario?data=${day}` : "/app/calendario";
    }
    case "appointment_no_outcome":
    case "appointment_conflict":
    case "appointment_pending_approval":
      return "/app/calendario?pendencias=1";
    // Agenda v2 (C1): abre a conversa de onde veio a confirmação.
    case "appointment_created":
    case "appointment_suggestion":
      return conversation ?? "/app/calendario?pendencias=1";
    // Agenda v2: a IA marcou sozinha; abre a conversa em que o cliente escolheu o horário. Sem conversa (profissional restrito
    // que não a vê: o aviso não leva o id), abre o agendamento na Agenda.
    case "appointment_ai_booked":
      return conversation ?? (typeof d.data?.appointmentId === "string" ? `/app/calendario?appt=${d.data.appointmentId}` : "/app/calendario?pendencias=1");
    // Suporte: abre o chamado (a tela do chamado lê `ticket`).
    case "support_reply": {
      const ticketId = d.data?.ticketId;
      return typeof ticketId === "string" && /^[a-z0-9]+$/i.test(ticketId)
        ? `/app/suporte?ticket=${ticketId}`
        : "/app/suporte";
    }
    // REST/MCP: o link da entidade é montado no servidor (`lib/approvalRequests.ts`), sempre dentro de /app/.
    case "approval_requested": {
      const path = d.data?.path;
      return typeof path === "string" && /^\/app\/[\w\-/?=&%.]*$/.test(path) ? path : "/app/painel";
    }
    // Catálogo: abre o item sinalizado (`?item=`); quem não o vê mais recebe a ficha "não disponível" da própria tela.
    case "catalog_flag": {
      const itemId = d.data?.itemId;
      return typeof itemId === "string" && itemId ? `/app/catalogo?item=${encodeURIComponent(itemId)}` : "/app/catalogo";
    }
    case "webhook_auto_disabled":
      return "/app/configuracoes?secao=webhooks";
    case "ai_followup_needs_human":
      return d.taskId ? `/app/tarefas?task=${d.taskId}` : (conversation ?? "/app/tarefas");
    default:
      return d.taskId ? `/app/tarefas?task=${d.taskId}` : (conversation ?? "/app/painel");
  }
}
