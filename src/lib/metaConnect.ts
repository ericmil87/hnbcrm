// Cópias PT-BR e estados da conexão Instagram / Messenger (Meta Messaging).
// Puro: sem React, sem Convex.
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const STANDARD_ACCESS_NOTICE =
  "Por enquanto este canal só funciona para contas em que o HNBCRM tem papel de teste. Fale com o suporte para liberar a sua.";

export const DEFAULT_APP_HINT =
  "Defina o HNBCRM como app padrão em Configurações da Página > Mensagens avançadas.";

export const MODULE_OFF_CONFIRMATION =
  "Mensagens recebidas enquanto o módulo estiver desligado não entram no HNBCRM.";
/* eslint-enable lingui/no-unlocalized-strings */

export type MetaReturnKind = "success" | "info" | "error";

export interface MetaReturnMessage {
  kind: MetaReturnKind;
  text: string;
}

const MESSAGES: Record<string, MetaReturnMessage> = defineCopy(() => ({
  ok: { kind: "success", text: t`Conta conectada com sucesso.` },
  cancelado: { kind: "info", text: t`Conexão cancelada. Nada foi alterado.` },
  expirado: { kind: "error", text: t`A conexão expirou. Tente conectar novamente.` },
  conta_em_uso: { kind: "error", text: t`Esta conta já está conectada a outra organização.` },
  sem_permissao: {
    kind: "error",
    text: t`Algumas permissões não foram concedidas. Conecte novamente e aceite todas as permissões solicitadas.`,
  },
  sem_pagina: {
    kind: "error",
    text: t`Nenhuma Página do Facebook com permissão de mensagens foi encontrada. É preciso ter uma Página com a conta do Instagram vinculada.`,
  },
  sem_papel: { kind: "error", text: STANDARD_ACCESS_NOTICE },
  modulo_off: {
    kind: "error",
    text: t`Ative o módulo "Mais canais: Instagram e Facebook Messenger" antes de conectar.`,
  },
  falha_meta: {
    kind: "error",
    text: t`Não foi possível concluir a conexão com a Meta. Tente novamente em instantes.`,
  },
}));

const FALLBACK: MetaReturnMessage = defineCopy(() => ({
  kind: "error",
  text: t`Não foi possível conectar a conta. Tente novamente.`,
}));

/**
 * Mensagem do código `?meta=` / `{ok:false, code}`. `selecionar` não tem
 * mensagem (abre a seleção de Páginas); código desconhecido vira erro genérico.
 * `reconnecting` = a volta veio de um "Reconectar" (e não de uma conexão nova).
 */
export function metaReturnMessage(code: string, reconnecting = false): MetaReturnMessage | null {
  if (code === "selecionar") return null;
  if (code === "ok" && reconnecting) return { kind: "success", text: t`Conexão renovada.` };
  return MESSAGES[code] ?? FALLBACK;
}

export type MetaAuthState = "ok" | "reauth_required" | "revoked";

export interface MetaConnectionStateInput {
  metaAuthState: MetaAuthState | null;
  metaSubscribed: boolean | null;
  disabledByModuleAt: number | null;
  /** "data_access_expiring" = acesso aos dados expira em menos de 14 dias. */
  metaAuthDetail?: string | null;
  metaDataAccessExpiresAt?: number | null;
}

export interface MetaConnectionState {
  label: string;
  variant: "success" | "warning" | "error" | "default";
}

