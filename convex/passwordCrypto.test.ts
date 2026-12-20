// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Login com senha fora da mutation (`lib/passwordCrypto.ts`, `passwordCryptoNode.ts`):
 * o scrypt nativo tem de dar o MESMO hash do Lucia (senhas já gravadas continuam
 * valendo, nos dois sentidos), e senha digitada nunca passa como hash pronto.
 * v0.97.2: conta travada pelo limite de tentativas não gasta scrypt, teto de
 * tamanho da senha, `crypto` do provider falha fechado sem o prefixo.
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { exportJWK, exportPKCS8, generateKeyPair } from "jose";
import { Scrypt } from "lucia";
import { nativeScryptHash, nativeScryptKeyHex } from "./passwordCryptoNode";
import {
  MAX_PASSWORD_LENGTH,
  PREHASHED_PREFIX,
  SIGN_IN_LOCK_PRECHECK_SLACK_MS,
  isSignInLockedAt,
  passwordProviderCrypto,
  saltOfLuciaHash,
  wrapPrehashed,
} from "./lib/passwordCrypto";
import { withPrehashedSecrets } from "./auth";
import { api } from "./_generated/api";
import schema from "./schema";

// Conta as chamadas ao scrypt nativo (só o action `passwordCryptoNode` usa `node:crypto`.scrypt).
const scryptCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const orig = await importOriginal<typeof import("node:crypto")>();
  const scrypt = ((...args: Parameters<typeof orig.scrypt>) => {
    scryptCalls.n++;
    return (orig.scrypt as (...a: unknown[]) => void)(...args);
  }) as typeof orig.scrypt;
  return { ...orig, default: { ...orig, scrypt }, scrypt };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const SENHA = "Senha-de-teste-ç-1";

describe("scrypt nativo × Lucia", () => {
  test("hash do Lucia confere no nativo (senha certa sim, errada não)", async () => {
    const hash = await new Scrypt().hash(SENHA);
    const salt = saltOfLuciaHash(hash)!;
    expect(`${salt}:${await nativeScryptKeyHex(SENHA, salt)}`).toBe(hash);
    expect(`${salt}:${await nativeScryptKeyHex("outra-senha-1", salt)}`).not.toBe(hash);
  });

  test("hash nativo confere no Lucia", async () => {
    const hash = await nativeScryptHash(SENHA);
    expect(await new Scrypt().verify(hash, SENHA)).toBe(true);
    expect(await new Scrypt().verify(hash, "outra-senha-1")).toBe(false);
  });

  test("senha com acento em outra normalização dá o mesmo hash (NFKC, como o Lucia)", async () => {
    const hash = await new Scrypt().hash("café-1234");
    const salt = saltOfLuciaHash(hash)!;
    expect(`${salt}:${await nativeScryptKeyHex("cafe\u0301-1234", salt)}`).toBe(hash);
  });
});

describe("crypto do provider", () => {
  test("hash pronto: grava sem o prefixo e compara direto", async () => {
    const hash = await nativeScryptHash(SENHA);
    expect(await passwordProviderCrypto.hashSecret(wrapPrehashed(hash))).toBe(hash);
    expect(await passwordProviderCrypto.verifySecret(wrapPrehashed(hash), hash)).toBe(true);
    expect(await passwordProviderCrypto.verifySecret(wrapPrehashed(hash + "0"), hash)).toBe(false);
  });

  test("sem prefixo: falha fechado (nunca Scrypt JS dentro da mutation)", async () => {
    const hash = await new Scrypt().hash(SENHA);
    await expect(passwordProviderCrypto.hashSecret(SENHA)).rejects.toThrow("Invalid password");
    expect(await passwordProviderCrypto.verifySecret(SENHA, hash)).toBe(false);
    expect(await passwordProviderCrypto.verifySecret(hash, hash)).toBe(false);
  });

  test("salt só do formato do Lucia", () => {
    expect(saltOfLuciaHash("abc:def")).toBe("abc");
    expect(saltOfLuciaHash("s2:abc:def")).toBeNull();
    expect(saltOfLuciaHash(undefined)).toBeNull();
  });
});

