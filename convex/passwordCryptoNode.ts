"use node";
/**
 * Scrypt nativo (Node) para o login com senha: ver `lib/passwordCrypto.ts`.
 * Mesmos parâmetros e formato do Scrypt do Lucia (N=16384, r=16, p=1, chave de
 * 64 bytes, senha em NFKC, salt = texto hex usado como bytes UTF-8).
 */
import { randomBytes, scrypt } from "node:crypto";
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { wrapPrehashed } from "./lib/passwordCrypto";

// Salt fixo para conta inexistente: o tempo da resposta não revela se o e-mail existe.
const DUMMY_SALT = "00000000000000000000000000000000";

export function nativeScryptKeyHex(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(
      Buffer.from(password.normalize("NFKC"), "utf8"),
      Buffer.from(salt, "utf8"),
      64,
      { N: 16384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key.toString("hex"))),
    );
  });
}

export async function nativeScryptHash(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${await nativeScryptKeyHex(password, salt)}`;
}

/** Login: calcula o hash da senha digitada com o salt da conta. */
export const prepareSignInSecret = internalAction({
  args: { email: v.string(), password: v.string() },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const salt: string | null = await ctx.runQuery(internal.authHelpers.getPasswordHashSalt, {
      email: args.email,
    });
    const used: string = salt ?? DUMMY_SALT;
    const key: string = await nativeScryptKeyHex(args.password, used);
    return wrapPrehashed(`${used}:${key}`);
  },
});

/** Cadastro e troca de senha pelo código: hash novo. */
export const prepareNewSecret = internalAction({
  args: { password: v.string() },
  returns: v.string(),
  handler: async (_ctx, args): Promise<string> => wrapPrehashed(await nativeScryptHash(args.password)),
});
