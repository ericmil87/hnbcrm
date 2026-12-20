import type { AiStateReasonCode } from "../../convex/lib/aiStateReasons";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

// Motivo (aiReplyQueue.error) → texto PT-BR amigável para o chip "IA em espera".
export const AI_STATE_REASON_LABELS: Record<AiStateReasonCode, string> = defineCopy(() => ({
  conversa_de_grupo: t`conversa de grupo (tratada pelo agente de grupo)`,
  contato_nao_cliente: t`contato não é cliente`,
  ia_desativada: t`IA desativada`,
  atendente_desativado: t`atendente desativado`,
  sem_atendente: t`sem atendente configurado`,
  ia_pausada: t`IA pausada nesta conversa`,
  handoff_pendente: t`aguardando atendimento humano (repasse)`,
  suspeita_de_bot: t`suspeita de robô/mensagem automática — aguardando verificação`,
  lead_de_humano: t`lead atribuído a um humano`,
  opt_out: t`contato optou por não falar com IA`,
  fora_do_horario: t`fora do horário de atendimento`,
  teto_conversa: t`limite de respostas da conversa atingido`,
  teto_hora: t`limite de respostas por hora atingido`,
  bridge_sem_aceite: t`canal não-oficial sem aceite de risco`,
  janela_24h: t`janela de 24h fechada`,
  outro_app_controla: t`outro app controla a conversa`,
  conversa_removida: t`conversa removida`,
  budget_mensal: t`limite mensal de conversas atingido — repasse aberto para a equipe`,
  teto_de_gastos: t`teto de gastos de IA do mês atingido — suspensa até o próximo mês`,
  plano_inativo: t`conta em modo leitura — a IA volta quando houver um plano ativo`,
  rascunho_ja_revisado: t`o rascunho já foi revisado por uma pessoa`,
  humano_respondeu: t`uma pessoa da equipe respondeu primeiro`,
  cliente_falou: t`o cliente escreveu enquanto a IA preparava a resposta`,
  lock_perdido: t`outra resposta da IA estava em andamento nesta conversa`,
  execucao_interrompida: t`a preparação da resposta foi interrompida por uma falha técnica`,
  sem_novidade: t`nada novo na conversa desde a última classificação`,
  franquia_esgotada: t`franquia de atendimentos da IA do mês esgotada — a IA não classifica até renovar ou ligar o excedente`,
  modo_so_classificar: t`a IA está em "Só classificar" e não responde nem deixa rascunho`,
  modo_alterado: t`o modo do atendente mudou durante a classificação`,
  agente_de_grupo_desativado: t`agente de grupo desativado`,
  canal_sem_grupos: t`este canal não suporta grupos`,
  canal_inativo: t`canal inativo`,
  grupos_desligados_no_numero: t`grupos desligados neste número`,
  grupos_sem_aceite: t`grupos sem o aceite de risco no número`,
  grupo_nao_monitorado: t`grupo não está sendo acompanhado`,
  fora_do_grupo: t`o número saiu do grupo`,
  ia_do_grupo_desligada: t`IA desligada neste grupo`,
  teto_dia: t`limite diário de respostas do grupo atingido`,
  sem_resposta: t`a IA decidiu não responder`,
  escopo_divergente: t`a configuração da sala mudou durante a resposta`,
  conversa_nao_e_grupo: t`conversa não é um grupo`,
  grupo_removido: t`grupo removido`,
  org_removida: t`organização removida`,
  canal_removido: t`canal removido`,
}));

export function aiStateReasonLabel(reason: string | null | undefined): string {
  if (!reason) return t`motivo desconhecido`;
  return (AI_STATE_REASON_LABELS as Record<string, string>)[reason] ?? reason;
}
