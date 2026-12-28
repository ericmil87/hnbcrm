/**
 * Estado atual das propostas do Copiloto (`pendingActions`) no histórico que vai
 * ao modelo. Puro: a leitura por id fica em `copilot.internalGetThreadForRun`, a
 * troca em `copilotTurn.toChatHistory`.
 *
 * Confirmar, cancelar ou vencer não escreve na conversa. Sem a troca, o modelo
 * relê o `confirmacao_necessaria` da criação e chama de pendente o que já foi
 * aplicado.
 */
import type { Doc } from "../_generated/dataModel";
import { localParts } from "./executiveReport";

export type ProposalState = Pick<Doc<"pendingActions">, "tool" | "status" | "expiresAt" | "executedAt">;

/**
 * Nome de cada proposta para o modelo. Texto fixo do servidor, nunca a prévia,
 * que pode trazer texto de terceiros. Ferramenta nova em duas fases entra aqui
 * (paridade em `copilotProposalState.test.ts`).
 */
export const PROPOSAL_LABELS: ReadonlyMap<string, string> = new Map([
  ["deleteLead", "exclusão de lead"],
  ["cancelCampaign", "cancelamento de campanha"],
  ["sendGroupMessage", "mensagem para grupo"],
  ["activateGroupPost", "ativação de publicação em grupo"],
  ["sendCustomerReply", "resposta ao cliente"],
  ["instructAttendant", "instrução ao Atendente"],
  ["acceptHandoff", "assumir a conversa de um repasse"],
  ["regenerateAiReply", "novo rascunho de resposta do Atendente"],
  ["updateAttendantPersona", "mudança na persona do Atendente"],
  // Acréscimo ou troca total: o rótulo é por ferramenta e não pode afirmar qual dos dois.
  ["updateAttendantKnowledge", "mudança no conhecimento do Atendente"],
  ["setAttendantMode", "mudança no modo do Atendente"],
  ["setAttendantHours", "mudança no horário do Atendente"],
  ["setHandoffRules", "mudança nas regras de repasse"],
  ["setFollowUpSettings", "mudança no follow-up do Atendente"],
  ["setAiFeatures", "mudança nos recursos de áudio e imagem da IA"],
  ["bookAppointment", "marcação de horário"],
  ["rescheduleAppointment", "remarcação de horário"],
  ["cancelAppointment", "cancelamento de horário"],
  ["approveAppointment", "aprovação de agendamento"],
  ["rejectAppointment", "recusa de agendamento"],
  ["setAppointmentStatus", "mudança na situação de um agendamento"],
  ["undoAppointmentChange", "desfazer a última mudança de um agendamento"],
  ["closeResourceDay", "fechamento da agenda em um dia"],
  ["reopenResourceDay", "reabertura da agenda em um dia"],
  ["resolveAgendaConflict", "solução de conflito da agenda"],
]);

export const proposalLabel = (tool: string | undefined): string => PROPOSAL_LABELS.get(tool ?? "") ?? "ação proposta";

const pad = (n: number) => String(n).padStart(2, "0");

/** "19:15" no fuso dado (já validado por `safeTimezone`). */
export function clockLabel(at: number, timezone: string): string {
  const p = localParts(at, timezone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** "03/12/2026 19:15" no fuso dado (já validado por `safeTimezone`). */
export function dateTimeLabel(at: number, timezone: string): string {
  const p = localParts(at, timezone);
  return `${pad(p.d)}/${pad(p.m)}/${p.y} ${clockLabel(at, timezone)}`;
}

/** O `pendingActionId` de um resultado de ferramenta gravado, se ele for a criação de uma proposta. */
export function proposalIdOf(toolContent: string): string | null {
  let result: { status?: unknown; pendingActionId?: unknown } | null;
  try {
    // O JSON é o miolo do envelope de `wrapUntrustedJson`.
    result = JSON.parse(toolContent.slice(toolContent.indexOf("{"), toolContent.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
  return result?.status === "confirmacao_necessaria" && typeof result.pendingActionId === "string" ? result.pendingActionId : null;
}

/**
 * O que o modelo lê no lugar do resultado antigo. `state` ausente = proposta
 * apagada ou que não é desta pessoa nesta conversa; os dois casos dão o mesmo
 * texto. `historyTool` é a ferramenta que o histórico diz ter sido chamada.
 */
export function proposalResult(
  state: ProposalState | undefined,
  historyTool: string | undefined,
  now: number,
  timezone: string
): { status: string; proposta: string; situacao: string } {
  const proposta = proposalLabel(state?.tool ?? historyTool);
  if (!state) return { status: "nao_existe_mais", proposta, situacao: "a proposta não existe mais; não há cartão para confirmar" };
  if (state.status === "executed") {
    const when = state.executedAt === undefined ? "" : ` em ${dateTimeLabel(state.executedAt, timezone)}`;
    return { status: "aplicada", proposta, situacao: `aplicada${when}` };
  }
  // Sem "pela pessoa": marcar o contato como "não é cliente" também cancela propostas.
  if (state.status === "canceled") {
    return { status: "cancelada", proposta, situacao: "cancelada antes de ser confirmada; nada mudou" };
  }
  // `pending` com a validade passada: o job que grava `expired` ainda não rodou.
  if (state.status === "expired" || state.expiresAt <= now) {
    const when = dateTimeLabel(state.expiresAt, timezone);
    return { status: "vencida", proposta, situacao: `venceu em ${when} sem ser confirmada; nada mudou` };
  }
  return {
    status: "aguardando_confirmacao",
    proposta,
    situacao: `aguardando a confirmação da pessoa no cartão; vale até ${clockLabel(state.expiresAt, timezone)}`,
  };
}
