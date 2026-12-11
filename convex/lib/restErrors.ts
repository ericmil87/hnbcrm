/**
 * Borda de erro da REST `/api/v1` (porta única usada por `errorResponse` em `convex/router.ts`, e por isso por todos os
 * mapeadores de área que terminam nela). Duas regras:
 *
 * 1. A mensagem que sai NUNCA leva pilha nem caminho de arquivo interno (`at fooHandler (../../convex/x.ts:12:3)`), nem
 *    os prefixos do runtime (`Uncaught ConvexError:`), nem o valor recusado por um validador (pode ser e-mail/telefone).
 *    Fica a frase útil.
 * 2. O status padrão 500 é corrigido quando a própria mensagem diz o que houve: chave ausente/inválida = 401, validador
 *    de argumento = 400, "não encontrado"/outra org = 404, permissão = 403. Status explícito diferente de 500 é mantido,
 *    exceto o 401 de chave (vale sempre) e o 429 de limite (decidido em `errorResponse`).
 */

export const API_KEY_ERRORS: readonly string[] = ["API key required", "Invalid API key"];

const TRACE_LINE = /^\s*at\s/;
// "at handler (../convex/leads.ts:1503:19)" ou "at ../convex/x.ts:1:2" no meio da linha (mensagem já achatada).
const INLINE_TRACE = /\s+at\s+(?:[\w$.<>\[\] ]+\s)?\(?(?:\.\.?\/|\/|file:|convex:)[^)\s]*\)?/g;
const RUNTIME_PREFIX = /^(?:\[CONVEX [^\]]*\]\s*)?(?:\[Request ID: [^\]]*\]\s*)?(?:Server Error\s*)?(?:Uncaught\s+)?(?:ConvexError|Error|TypeError|RangeError)?:\s*/;

function unquote(msg: string): string {
  if (!msg.startsWith('"')) return msg;
  try {
    const parsed = JSON.parse(msg);
    return typeof parsed === "string" ? parsed : msg;
  } catch {
    return msg;
  }
}

/** `ArgumentValidationError` sem o valor recusado: diz o campo e o tipo esperado. */
function argumentValidationMessage(raw: string): string {
  const path = /Path:\s*(\S+)/.exec(raw)?.[1];
  const validator = /Validator:\s*(.+?)(?:\n|\s+at\s|$)/.exec(raw)?.[1]?.trim();
  const field = path ? path.replace(/^\./, "") : undefined;
  if (field && validator) return `Invalid value for ${field}: expected ${validator}`;
  if (validator) return `Invalid argument: expected ${validator}`;
  return "Invalid argument";
}

/** Mensagem limpa para o corpo da resposta REST. */
export function sanitizeRestErrorMessage(raw: unknown): string {
  let msg = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
  if (!msg) return "Internal server error";
  if (/ArgumentValidationError|does not match validator/.test(msg)) return argumentValidationMessage(msg);
  // Outra grafia do validador (convex-test / mensagens antigas): "Validator error: Expected ID for table "leads", got `x`".
  const validatorError = /Validator error:\s*([^\n]*?)(?:,\s*got\b[^\n]*)?(?:\n|$)/.exec(msg);
  if (validatorError) return `Invalid value: ${validatorError[1].trim().replace(/^Expected/, "expected")}`;
  // Desembrulha (erro que atravessou mutation → action → http chega serializado mais de uma vez).
  for (let i = 0; i < 4; i++) {
    const before = msg;
    const lines = msg.split("\n").filter((l) => l.trim() !== "" && !TRACE_LINE.test(l));
    msg = (lines[0] ?? "").replace(INLINE_TRACE, "").trim();
    msg = unquote(msg.replace(RUNTIME_PREFIX, "").trim());
    if (msg === before) break;
  }
  return msg || "Internal server error";
}

/** Status final a partir da mensagem já limpa e do status pedido pelo handler. */
export function restErrorStatus(message: string, status: number): number {
  if (API_KEY_ERRORS.includes(message)) return 401;
  if (status !== 500) return status;
  if (/^Invalid (value|argument)\b/.test(message)) return 400;
  if (/Permissão insuficiente/.test(message)) return 403;
  if (/not found$|não encontrad[oa]|não pertence à organização/i.test(message)) return 404;
  return 500;
}
