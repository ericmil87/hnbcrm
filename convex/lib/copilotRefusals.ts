/**
 * Textos das recusas da confirmação do Copiloto e o filtro que decide se a
 * mensagem de um `Error` comum pode chegar à pessoa. Puro (sem `ctx`) e fora de
 * `copilotPendingActions.ts` para os executores importarem sem ciclo.
 */
export const PENDING_EXPIRED_MESSAGE = "Essa confirmação venceu; peça de novo ao Copiloto";
export const PENDING_CANCELED_MESSAGE = "Essa proposta foi cancelada; nada foi alterado";
export const NO_LONGER_ALLOWED_MESSAGE = "Você não tem mais permissão para executar esta ação";
export const GENERIC_FAILURE_MESSAGE = "Não foi possível executar a ação. Tente de novo ou peça outra vez ao Copiloto.";

/** As recusas de `assertAgentCan` (`agentSecurity.ts`), escritas para o modelo. Paridade em `copilotRefusals.test.ts`. */
export const AGENT_CAN_REFUSALS: ReadonlySet<string> = new Set([
  "Agente não encontrado",
  "Agente inativo",
  "Permissão insuficiente para o agente",
  "Entidade não pertence à organização do agente",
]);

/** Começo das mensagens da plataforma Convex e das portas que falam de estado impossível. */
const TECHNICAL_START = /^(Too many|Failed to|Invalid argument|Document|Object|\w*ValidationError|config(Provider|Transport):)(?!\p{L})/u;
/** Palavras que não existem em português: a mensagem é técnica, mesmo citando dado acentuado. */
const ENGLISH = /\b(the|is|not|of|with|does|was|must|found|expected|contains|nonexistent|cannot|your|this|and)\b/i;

/**
 * O texto que a pessoa pode ler, ou `null` se a mensagem for técnica. As portas da
 * confirmação recusam com `Error` comum em português, mas a plataforma também lança
 * `Error` comum, em inglês, e a dela pode citar o conteúdo do documento.
 */
export function refusalTextOf(message: string): string | null {
  // Nome de grupo ou de modelo entre aspas pode estar em inglês sem a mensagem ser técnica.
  const own = message.replace(/«[^»]*»|"[^"]*"/g, "");
  if (!own.trim() || TECHNICAL_START.test(own) || own.includes("docs.convex.dev") || ENGLISH.test(own)) return null;
  return message;
}
