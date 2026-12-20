/**
 * Senha fora da mutation (login, cadastro e troca de senha pelo código).
 *
 * O provider Password do `@convex-dev/auth` 0.0.80 confere e gera o hash
 * (Scrypt do Lucia, JS puro, N=16384 r=16) DENTRO da mutation `auth:store`,
 * que tem teto de 1 s de execução. Em 20/12/2026 isso passou a estourar em
 * todo login, cadastro e troca de senha (PROD e DEV). Agora o scrypt roda num
 * action Node (`passwordCryptoNode.ts`, `crypto.scrypt` nativo) e chega à
 * mutation já calculado, com este prefixo: a mutation só compara (login) ou
 * grava (cadastro, troca). O formato do hash continua o do Lucia
 * (`<salt hex>:<chave hex>`), então as senhas já gravadas seguem valendo.
 *
 * O prefixo tem um caractere de controle e o `authorize` recusa senha digitada
 * que comece com ele, então ninguém consegue mandar um hash pronto como senha.
 * Sem prefixo (algum caminho que não passou pelo action) o `crypto` falha
 * fechado desde a v0.97.2: nunca mais Scrypt JS dentro da mutation.
 */
export const PREHASHED_PREFIX = "\u0000hnbcrm-prehashed:";

export function isPrehashed(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PREHASHED_PREFIX);
}

export function wrapPrehashed(hash: string): string {
  return PREHASHED_PREFIX + hash;
}

function unwrap(value: string): string {
  return value.slice(PREHASHED_PREFIX.length);
}

/** Comparação de tempo constante para strings do mesmo tamanho. */
export function constantTimeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Salt do hash do Lucia (`<salt>:<chave>`); `null` se o formato não for esse. */
export function saltOfLuciaHash(hash: string | undefined | null): string | null {
  if (typeof hash !== "string") return null;
  const parts = hash.split(":");
  if (parts.length !== 2 || !parts[0]) return null;
  return parts[0];
}

/** Teto de tamanho da senha digitada (login, cadastro, troca pelo código). */
export const MAX_PASSWORD_LENGTH = 1024;

/**
 * Pré-checagem do limite de tentativas do `@convex-dev/auth` 0.0.80
 * (`implementation/rateLimit.ts`): `min(max, attemptsLeft + decorrido·max/1 h) < 1`
 * é conta travada. A folga soma ao `now` para a pré-checagem (feita no action,
 * antes do scrypt) ser só MAIS permissiva que a mutation, que segue a autoridade.
 */
export const SIGN_IN_MAX_FAILED_ATTEMPTS_PER_HOUR = 10;
export const SIGN_IN_LOCK_PRECHECK_SLACK_MS = 2_000;

export function isSignInLockedAt(
  limit: { attemptsLeft: number; lastAttemptTime: number } | null | undefined,
  now: number,
): boolean {
  if (!limit) return false;
  const max = SIGN_IN_MAX_FAILED_ATTEMPTS_PER_HOUR;
  const elapsed = now + SIGN_IN_LOCK_PRECHECK_SLACK_MS - limit.lastAttemptTime;
  const attemptsLeft = Math.min(max, limit.attemptsLeft + (elapsed * max) / (60 * 60 * 1000));
  return attemptsLeft < 1;
}

/**
 * `crypto` do provider Password: só aceita o hash pronto do action. Sem prefixo
 * falha fechado (compara `false`, grava lança erro) — o Scrypt JS do Lucia dentro
 * da mutation foi o que derrubou o login em 20/12/2026. Convite e troca de senha
 * logado (`nodeActions.ts`) usam o Lucia direto num action, não este `crypto`.
 */
export const passwordProviderCrypto = {
  async hashSecret(secret: string): Promise<string> {
    if (isPrehashed(secret)) return unwrap(secret);
    throw new Error("Invalid password");
  },
  async verifySecret(secret: string, hash: string): Promise<boolean> {
    if (isPrehashed(secret)) return constantTimeEqualStrings(unwrap(secret), hash);
    return false;
  },
};
