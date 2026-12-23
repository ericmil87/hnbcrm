/**
 * Lógica pura da tela de preferências de aviso (C2): linhas da matriz, pausa e
 * horário de silêncio. A fonte de flags/grupos é o backend (`PREFERENCE_FLAG`,
 * `NOTIFICATION_TYPE_GROUP`); aqui só rótulos e arranjo.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { formatDateTime, formatTime } from "./format";
import { MANDATORY_FLAGS, NON_PERSONAL_FLAGS, PREFERENCE_FLAG, PUSH_PREFERENCE_FLAGS } from "../../convex/lib/notificationPolicy";
import {
  NOTIFICATION_GROUPS,
  NOTIFICATION_TYPE_GROUP,
  type NotificationGroup,
} from "../../convex/lib/notificationGroups";

export type MatrixChannel = "email" | "telegram" | "push";

export interface FlagRow {
  flag: string;
  label: string;
  desc: string;
  group: NotificationGroup;
  /** Canais externos que fazem sentido para o tipo (o resumo diário só sai por e-mail). */
  channels: readonly MatrixChannel[];
  /** O tipo aparece no sino? (o resumo diário só sai por e-mail). */
  bell: boolean;
  /** Obrigatório (`MANDATORY_FLAGS`): sino e e-mail ficam sempre ligados ("Sempre ligado"); Telegram e push seguem editáveis. */
  locked: boolean;
}

const ALL_CHANNELS: readonly MatrixChannel[] = ["email", "telegram", "push"];

/**
 * Flags com template de e-mail em `buildTemplate` (convex/emailTemplates.ts). Os demais
 * não têm e-mail: a coluna mostra "—". O teste confere a paridade com o arquivo do backend.
 */
export const EMAIL_FLAGS: ReadonlySet<string> = new Set([
  "handoffRequested",
  "handoffResolved",
  "taskOverdue",
  "taskAssigned",
  "taskCommentMention",
  "taskDueSoon",
  "leadAssigned",
  "dailyDigest",
  "groupPostPending",
  "groupPostFailed",
  "aiSpendAlert",
  "planAlert",
  "billingNotices",
  "billingCritical",
  "channelSessionLost",
  "supportReply",
]);

export const FLAG_COPY: Record<
  string,
  { label: string; desc: string; channels?: readonly MatrixChannel[]; bell?: false }
> = defineCopy(() => ({
  handoffRequested: { label: t`Pedido de ajuda da IA`, desc: t`Quando a IA pede ajuda para você ou para a equipe` },
  handoffResolved: { label: t`Pedido de ajuda resolvido`, desc: t`Quando um pedido de ajuda é assumido ou devolvido à IA` },
  aiDraftPending: { label: t`Resposta sugerida para revisar`, desc: t`Quando a IA deixa uma resposta para você revisar em um lead seu` },
  aiFollowupNeedsHuman: { label: t`Follow-up da IA precisa de você`, desc: t`Quando a IA não consegue executar sozinha um follow-up que ela agendou` },
  conversationTransferred: { label: t`Conversa transferida para você`, desc: t`Quando uma conversa é transferida para você ou para o seu departamento` },
  newMessage: { label: t`Novas mensagens nas conversas que eu atendo`, desc: t`Agrupadas, quando a IA não está no comando` },
  leadAssigned: { label: t`Lead atribuído`, desc: t`Quando um lead é atribuído a você` },
  taskAssigned: { label: t`Tarefa atribuída`, desc: t`Quando uma tarefa é atribuída a você` },
  taskCommentMention: { label: t`Menção em comentário de tarefa`, desc: t`Quando alguém te menciona em um comentário` },
  taskDueSoon: { label: t`Tarefa vence em breve`, desc: t`Lembrete antes do vencimento de uma tarefa sua` },
  taskOverdue: { label: t`Tarefa atrasada`, desc: t`Quando uma tarefa atribuída a você está atrasada` },
  groupJoined: { label: t`Entrou em um grupo`, desc: t`Quando o número do WhatsApp passa a fazer parte de um grupo novo` },
  groupMention: { label: t`Menção em grupo`, desc: t`Quando alguém menciona o número da empresa em um grupo acompanhado` },
  groupPostPending: { label: t`Publicação aguardando aprovação`, desc: t`Quando o texto de uma publicação programada precisa da sua aprovação` },
  groupPostFailed: { label: t`Falha em publicação programada`, desc: t`Quando uma publicação programada não consegue enviar` },
  groupOpportunity: { label: t`Oportunidade detectada em grupo`, desc: t`Quando a IA vê uma possível oportunidade de negócio em um grupo` },
  groupDigest: { label: t`Resumo do grupo`, desc: t`Resumo do que aconteceu nos grupos acompanhados` },
  campaignCompleted: { label: t`Campanha concluída`, desc: t`Quando uma campanha de WhatsApp termina de enviar` },
  campaignPaused: { label: t`Campanha pausada por segurança`, desc: t`Quando um limite ou sinal de risco pausa uma campanha` },
  channelSessionLost: { label: t`Canal desconectado`, desc: t`Quando um canal conectado perde a conexão` },
  aiSpendAlert: { label: t`Gasto de IA do mês`, desc: t`Para administradores: perto do teto mensal ou ao atingi-lo` },
  agendaConflict: { label: t`Conflito na agenda`, desc: t`Quando um agendamento fica sem sala ou profissional (fechamento ou remoção)` },
  agendaActivity: { label: t`Agenda: atendimentos sem desfecho`, desc: t`Resumo diário, para quem gerencia a agenda, dos atendimentos do dia anterior que ainda não foram concluídos, cancelados ou marcados como falta` },
  agendaApproval: { label: t`Agenda: horários para aprovar`, desc: t`Quando a IA registra um horário para você aprovar, ou quando o sistema percebe uma confirmação de horário na conversa e pede um toque para marcar` },
  agendaAiBooked: { label: t`Agenda: o que a IA fez sozinha na agenda`, desc: t`Quando a IA marca, remarca ou cancela um horário sem passar pela equipe (cancelar só depois que o cliente confirma na conversa): vai ao profissional do horário e a quem pode editar a agenda` },
  agendaChanged: { label: t`Agenda: mudanças nos meus horários`, desc: t`Quando outra pessoa (colega, Copiloto, API ou a IA) marca, remarca ou cancela um horário em que você é o profissional` },
  planAlert: { label: t`Avisos de uso do plano`, desc: t`Para administradores: franquia de atendimentos e envios, teto do excedente e fim do teste` },
  billingNotices: { label: t`Cobrança e recibos`, desc: t`Para administradores: cobrança a caminho, pagamento confirmado e confirmações de troca de plano` },
  billingCritical: { label: t`Falha de pagamento e cancelamento`, desc: t`Para administradores: cartão recusado, fatura vencida, modo leitura, cancelamento e reembolso` },
  supportReply: { label: t`Resposta do suporte`, desc: t`Quando o suporte responde ou resolve um chamado que você abriu` },
  webhookDisabled: { label: t`Webhook desativado`, desc: t`Para administradores: quando um webhook é desativado sozinho depois de falhas seguidas` },
  catalogFlag: { label: t`Item do catálogo sinalizado`, desc: t`Quando alguém avisa que há algo errado em um item sob sua responsabilidade` },
  dailyDigest: { label: t`Resumo diário`, desc: t`Resumo das atividades do dia anterior, às 08:00`, channels: ["email"], bell: false },
}));

