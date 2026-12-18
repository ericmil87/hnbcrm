import { t } from "@lingui/core/macro";

/** Janela de serviço por canal (Meta Messaging, plano §8). Pura. */

export type ServiceWindowKind = "template" | "wait" | null;

export interface ServiceWindowInfo {
  text: string;
  /** Janela já fechada (vira aviso em tom de alerta). */
  closed: boolean;
}

const HOUR = 3_600_000;
const MINUTE = 60_000;

/**
 * Banner da janela. `template` = WhatsApp Cloud API; `wait` = Instagram/Messenger
 * (só o cliente reabre). `null` = sem janela, sem banner.
 */
export function getServiceWindowInfo(
  kind: ServiceWindowKind | undefined,
  expiresAt: number | null | undefined,
  now: number
): ServiceWindowInfo | null {
  if (!kind) return null;
  if (!expiresAt || expiresAt <= now) {
    return {
      text:
        kind === "wait"
          ? t`Janela fechada — aguarde o cliente escrever de novo`
          : t`Janela fechada — requer template`,
      closed: true,
    };
  }
  const remainingMs = expiresAt - now;
  if (kind === "template") {
    const minutes = Math.max(1, Math.round(remainingMs / MINUTE));
    /* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (formatação) */
    const left = minutes < 60 ? `${minutes}min` : `${Math.round(minutes / 60)}h`;
    /* eslint-enable lingui/no-unlocalized-strings */
    return { text: t`Janela fecha em ${left}`, closed: false };
  }
  if (remainingMs > 24 * HOUR) {
    return { text: t`Janela aberta — até 7 dias`, closed: false };
  }
  const totalMinutes = Math.max(1, Math.round(remainingMs / MINUTE));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  /* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (formatação) */
  const text =
    h === 0 ? `${m}min` : m === 0 ? `${h}h` : `${h}h ${m}min`;
  /* eslint-enable lingui/no-unlocalized-strings */
  return { text: t`Janela fecha em ${text}`, closed: false };
}

/** Composer bloqueado: só em `wait` com a janela fechada. Nota interna segue livre. */
export function isComposerBlockedByWindow(
  kind: ServiceWindowKind | undefined,
  expiresAt: number | null | undefined,
  now: number
): boolean {
  return kind === "wait" && (!expiresAt || expiresAt <= now);
}

/** Rótulo de mensagem enviada fora do CRM (`metadata.via === "device"`). */
export function deviceViaLabel(viaApp: unknown, channel?: string | null): string {
  // WhatsApp sempre foi "o aparelho" (bridge); não muda a leitura que tinha.
  if (channel === "whatsapp") return t`pelo aparelho`;
  if (viaApp === "page_inbox") return t`pelo Business Suite`;
  if (viaApp === "other") return t`pelo app`;
  return t`fora do CRM`;
}

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const STANDBY_BANNER_TEXT =
  "Outro app (ex.: Caixa de entrada do Meta Business Suite) controla esta conversa; o HNBCRM só recebe. Defina o HNBCRM como app padrão em Configurações da Página > Mensagens avançadas.";
/* eslint-enable lingui/no-unlocalized-strings */

/**
 * Tipo de janela de uma conversa. `serviceWindowApplies === false` (bridge, não
 * oficial) = sem janela; sem o campo novo do backend, WhatsApp cai em `template`.
 */
export function conversationWindowKind(
  conversation:
    | {
        channel?: string;
        serviceWindowApplies?: boolean;
        serviceWindowKind?: ServiceWindowKind;
      }
    | null
    | undefined
): ServiceWindowKind {
  if (!conversation || conversation.serviceWindowApplies === false) return null;
  return conversation.serviceWindowKind ?? (conversation.channel === "whatsapp" ? "template" : null);
}
