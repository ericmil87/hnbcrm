/**
 * Aceite da IA no WhatsApp por QR code (`aiConfig.bridgeAiAck`): regras puras
 * do que a tela mostra. O aceite continua obrigatório, auditado e sempre por
 * clique (`aiSettings.setBridgeAiAck` / `activateOneFlow`); aqui só se decide
 * QUANDO pedir e COMO mostrar o estado, para a IA nunca ficar muda sem aviso.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

/** Campos de `aiSettings.getAiStatus` que a regra usa. */
export interface BridgeAiStatusInput {
  active: boolean;
  attendantEnabled: boolean;
  hasAttendant: boolean;
  hasConnectedBridgeChannel?: boolean;
  bridgeAiAckDone: boolean;
}

/**
 * - `on`: aceite dado, a IA responde nos números por QR code;
 * - `off`: sem aceite, e nada está calado por isso (sem número por QR code
 *   conectado ou sem IA/atendente ligados);
 * - `muted`: número por QR code CONECTADO + IA e atendente ligados + sem
 *   aceite: a IA está muda nesse número. Só aqui há destaque de alerta.
 */
export type BridgeAiState = "on" | "off" | "muted";

export function bridgeAiState(s: BridgeAiStatusInput): BridgeAiState {
  if (s.bridgeAiAckDone) return "on";
  if (s.active && s.attendantEnabled && s.hasAttendant && s.hasConnectedBridgeChannel === true) return "muted";
  return "off";
}

export const BRIDGE_AI_STATE_TEXT: Record<BridgeAiState, string> = defineCopy(() => ({
  on: t`Ligado: a IA responde nos números por QR code.`,
  off: t`Desligado: a IA só responde no WhatsApp oficial (Meta).`,
  muted: t`Desligado: a IA está ligada, mas não responde no seu número por QR code até você aceitar o risco.`,
}));

/** Título e texto do aviso que aparece onde a pessoa estiver quando a IA está muda. */
export const BRIDGE_AI_MUTED_NOTICE = defineCopy(() => ({
  title: t`A IA não está respondendo no seu número por QR code`,
  body: t`Para a IA responder num número conectado por QR code, é preciso aceitar o risco de banimento desse tipo de conexão.`,
  action: t`Liberar a IA neste número`,
} as const));

/**
 * Ao conectar um número por QR code: o aceite da IA entra na MESMA confirmação
 * do aviso de banimento quando a IA da org já está ligada e o aceite ainda não
 * foi dado. Sem IA ligada, o aceite é pedido quando ela for ligada.
 */
export function asksAiAckOnQrConnect(s: Pick<BridgeAiStatusInput, "active" | "attendantEnabled" | "bridgeAiAckDone">): boolean {
  return s.active && s.attendantEnabled && !s.bridgeAiAckDone;
}

/** Frase a mais no aviso de risco do QR code quando o aceite da IA vem junto. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const QR_CONNECT_AI_SENTENCE = "A IA da sua empresa também vai responder neste número.";