/** Rótulo do canal na matriz. */
export const CHANNEL_LABEL: Record<MatrixChannel, string> = defineCopy(() => ({ email: t`E-mail`, telegram: "Telegram", push: t`No aparelho` }));

/** Prazo do e-mail de reserva (aviso sem leitura); texto fixo sob a matriz. */
export const emailFallbackNote = () => t`E-mail de pedido de ajuda e menção sai se o aviso continuar sem leitura por 10 min; de tarefas, 30 min.`;

/** Frase de pausa/silêncio: o pedido de ajuda urgente fura quando o bypass está ligado. */
export function pauseScopeText(pushEnabled: boolean, urgentBypass: boolean): string {
  const canais = externalChannelsText(pushEnabled);
  return urgentBypass
    ? t`nada sai por ${canais}, exceto pedido de ajuda urgente; tudo fica registrado no sino.`
    : t`nada sai por ${canais}; tudo fica registrado no sino.`;
}

/** Todas as linhas da matriz, agrupadas na ordem de `NOTIFICATION_GROUPS`. */
export function buildMatrixGroups({ catalog = true }: { catalog?: boolean } = {}): { group: NotificationGroup; rows: FlagRow[] }[] {
  const byGroup = new Map<NotificationGroup, FlagRow[]>(NOTIFICATION_GROUPS.map((g) => [g, []]));
  const seen = new Set<string>();
  const add = (flag: string, group: NotificationGroup) => {
    // Módulo desligado: a tela não ganha linha nova.
    if (seen.has(flag) || (flag === "catalogFlag" && !catalog)) return;
    seen.add(flag);
    const copy = FLAG_COPY[flag];
    byGroup.get(group)?.push({
      flag,
      label: copy?.label ?? flag,
      desc: copy?.desc ?? "",
      group,
      bell: copy?.bell !== false,
      locked: MANDATORY_FLAGS.has(flag),
      channels: (copy?.channels ?? ALL_CHANNELS).filter(
        (c) => (c !== "email" || EMAIL_FLAGS.has(flag)) && (c !== "push" || PUSH_PREFERENCE_FLAGS.includes(flag)),
      ),
    });
  };
  for (const [type, flag] of Object.entries(PREFERENCE_FLAG)) {
    add(flag, NOTIFICATION_TYPE_GROUP[type] ?? "sistema");
  }
  add("dailyDigest", "sistema");
  return NOTIFICATION_GROUPS.map((group) => ({ group, rows: byGroup.get(group) ?? [] })).filter(
    (g) => g.rows.length > 0,
  );
}

