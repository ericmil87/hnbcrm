// @vitest-environment node
/**
 * Login com senha fora da mutation (`lib/passwordCrypto.ts`, `passwordCryptoNode.ts`):
 * o scrypt nativo tem de dar o MESMO hash do Lucia (senhas já gravadas continuam
 * valendo, nos dois sentidos), e senha digitada nunca passa como hash pronto.
 */
import { describe, expect, test } from "vitest";
import { Scrypt } from "lucia";
import { nativeScryptHash, nativeScryptKeyHex } from "./passwordCryptoNode";
import {
  PREHASHED_PREFIX,
  passwordProviderCrypto,
  saltOfLuciaHash,
  wrapPrehashed,
} from "./lib/passwordCrypto";
import { withPrehashedSecrets } from "./auth";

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

  test("sem prefixo: Scrypt do Lucia como antes", async () => {
    const hash = await passwordProviderCrypto.hashSecret(SENHA);
    expect(hash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await passwordProviderCrypto.verifySecret(SENHA, hash)).toBe(true);
    expect(await passwordProviderCrypto.verifySecret(hash, hash)).toBe(false);
  });

  test("salt só do formato do Lucia", () => {
    expect(saltOfLuciaHash("abc:def")).toBe("abc");
    expect(saltOfLuciaHash("s2:abc:def")).toBeNull();
    expect(saltOfLuciaHash(undefined)).toBeNull();
  });
});

describe("withPrehashedSecrets (authorize)", () => {
  const calls: Array<{ args: Record<string, string> }> = [];
  const ctx = {
    runAction: async (_ref: unknown, args: Record<string, string>) => {
      calls.push({ args });
      return wrapPrehashed(`hash-de:${args.password}`);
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

  test("pedido de código (reset) não mexe em nada", async () => {
    const p = { flow: "reset", email: "davi@exemplo.com" };
    expect(await withPrehashedSecrets(p, ctx)).toEqual(p);
  });
});