describe("isSignInLockedAt (mesma fórmula do rateLimit.ts da biblioteca, com folga)", () => {
  const T0 = 1_800_000_000_000;
  const MIN = 60_000;

  test("sem linha de limite: livre", () => {
    expect(isSignInLockedAt(null, T0)).toBe(false);
    expect(isSignInLockedAt(undefined, T0)).toBe(false);
  });

  test("0 tentativas agora: travada; a folga não basta para destravar", () => {
    expect(isSignInLockedAt({ attemptsLeft: 0, lastAttemptTime: T0 }, T0)).toBe(true);
    expect(isSignInLockedAt({ attemptsLeft: 0, lastAttemptTime: T0 }, T0 + 5 * MIN)).toBe(true);
  });

  test("6 min recarregam 1 tentativa: livre já com a folga (só mais permissiva que a mutation)", () => {
    const limit = { attemptsLeft: 0, lastAttemptTime: T0 };
    expect(isSignInLockedAt(limit, T0 + 6 * MIN)).toBe(false);
    expect(isSignInLockedAt(limit, T0 + 6 * MIN - SIGN_IN_LOCK_PRECHECK_SLACK_MS)).toBe(false);
    expect(isSignInLockedAt(limit, T0 + 6 * MIN - SIGN_IN_LOCK_PRECHECK_SLACK_MS - 1_000)).toBe(true);
  });

  test("teto de 10: saldo antigo negativo não passa do teto nem trava para sempre", () => {
    expect(isSignInLockedAt({ attemptsLeft: 1, lastAttemptTime: T0 }, T0)).toBe(false);
    expect(isSignInLockedAt({ attemptsLeft: -50, lastAttemptTime: T0 }, T0 + 24 * 60 * MIN)).toBe(false);
    expect(isSignInLockedAt({ attemptsLeft: -50, lastAttemptTime: T0 }, T0 + 60 * MIN)).toBe(true);
  });
});

describe("withPrehashedSecrets (authorize)", () => {
  const calls: Array<{ args: Record<string, unknown> }> = [];
  const queries: Array<{ args: Record<string, unknown> }> = [];
  let state = { salt: "abc" as string | null, locked: false };
  const ctx = {
    runQuery: async (_ref: unknown, args: Record<string, unknown>) => {
      queries.push({ args });
      return state;
    },
    runAction: async (_ref: unknown, args: Record<string, unknown>) => {
      calls.push({ args });
      return wrapPrehashed(`hash-de:${String(args.password)}`);
    },
  } as never;

  test("senha digitada com o prefixo é recusada", async () => {
    await expect(
      withPrehashedSecrets({ flow: "signIn", email: "davi@exemplo.com", password: `${PREHASHED_PREFIX}a:b` }, ctx),
    ).rejects.toThrow("Invalid password");
    await expect(
      withPrehashedSecrets({ flow: "reset-verification", email: "davi@exemplo.com", newPassword: `${PREHASHED_PREFIX}a:b` }, ctx),
    ).rejects.toThrow("Invalid password");
  });

  test("login, cadastro e troca pelo código trocam a senha pelo hash do action", async () => {
    const signIn = await withPrehashedSecrets({ flow: "signIn", email: "davi@exemplo.com", password: SENHA }, ctx);
    expect(signIn.password).toBe(wrapPrehashed(`hash-de:${SENHA}`));
    const signUp = await withPrehashedSecrets({ flow: "signUp", email: "davi@exemplo.com", password: SENHA }, ctx);
    expect(signUp.password).toBe(wrapPrehashed(`hash-de:${SENHA}`));
    const reset = await withPrehashedSecrets(
      { flow: "reset-verification", email: "davi@exemplo.com", code: "12345678", newPassword: SENHA },
      ctx,
    );
    expect(reset.newPassword).toBe(wrapPrehashed(`hash-de:${SENHA}`));
    expect(reset.code).toBe("12345678");
  });

  test("senha curta no cadastro e na troca: mesma recusa da biblioteca, sem calcular hash", async () => {
    calls.length = 0;
    await expect(withPrehashedSecrets({ flow: "signUp", email: "davi@exemplo.com", password: "curta" }, ctx)).rejects.toThrow(
      "Invalid password",
    );
    await expect(
      withPrehashedSecrets({ flow: "reset-verification", email: "davi@exemplo.com", newPassword: "curta" }, ctx),
    ).rejects.toThrow("Invalid password");
    expect(calls).toHaveLength(0);
  });

  test("login passa ao action o salt da conta lido antes", async () => {
    calls.length = 0;
    state = { salt: "salt-da-conta", locked: false };
    await withPrehashedSecrets({ flow: "signIn", email: "davi@exemplo.com", password: SENHA }, ctx);
    expect(calls).toEqual([{ args: { password: SENHA, salt: "salt-da-conta" } }]);
  });

  test("conta travada: TooManyFailedAttempts sem chamar o action", async () => {
    calls.length = 0;
    state = { salt: "salt-da-conta", locked: true };
    await expect(
      withPrehashedSecrets({ flow: "signIn", email: "davi@exemplo.com", password: SENHA }, ctx),
    ).rejects.toThrow("TooManyFailedAttempts");
    expect(calls).toHaveLength(0);
    state = { salt: "abc", locked: false };
  });

  test("senha acima do teto: recusa antes de qualquer consulta ou action", async () => {
    calls.length = 0;
    queries.length = 0;
    const longa = "x".repeat(MAX_PASSWORD_LENGTH + 1);
    for (const p of [
      { flow: "signIn", email: "davi@exemplo.com", password: longa },
      { flow: "signUp", email: "davi@exemplo.com", password: longa },
      { flow: "reset-verification", email: "davi@exemplo.com", code: "12345678", newPassword: longa },
    ]) {
      await expect(withPrehashedSecrets(p, ctx)).rejects.toThrow("Invalid password");
    }
    expect(calls).toHaveLength(0);
    expect(queries).toHaveLength(0);
    // No teto exato ainda vale.
    await withPrehashedSecrets({ flow: "signUp", email: "davi@exemplo.com", password: "x".repeat(MAX_PASSWORD_LENGTH) }, ctx);
    expect(calls).toHaveLength(1);
  });

  test("pedido de código (reset) não mexe em nada", async () => {
    const p = { flow: "reset", email: "davi@exemplo.com" };
    expect(await withPrehashedSecrets(p, ctx)).toEqual(p);
  });
});

