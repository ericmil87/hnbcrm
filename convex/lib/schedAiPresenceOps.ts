/**
 * Simulação de 11/12 (presença, 3 de 3): a tool `askPresenceConfirmation` do Atendente. Resposta VAGA ao lembrete com pedido de confirmação
 * ("acho que vou, anota aí") fazia a IA perguntar com as próprias palavras; o "sim" seguinte já não vinha logo depois do lembrete, o
 * recebimento não confirmava e a IA abria repasse. Agora a pergunta é do SERVIDOR (`presenceAskText`, mesma frase final do lembrete), sai no
 * lugar do texto do modelo no commit com a marca `schedPresenceAsk` (agendamento + início), e o recebimento aceita o "sim" a ela pelas
 * MESMAS regras do "sim" ao lembrete (`planPresenceConfirm`). A tool não grava nada.
 *
 * Só vale (reconferido aqui, no ato): módulo e IA na agenda (`loadSchedAiAccess`), `reminders.confirmByReply` efetivo, conversa 1:1, a
 * ÚLTIMA saída visível da conversa é o lembrete com a pergunta e depois dele só falas do cliente, conversa parada quando o lembrete saiu,
 * sem cancelamento pendente vivo, agendamento do lembrete ainda `scheduled`, de uma pessoa, do mesmo contato, sem `needsAttention`, futuro.
 */
import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { accessError, loadSchedAiAccess, outcome, type SchedToolOutcome } from "./schedAiOps";
import { toolError } from "./schedAttendantTools";
import { presenceAskText } from "./schedReminder";
import { presenceAskTarget } from "./schedReminderOps";

type ToolArgs = { organizationId: Id<"organizations">; agentMemberId: Id<"teamMembers">; conversationId: Id<"conversations">; argsJson: string };

export async function askPresenceConfirmationCore(ctx: MutationCtx, args: ToolArgs): Promise<SchedToolOutcome> {
  const now = Date.now();
  const access = await loadSchedAiAccess(ctx, { ...args, need: "consult" });
  if (!access.ok) return accessError(access.reason);
  if (!access.settings.reminders.confirmByReply) {
    return outcome(toolError("ferramenta_indisponivel", "A confirmação de presença por resposta não está ligada. Responda normalmente, sem dizer que a presença foi confirmada."));
  }
  const target = await presenceAskTarget(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, now });
  if (!target.ok) {
    if (target.reason === "already_confirmed") {
      return outcome(toolError("presenca_ja_confirmada", "A presença neste horário já está confirmada (veja horarios_do_cliente). Diga isso ao cliente, sem perguntar de novo."));
    }
    return outcome(
      toolError(
        "sem_lembrete_para_confirmar",
        "Não há lembrete com pedido de confirmação respondido agora nesta conversa (ou o horário mudou). Não pergunte presença: responda ao que o cliente disse e NUNCA diga que a presença foi confirmada."
      )
    );
  }
  const appt = target.appointment;
  const text = presenceAskText({ serviceName: appt.serviceName, startTime: appt.startTime, now, tz: access.tz });
  return outcome(
    {
      status: "perguntar_ao_cliente",
      resultado: "Nada foi registrado ainda.",
      proximo_passo: `O sistema envia ao cliente, no lugar da sua resposta desta rodada, a pergunta: "${text}" Encerre a rodada com uma resposta curta (ela será substituída). Se ele responder "sim", o sistema confirma a presença sozinho. NÃO diga que a presença foi confirmada.`,
    },
    { presenceAsk: { appointmentId: appt._id, startTime: appt.startTime, text } }
  );
}
