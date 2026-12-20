/// <reference types="vite/client" />
// @vitest-environment node
/**
 * Regressão das falhas do `@convex-dev/auth` 0.0.80 fechadas localmente na v0.97.2
 * (`docs/architecture/auth-multi-org.md`, "Reset, refresh e limite (v0.97.2)"):
 * - código de reset só vale para a conta que o pediu (`passwordReset.authorizeResetCode`);
 * - `code` fora do `reset-verification` é recusado (`withCanonicalEmail` em `auth.ts`);
 * - GHSA-579h-4cfp-fh53: `store` embrulhado confere os ids antes da biblioteca;
 * - GHSA-8294-qrgq-r2pw (cadastro com e-mail existente conferia a senha sem limite):
 *   já fechado desde a v0.97.1 (recusa do cadastro em `withCanonicalEmail` e hash
 *   novo com salt aleatório, que nunca bate com o gravado); fixado aqui.
 * Ponta a ponta pelo `auth:signIn` real (scrypt nativo incluso). Manter mesmo depois
 * de subir a biblioteca: é o que prova que o upgrade não reabriu nada.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { exportJWK, exportPKCS8, generateKeyPair } from "jose";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { passwordProviderCrypto, wrapPrehashed } from "./lib/passwordCrypto";
import { nativeScryptHash } from "./passwordCryptoNode";

const sent: Array<{ to: string; html: string }> = [];
vi.mock("./email", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./email")>();
  return {
    ...orig,
    sendTransactionalEmail: vi.fn(async (_ctx: unknown, args: { to: string; html: string }) => {
      sent.push({ to: args.to, html: args.html });
      return true;
    }),
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

// Chaves geradas na hora (nada fixo no arquivo: `secretScan.test.ts`).
beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  vi.stubEnv("JWT_PRIVATE_KEY", (await exportPKCS8(privateKey)).trimEnd().replace(/\n/g, " "));
  vi.stubEnv("JWKS", JSON.stringify({ keys: [{ use: "sig", ...(await exportJWK(publicKey)) }] }));
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("SITE_URL", "http://localhost:5173");
});

type T = TestConvex<typeof schema>;
type SignInResult = { tokens?: { token: string; refreshToken: string } | null; started?: boolean };

const VITIMA = "davi.moreira@example.com";
const ATACANTE = "outra.pessoa@example.com";
const SENHA_VITIMA = "senha-da-vitima-1";
const SENHA_ATACANTE = "senha-da-outra-1";

function signIn(t: T, params: Record<string, string>): Promise<SignInResult> {
  return t.action(api.auth.signIn, { provider: "password", params }) as Promise<SignInResult>;
}

async function failureOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function signUp(t: T, email: string, password: string) {
  const r = await signIn(t, { flow: "signUp", email, password });
  expect(r.tokens?.token).toBeTruthy();
}

async function codeFor(t: T, email: string): Promise<string> {
  sent.length = 0;
  await signIn(t, { flow: "reset", email });
  const mail = sent.find((s) => s.to === email);
  expect(mail, `e-mail de reset para ${email}`).toBeDefined();
  const code = mail!.html.match(/\b\d{8}\b/)?.[0];
  expect(code).toMatch(/^\d{8}$/);
  return code!;
}

async function userIdOf(t: T, email: string): Promise<Id<"users">> {
  return await t.run(async (ctx) => {
    const account = await ctx.db
      .query("authAccounts")
      .withIndex("providerAndAccountId", (q) => q.eq("provider", "password").eq("providerAccountId", email))
      .unique();
    return account!.userId;
  });
}

async function secretOf(t: T, email: string): Promise<string | undefined> {
  return await t.run(async (ctx) => {
    const account = await ctx.db
      .query("authAccounts")
      .withIndex("providerAndAccountId", (q) => q.eq("provider", "password").eq("providerAccountId", email))
      .unique();
    return account?.secret;
  });
}

async function sessionCount(t: T, userId: Id<"users">): Promise<number> {
  return await t.run(async (ctx) =>
    (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).take(100)).length,
  );
}

function subjectOf(token: string): string {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub as string;
}

describe("reset de senha: o código só vale para a conta que o pediu", () => {
  test("A: código pedido para outra conta não troca a senha da vítima", async () => {
    const t = convexTest(schema, modules);
    await signUp(t, VITIMA, SENHA_VITIMA);
    await signUp(t, ATACANTE, SENHA_ATACANTE);
    const vitimaId = await userIdOf(t, VITIMA);
    const secretAntes = await secretOf(t, VITIMA);
    const sessoesAntes = await sessionCount(t, vitimaId);

    const code = await codeFor(t, ATACANTE);
    const erro = await failureOf(
      signIn(t, { flow: "reset-verification", email: VITIMA, code, newPassword: "senha-trocada-1" }),
    );

    expect(erro).toContain("Invalid code");
    expect(await secretOf(t, VITIMA)).toBe(secretAntes);
    expect(await sessionCount(t, vitimaId)).toBe(sessoesAntes);
    expect(await failureOf(signIn(t, { flow: "signIn", email: VITIMA, password: "senha-trocada-1" }))).toContain(
      "InvalidSecret",
    );
    const login = await signIn(t, { flow: "signIn", email: VITIMA, password: SENHA_VITIMA });
    expect(subjectOf(login.tokens!.token).startsWith(`${vitimaId}|`)).toBe(true);
  });

  test("B: reset legítimo funciona com o e-mail em outra caixa; o código não serve duas vezes", async () => {
    const t = convexTest(schema, modules);
    await signUp(t, VITIMA, "senha-antiga-1");
    const code = await codeFor(t, VITIMA);

    const r = await signIn(t, {
      flow: "reset-verification",
      email: VITIMA.toUpperCase(),
      code,
      newPassword: "senha-nova-123",
    });
    expect(r.tokens?.token).toBeTruthy();
    expect(subjectOf(r.tokens!.token).startsWith(`${await userIdOf(t, VITIMA)}|`)).toBe(true);

    expect((await signIn(t, { flow: "signIn", email: VITIMA, password: "senha-nova-123" })).tokens?.token).toBeTruthy();
    expect(await failureOf(signIn(t, { flow: "signIn", email: VITIMA, password: "senha-antiga-1" }))).toContain(
      "InvalidSecret",
    );
    const secretDepois = await secretOf(t, VITIMA);
    // Código já consumido: a biblioteca recusa antes do Password ("Could not verify code").
    expect(
      await failureOf(signIn(t, { flow: "reset-verification", email: VITIMA, code, newPassword: "mais-uma-123" })),
    ).not.toBeNull();
    expect(await secretOf(t, VITIMA)).toBe(secretDepois);
  });

  test("C: código fora do reset-verification não abre sessão (nem com o e-mail certo)", async () => {
    const t = convexTest(schema, modules);
    await signUp(t, VITIMA, SENHA_VITIMA);
    await signUp(t, ATACANTE, SENHA_ATACANTE);
    const vitimaId = await userIdOf(t, VITIMA);
    const code = await codeFor(t, VITIMA);
    const sessoesAntes = await sessionCount(t, vitimaId);

    expect(await failureOf(signIn(t, { flow: "reset", email: ATACANTE, code }))).toContain("Invalid code");
    expect(await failureOf(signIn(t, { flow: "reset", email: VITIMA, code }))).toContain("Invalid code");
    expect(await failureOf(signIn(t, { flow: "signIn", email: VITIMA, password: SENHA_VITIMA, code }))).toContain(
      "Invalid code",
    );
    // Sem provider, a biblioteca confere o código direto; o provider do reset é "extra" e fica de fora
    // (e, se um dia entrar, o `authorize` dele exige o e-mail da conta).
    const semProvider = await failureOf(
      t.action(api.auth.signIn, { params: { email: ATACANTE, code } }) as Promise<unknown>,
    );
    expect(semProvider).not.toBeNull();
    expect(await sessionCount(t, vitimaId)).toBe(sessoesAntes);

    // O código da vítima segue valendo para ela mesma (nada foi consumido pelas tentativas recusadas).
    const r = await signIn(t, { flow: "reset-verification", email: VITIMA, code, newPassword: "senha-nova-123" });
    expect(subjectOf(r.tokens!.token).startsWith(`${vitimaId}|`)).toBe(true);
  });
});

describe("GHSA-579h-4cfp-fh53: store embrulhado", () => {
  test("D: refreshToken com ids de outra tabela não apaga nem altera o documento", async () => {
    const t = convexTest(schema, modules);
    await signUp(t, VITIMA, SENHA_VITIMA);
    const userId = await userIdOf(t, VITIMA);
    const antes = await t.run(async (ctx) => ctx.db.get(userId));
    const sessoesAntes = await sessionCount(t, userId);

    const r = (await t.action(api.auth.signIn, { refreshToken: `${userId}|${userId}` })) as SignInResult;
    expect(r.tokens ?? null).toBeNull();
    const r2 = (await t.action(api.auth.signIn, { refreshToken: "nao-e-id|tambem-nao" })) as SignInResult;
    expect(r2.tokens ?? null).toBeNull();

    expect(await t.run(async (ctx) => ctx.db.get(userId))).toEqual(antes);
    expect(await sessionCount(t, userId)).toBe(sessoesAntes);
  });

  test("E: refresh de sessão normal e sign-out continuam funcionando pelo embrulho", async () => {
    const t = convexTest(schema, modules);
    await signUp(t, VITIMA, SENHA_VITIMA);
    const userId = await userIdOf(t, VITIMA);
    const r = await signIn(t, { flow: "signIn", email: VITIMA, password: SENHA_VITIMA });
    const refreshToken = r.tokens!.refreshToken;

    const r2 = (await t.action(api.auth.signIn, { refreshToken })) as SignInResult;
    expect(r2.tokens?.token).toBeTruthy();
    expect(r2.tokens?.refreshToken).toBeTruthy();
    expect(r2.tokens!.refreshToken).not.toBe(refreshToken);
    const subject = subjectOf(r2.tokens!.token);
    expect(subject).toBe(subjectOf(r.tokens!.token));
    expect(subject.startsWith(`${userId}|`)).toBe(true);

    // Sign-out passa pelo embrulho sem erro. Que a sessão some só se prova no DEV: o convex-test
    // 0.0.41 roda o `ctx.runMutation` aninhado SEM identidade (`withAuth()` no `1.0/runUdf`),
    // então lá o `getAuthSessionId` da biblioteca vê `null`.
    await expect(t.withIdentity({ subject }).action(api.auth.signOut, {})).resolves.toBeNull();
  });
});

describe("GHSA-8294-qrgq-r2pw: cadastro não serve para adivinhar senha", () => {
  test("F: cadastro com e-mail existente e a senha CERTA não abre sessão nem conta tentativa à parte", async () => {
    const t = convexTest(schema, modules);
    await signUp(t, VITIMA, SENHA_VITIMA);
    const vitimaId = await userIdOf(t, VITIMA);
    const sessoesAntes = await sessionCount(t, vitimaId);

    for (const email of [VITIMA, VITIMA.toUpperCase()]) {
      expect(await failureOf(signIn(t, { flow: "signUp", email, password: SENHA_VITIMA }))).not.toBeNull();
    }
    expect(await sessionCount(t, vitimaId)).toBe(sessoesAntes);
  });

  test("F2: mesmo se o cadastro chegasse à biblioteca, o hash novo (salt aleatório) nunca confere com o gravado", async () => {
    const gravado = await nativeScryptHash(SENHA_VITIMA);
    const novo = await nativeScryptHash(SENHA_VITIMA);
    expect(await passwordProviderCrypto.verifySecret(wrapPrehashed(novo), gravado)).toBe(false);
  });
});
