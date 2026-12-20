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
 * Sem prefixo (algum caminho que não passou pelo action), cai no Scrypt do
 * Lucia como antes.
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

/** `crypto` do provider Password: aceita o hash pronto do action; senão, Scrypt do Lucia. */
export const passwordProviderCrypto = {
  async hashSecret(secret: string): Promise<string> {
    if (isPrehashed(secret)) return unwrap(secret);
    const { Scrypt } = await import("lucia");
    return await new Scrypt().hash(secret);
  },
  async verifySecret(secret: string, hash: string): Promise<boolean> {
    if (isPrehashed(secret)) return constantTimeEqualStrings(unwrap(secret), hash);
    const { Scrypt } = await import("lucia");
    return await new Scrypt().verify(hash, secret);
  },
};