/** Estado exibido no card do canal Meta. */
export function metaConnectionState(c: MetaConnectionStateInput): MetaConnectionState {
  if (c.metaAuthState === "revoked") return { label: t`Desconectado`, variant: "error" };
  if (c.metaAuthState === "reauth_required") return { label: t`Precisa reconectar`, variant: "warning" };
  if (c.disabledByModuleAt != null) return { label: t`Desativado pelo módulo`, variant: "default" };
  if (c.metaSubscribed === false) return { label: t`Conexão incompleta`, variant: "warning" };
  if (c.metaAuthState === "ok") return { label: t`Conectado`, variant: "success" };
  return { label: t`Desconectado`, variant: "default" };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const REAUTH_DEFAULT_DETAIL =
  "A Meta invalidou a credencial: senha trocada, app revogado ou papel perdido.";
/* eslint-enable lingui/no-unlocalized-strings */

const AUTH_DETAIL_TEXT: Record<string, string> = defineCopy(() => ({
  data_access_expiring: t`O acesso aos dados desta conta está perto de expirar.`,
  token_invalid: REAUTH_DEFAULT_DETAIL,
}));

/** Texto humano do `metaAuthDetail`; detalhe desconhecido cai na explicação padrão. */
export function humanizeAuthDetail(detail: string | null | undefined): string {
  if (!detail) return REAUTH_DEFAULT_DETAIL;
  return AUTH_DETAIL_TEXT[detail] ?? REAUTH_DEFAULT_DETAIL;
}

/** Dias inteiros (arredondados para cima) até `expiresAt`; null sem data; 0 se já passou. */
export function daysUntil(expiresAt: number | null | undefined, now: number): number | null {
  if (expiresAt == null) return null;
  return Math.max(0, Math.ceil((expiresAt - now) / DAY_MS));
}

/** Dias restantes quando o acesso está expirando (< 14 dias); senão null. */
export function expiringDays(c: MetaConnectionStateInput, now: number): number | null {
  if (c.metaAuthState !== "ok") return null;
  const days = daysUntil(c.metaDataAccessExpiresAt, now);
  if (c.metaAuthDetail === "data_access_expiring") return days ?? 0;
  return days != null && days < 14 ? days : null;
}

/** "Verificado há 3h" a partir de `metaLastHealthAt`; null sem verificação. */
export function verifiedAgoLabel(ts: number | null | undefined, now: number): string | null {
  if (ts == null) return null;
  const min = Math.max(0, Math.round((now - ts) / 60_000));
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (min < 1) return "Verificado agora";
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (min < 60) return `Verificado há ${min}min`;
  const h = Math.round(min / 60);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (h < 24) return `Verificado há ${h}h`;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  return `Verificado há ${Math.round(h / 24)}d`;
}

export type MetaCardAction = "reconnect" | "complete";

export interface MetaCardView {
  /** Botão de destaque; null quando não há nada a fazer. */
  action: MetaCardAction | null;
  actionLabel: string | null;
  /** Faixa de aviso sob o cabeçalho. */
  notice: { tone: "warning" | "error"; text: string } | null;
}

/** Ação principal e faixa de aviso do card, por estado da conexão. */
export function metaCardView(c: MetaConnectionStateInput, now: number): MetaCardView {
  if (c.metaAuthState === "revoked") {
    return { action: "reconnect", actionLabel: t`Conectar de novo`, notice: null };
  }
  if (c.metaAuthState === "reauth_required") {
    return {
      action: "reconnect",
      actionLabel: t`Reconectar`,
      notice: { tone: "warning", text: humanizeAuthDetail(c.metaAuthDetail) },
    };
  }
  if (c.disabledByModuleAt != null) return { action: null, actionLabel: null, notice: null };
  if (c.metaSubscribed === false) {
    return {
      action: "complete",
      actionLabel: t`Concluir conexão`,
      notice: {
        tone: "warning",
        text: t`A conexão não foi concluída e as mensagens ainda não chegam. Conclua para ativar o recebimento.`,
      },
    };
  }
  const days = expiringDays(c, now);
  if (days != null) {
    return {
      action: "reconnect",
      actionLabel: t`Reconectar`,
      notice: {
        tone: "warning",
        text:
          days <= 0
            ? t`Acesso expira hoje. Reconecte para manter.`
            : days === 1
              ? t`Acesso expira em ${days} dia. Reconecte para manter.`
              : t`Acesso expira em ${days} dias. Reconecte para manter.`,
      },
    };
  }
  return { action: null, actionLabel: null, notice: null };
}

export interface GroupableMetaConfig {
  _id: string;
  channel: string;
  displayName: string;
  metaConnectionId: string | null;
}

export interface MetaConfigGroup<T extends GroupableMetaConfig> {
  key: string;
  title: string;
  configs: T[];
}

const CHANNEL_ORDER: Record<string, number> = { messenger: 0, instagram: 1 };
const CHANNEL_NAME: Record<string, string> = { messenger: "Messenger", instagram: "Instagram" };

/**
 * Agrupa os canais da mesma conexão (Página). Título: "Página X: Messenger +
 * Instagram". O nome da Página vem do config Messenger (o do Instagram é o @).
 */
export function groupMetaConfigs<T extends GroupableMetaConfig>(configs: T[]): MetaConfigGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const c of configs) {
    const key = c.metaConnectionId ?? `solo:${c._id}`;
    const list = groups.get(key);
    if (list) list.push(c);
    else groups.set(key, [c]);
  }
  return [...groups.entries()].map(([key, list]) => {
    const sorted = [...list].sort(
      (a, b) => (CHANNEL_ORDER[a.channel] ?? 9) - (CHANNEL_ORDER[b.channel] ?? 9)
    );
    const pageName = (sorted.find((c) => c.channel === "messenger") ?? sorted[0]).displayName;
    const names = sorted.map((c) => CHANNEL_NAME[c.channel] ?? c.channel).join(" + ");
    return { key, title: `${pageName}: ${names}`, configs: sorted };
  });
}