describe("ponta a ponta pelo auth:signIn: limite de tentativas sem gastar scrypt", () => {
  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
    vi.stubEnv("JWT_PRIVATE_KEY", (await exportPKCS8(privateKey)).trimEnd().replace(/\n/g, " "));
    vi.stubEnv("JWKS", JSON.stringify({ keys: [{ use: "sig", ...(await exportJWK(publicKey)) }] }));
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    vi.stubEnv("SITE_URL", "http://localhost:5173");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const EMAIL = "davi.moreira@example.com";
  type T = TestConvex<typeof schema>;
  const signIn = (t: T, params: Record<string, string>) =>
    t.action(api.auth.signIn, { provider: "password", params }) as Promise<{ tokens?: { token: string } | null }>;
  async function failureOf(p: Promise<unknown>): Promise<string | null> {
    try {
      await p;
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  test("10 senhas erradas travam; a 11ª (certa) dá TooManyFailedAttempts sem scrypt; depois do tempo entra", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
    const t = convexTest(schema, modules);
    expect((await signIn(t, { flow: "signUp", email: EMAIL, password: SENHA })).tokens?.token).toBeTruthy();

    for (let i = 0; i < 10; i++) {
      expect(await failureOf(signIn(t, { flow: "signIn", email: EMAIL, password: `errada-${i}-xyz` }))).toContain(
        "InvalidSecret",
      );
    }
    const antes = scryptCalls.n;
    expect(await failureOf(signIn(t, { flow: "signIn", email: EMAIL, password: SENHA }))).toContain(
      "TooManyFailedAttempts",
    );
    expect(scryptCalls.n).toBe(antes);

    vi.setSystemTime(new Date("2026-12-20T12:07:00Z"));
    expect((await signIn(t, { flow: "signIn", email: EMAIL, password: SENHA })).tokens?.token).toBeTruthy();
    expect(scryptCalls.n).toBe(antes + 1);
  });

  test("conta inexistente segue InvalidAccountId (com scrypt, para não revelar pelo tempo)", async () => {
    const t = convexTest(schema, modules);
    const antes = scryptCalls.n;
    expect(await failureOf(signIn(t, { flow: "signIn", email: "ninguem@example.com", password: SENHA }))).toContain(
      "InvalidAccountId",
    );
    expect(scryptCalls.n).toBe(antes + 1);
  });

  test("senha acima do teto: recusada sem scrypt", async () => {
    const t = convexTest(schema, modules);
    await signIn(t, { flow: "signUp", email: EMAIL, password: SENHA });
    const antes = scryptCalls.n;
    const longa = "y".repeat(MAX_PASSWORD_LENGTH + 1);
    expect(await failureOf(signIn(t, { flow: "signIn", email: EMAIL, password: longa }))).toContain("Invalid password");
    expect(await failureOf(signIn(t, { flow: "signUp", email: "outra@example.com", password: longa }))).toContain(
      "Invalid password",
    );
    expect(scryptCalls.n).toBe(antes);
  });
});
