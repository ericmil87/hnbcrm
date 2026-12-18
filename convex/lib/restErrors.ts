/**
 * Borda de erro da REST `/api/v1` (porta única usada por `errorResponse` em `convex/router.ts`, e por isso por todos os
 * mapeadores de área que terminam nela). Duas regras:
 *
 * 1. A mensagem que sai NUNCA leva pilha nem caminho de arquivo interno (`at fooHandler (../../convex/x.ts:12:3)`), nem
 *    os prefixos do runtime (`Uncaught ConvexError:`), nem o valor recusado por um validador (pode ser e-mail/telefone).
 *    Fica a frase útil.
 * 2. O status padrão 500 é corrigido quando a própria mensagem diz o que houve: chave ausente/inválida ou membro da
 *    chave inexistente = 401, validador de argumento = 400, "não encontrado"/outra org = 404, permissão = 403. Status
 *    explícito diferente de 500 é mantido, exceto 429 (limite) e 401 (chave), que valem sempre e são decididos no texto
 *    CRU, antes da limpeza (`classifyRestError`).
 */

export const API_KEY_ERRORS: readonly string[] = ["API key required", "Invalid API key"];

const TRACE_LINE = /^\s*at\s/;
// Cabeçalho do runtime numa linha própria: "[CONVEX M(x:y)] [Request ID: abc] Server Error" — sem conteúdo útil.
const HEADER_LINE = /^\s*(?:\[[^\]]*\]\s*)*(?:Server Error)?\s*$/;
// "at handler (../convex/leads.ts:1503:19)" ou "at ../convex/x.ts:1:2" no meio da linha (mensagem já achatada).
const INLINE_TRACE = /\s+at\s+(?:[\w$.<>\[\] ]+\s)?\(?(?:\.\.?\/|\/|file:|convex:)[^)\s]*\)?/g;
const RUNTIME_PREFIX = /^(?:\[[^\]]*\]\s*)*(?:Server Error\s*)?(?:Uncaught\s+)?(?:(?:ConvexError|Error|TypeError|RangeError):\s*)?/;

function unquote(msg: string): string {
  if (!msg.startsWith('"')) return msg;
  try {
    const parsed = JSON.parse(msg);
    return typeof parsed === "string" ? parsed : msg;
  } catch {
    return msg;
  }
}

/** Validador longo (um `v.object({...})` inteiro) vira o começo dele: o corpo do erro não é um dump. */
const VALIDATOR_MAX_CHARS = 120;
function shortValidator(validator: string): string {
  return validator.length <= VALIDATOR_MAX_CHARS ? validator : `${validator.slice(0, VALIDATOR_MAX_CHARS - 1)}…`;
}

/** `ArgumentValidationError` sem o valor recusado: diz o campo e o tipo esperado. */
function argumentValidationMessage(raw: string): string {
  const path = /Path:\s*(\S+)/.exec(raw)?.[1];
  const field = path ? path.replace(/^\./, "") : undefined;
  const at = field ? ` for ${field}` : "";
  // Objeto sem um campo obrigatório / com campo a mais (ex. `pacing` parcial em campaigns/update).
  const missing = /missing the required field `([^`]+)`/.exec(raw)?.[1];
  if (missing) return `Invalid value${at}: missing required field ${missing} (send the complete object)`;
  const extra = /extra field `([^`]+)`/.exec(raw)?.[1];
  if (extra) return `Invalid value${at}: unknown field ${extra}`;
  // Id de outra tabela: "Found ID "…" from table `contacts`, which does not match the table name in validator `v.id("leads")`."
  const otherTable = /from table `([^`]+)`, which does not match the table name in validator `([^`]+)`/.exec(raw);
  if (otherTable) return `Invalid value${at}: expected ${otherTable[2]}, got an id from table ${otherTable[1]}`;
  const validator = /Validator:\s*(.+?)(?:\n|\s+at\s|$)/.exec(raw)?.[1]?.trim();
  if (field && validator) return `Invalid value for ${field}: expected ${shortValidator(validator)}`;
  if (validator) return `Invalid argument: expected ${shortValidator(validator)}`;
  // Sem o caminho nem o validador: ao menos o tipo esperado quando a mensagem diz (`v.id("…")`).
  const expected = /\bv\.id\("[^"]+"\)/.exec(raw)?.[0];
  if (expected) return `Invalid argument: expected ${expected}`;
  return "Invalid argument";
}

/** Corpo da requisição que não é JSON (o `request.json()` do handler lançou): 400 na borda, para toda rota. */
export const INVALID_JSON_MESSAGE = "Invalid JSON body";
const JSON_PARSE_ERROR =
  /Unexpected (?:token|end of JSON input|non-whitespace character)|Expected (?:property name|double-quoted property name|',')|is not valid JSON|Bad control character|Unterminated string|in JSON at position/;
/**
 * Erro do parser JSON lançado NA PRÓPRIA httpAction (o `request.json()`). Um erro que atravessou uma
 * mutation/action chega com o cabeçalho do runtime (`Uncaught`, `[CONVEX`, `Server Error`) e não é do corpo
 * da requisição (ex.: um provedor que devolveu HTML): esse segue como veio.
 */
export function isJsonParseError(raw: string): boolean {
  if (/Uncaught|\[CONVEX|Server Error/.test(raw)) return false;
  return /JSON/.test(raw) && JSON_PARSE_ERROR.test(raw);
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
    const lines = msg.split("\n").filter((l) => !HEADER_LINE.test(l) && !TRACE_LINE.test(l));
    msg = (lines[0] ?? "").replace(INLINE_TRACE, "").trim();
    msg = unquote(msg.replace(RUNTIME_PREFIX, "").trim());
    if (msg === before) break;
  }
  return msg || "Internal server error";
}

/** Status final a partir da mensagem já limpa e do status pedido pelo handler. */
export function restErrorStatus(message: string, status: number): number {
  if (API_KEY_ERRORS.includes(message)) return 401;
  // O membro dono da chave não existe mais (as `internal*` da REST lançam isto para o ator da chave).
  if (message === "Team member not found") return 401;
  if (status !== 500) return status;
  if (/^Invalid (value|argument)\b/.test(message)) return 400;
  if (/Permissão insuficiente/.test(message)) return 403;
  if (/not found$|não encontrad[oa]|não pertence à organização/i.test(message)) return 404;
  return 500;
}

/**
 * Mensagem e status finais de um erro REST. 429 e 401 de chave são decididos no texto CRU (antes de limpar), para que
 * nenhuma limpeza, prefixo ou cabeçalho do runtime esconda o limite de ritmo ou a chave inválida.
 */
export function classifyRestError(raw: string, status: number): { message: string; status: number } {
  const message = sanitizeRestErrorMessage(raw);
  if (raw.includes("Rate limit exceeded")) {
    return { message: message.includes("Rate limit exceeded") ? message : "Rate limit exceeded — try again in a minute", status: 429 };
  }
  const keyError = API_KEY_ERRORS.find((k) => new RegExp(`(^|[\\s:"])${k}("|$|\\n)`).test(raw));
  if (keyError) return { message: keyError, status: 401 };
  // O handler lê o corpo com `request.json()` e o erro do parser sobe como 500: é erro do cliente (E2E N5).
  if (isJsonParseError(raw)) return { message: INVALID_JSON_MESSAGE, status: 400 };
  return { message, status: restErrorStatus(message, status) };
}