export const PRESET_OPTIONS = defineCopy(() => ([
  { value: "all", label: t`Tudo`, hint: t`Avisa de tudo que acontece, nos canais que você deixar ligados.` },
  {
    value: "mine",
    label: t`Só o que é comigo`,
    hint: t`Pedidos e itens seus. Avisos gerais de campanhas, grupos e gastos ficam só no sino.`,
  },
  { value: "none", label: t`Nada (só o sino)`, hint: t`Nenhum aviso por '{canais}'. Tudo continua no sino.` },
] as const));

/** Dica do atalho; o canal "avisos no aparelho" só é citado quando o deployment tem push. */
export function presetHint(value: string, pushEnabled: boolean): string | undefined {
  const hint = PRESET_OPTIONS.find((o) => o.value === value)?.hint;
  return hint?.replace("{canais}", externalChannelsText(pushEnabled));
}

/** "Pausado até 14:00" (hoje), "até amanhã 08:00" ou "até 12/11 08:00". Usa o fuso do aparelho. */
export function pausedUntilLabel(pausedUntil: number, now: number): string {
  const until = new Date(pausedUntil);
  const today = new Date(now);
  const hhmm = formatTime(pausedUntil);
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((dayStart(until) - dayStart(today)) / 86_400_000);
  if (diffDays === 0) return t`Pausado até ${hhmm}`;
  if (diffDays === 1) return t`Pausado até amanhã ${hhmm}`;
  const quando = formatDateTime(pausedUntil);
  return t`Pausado até ${quando}`;
}

export function isPaused(pausedUntil: number | null | undefined, now: number): pausedUntil is number {
  return typeof pausedUntil === "number" && pausedUntil > now;
}

export const PAUSE_OPTIONS = defineCopy(() => ([
  { mode: "1h", label: t`Por 1 hora` },
  { mode: "4h", label: t`Por 4 horas` },
  { mode: "tomorrow", label: t`Até amanhã 8 h` },
] as const));

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Mesma regra do servidor, para avisar antes de enviar. */
export function validateQuietHours(enabled: boolean, start: string, end: string): string | null {
  if (!HHMM.test(start) || !HHMM.test(end)) return t`Horário inválido — use HH:MM`;
  if (enabled && start === end) return t`O início e o fim do silêncio não podem ser o mesmo horário`;
  return null;
}

export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "PushManager" in window &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator
  );
}

/**
 * Disponibilidade do push na tela de preferências.
 *  - `pushEnabled`: o deployment tem push (recurso ligado, chave VAPID e build sem kill switch). Decide os textos de
 *    pausa/silêncio e o "Ocultar prévia" da organização, que vale para todos os aparelhos (não depende do aparelho do admin).
 *  - `pushAvailable`: `pushEnabled` E este aparelho suporta OU algum aparelho da pessoa já está vinculado. Decide a coluna
 *    Push da matriz e a prévia pessoal.
 */
export function pushAvailability(input: {
  featureOn: boolean;
  vapidKey: string | null | undefined;
  killSwitch: boolean;
  deviceSupported: boolean;
  hasLinkedDevice: boolean;
}): { pushEnabled: boolean; pushAvailable: boolean } {
  const pushEnabled = input.featureOn && !input.killSwitch && typeof input.vapidKey === "string" && input.vapidKey.length > 0;
  return { pushEnabled, pushAvailable: pushEnabled && (input.deviceSupported || input.hasLinkedDevice) };
}

/** O atalho define o valor de base de cada canal externo; qualquer célula diferente é uma escolha por tipo. */
export function isCustomized(
  preset: "all" | "mine" | "none",
  value: (channel: MatrixChannel, flag: string) => boolean,
  rows: readonly FlagRow[],
): boolean {
  for (const row of rows) {
    const base = preset === "all" ? true : preset === "none" ? false : !NON_PERSONAL_FLAGS.has(row.flag);
    for (const channel of row.channels) {
      // Obrigatório: o e-mail fica sempre ligado e não é escolha da pessoa.
      if (row.locked && channel === "email") continue;
      if (value(channel, row.flag) !== base) return true;
    }
  }
  return false;
}

/** "Até amanhã 8 h" no fuso do APARELHO (o servidor usaria o fuso da organização). */
export function tomorrowEightLocal(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 0, 0, 0).getTime();
}

/** Argumentos de `pauseFor` para cada opção do menu, calculados com o relógio do aparelho. */
export function pauseArgs(
  mode: "1h" | "4h" | "tomorrow",
  now: number,
): { mode: "1h" | "4h" } | { mode: "custom"; until: number } {
  if (mode === "tomorrow") return { mode: "custom", until: tomorrowEightLocal(now) };
  return { mode };
}

/** Canais externos citados nos textos de pausa, silêncio e atalhos (avisos no aparelho só quando houver push). */
export function externalChannelsText(pushEnabled: boolean): string {
  return pushEnabled ? t`e-mail, Telegram ou avisos no aparelho` : t`e-mail ou Telegram`;
}