/** Marca no sessionStorage que o login da Meta em curso é um Reconectar. */
export const RECONNECT_FLAG_KEY = "hnbcrm:meta-reconnecting";

/** sessionStorage que nunca lança (storage bloqueado só perde o toast "Conexão renovada"). */
export const safeSession = {
  get(key: string): string | null {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  },
  remove(key: string): void {
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

const COMPLETE_MESSAGES: Record<string, string> = defineCopy(() => ({
  reauth_required: t`A Meta recusou a autorização. Reconecte a conta.`,
  desconectada: t`Esta conexão foi desconectada. Conecte de novo.`,
  sem_pagina: t`A Página desta conexão não está mais acessível pela sua conta da Meta.`,
}));

/** Mensagem do código devolvido por completeMetaConnection; desconhecido cai no genérico. */
export function completeConnectionMessage(code: string | undefined): string {
  if (code && COMPLETE_MESSAGES[code]) return COMPLETE_MESSAGES[code];
  return t`Não foi possível concluir a conexão com a Meta. Tente novamente em instantes.`;
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const FINALIZE_FAILED_TEXT = "Não foi possível concluir a conexão. Tente de novo.";
/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const FINALIZE_WRONG_ORG_HINT =
  "Troque para a organização em que você iniciou a conexão e tente de novo.";
/* eslint-enable lingui/no-unlocalized-strings */

export interface FinalizeMetaResult {
  code: string;
  pendingId?: string;
}

export type FinalizeAction =
  | { type: "select"; pendingId: string }
  | { type: "message"; message: MetaReturnMessage };

/** Decide o que a UI faz com o retorno de `finalizeMetaOAuth`. */
export function finalizeMetaAction(result: FinalizeMetaResult, reconnecting = false): FinalizeAction {
  if (result.code === "selecionar") {
    if (result.pendingId) return { type: "select", pendingId: result.pendingId };
    return { type: "message", message: { kind: "error", text: FINALIZE_FAILED_TEXT } };
  }
  return {
    type: "message",
    message: metaReturnMessage(result.code, reconnecting) ?? { kind: "error", text: FINALIZE_FAILED_TEXT },
  };
}

/**
 * Lê o `data` de um erro de `deleteChannelConfig`: devolve o número de conversas
 * quando o backend recusou por `has_conversations`, ou null para qualquer outro erro.
 */
export function hasConversationsCount(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const data = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const { code, conversations } = data as { code?: unknown; conversations?: unknown };
  if (code !== "has_conversations") return null;
  return typeof conversations === "number" && Number.isFinite(conversations) && conversations >= 0
    ? conversations
    : 0;
}

/** Texto do diálogo de exclusão de canal com histórico. */
export function deleteWithHistoryText(conversations: number): string {
  const one = conversations === 1;
  if (one) {
    return t`Este canal tem 1 conversa. Ela continua visível em Conversas, mas não será possível responder por ela até conectar esta conta de novo (a reconexão religa as conversas). Para só pausar, use Desconectar.`;
  }
  return t`Este canal tem ${conversations} conversas. Elas continuam visíveis em Conversas, mas não será possível responder por elas até conectar esta conta de novo (a reconexão religa as conversas). Para só pausar, use Desconectar.`;
}
