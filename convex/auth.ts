import { v, ConvexError } from "convex/values";
import {
  convexAuth,
  getAuthUserId,
  type GenericActionCtxWithAuthConfig,
} from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import { internalMutation, query } from "./_generated/server";
import { passwordResetProvider } from "./passwordReset";
import { internal } from "./_generated/api";
import { DataModel } from "./_generated/dataModel";
import { isPrehashed, MAX_PASSWORD_LENGTH, passwordProviderCrypto } from "./lib/passwordCrypto";

type CredentialsAuthorize = (
  params: Record<string, unknown>,
  ctx: GenericActionCtxWithAuthConfig<DataModel>,
) => Promise<unknown>;

/**
 * E-mail do provider Password independente da caixa digitada. O Convex Auth
 * usa `params.email` cru como `providerAccountId` (e o `profile` é síncrono,
 * sem banco), então "Eric@x.com" e "eric@x.com" viravam contas diferentes.
 * Aqui o e-mail é trocado pelo canônico ANTES do `authorize` do pacote: a
 * conta que JÁ existe em qualquer caixa (inclusive legado "Eric@X.com",
 * preferindo a forma digitada exata), senão a forma minúscula
 * (`authHelpers.resolvePasswordAccountEmail`) — ninguém perde o login, e o
 * cadastro com variante de conta existente é recusado.
 *
 * O `authorize` real mora em `options` (é o que o convexAuth mescla no
 * provider materializado — provider_utils.ts `providerDefaults`, v0.0.80).
 * Se uma versão nova mudar isso, o módulo QUEBRA no carregamento (deploy
 * falha alto) em vez de desligar a normalização em silêncio.
 */
export function withCanonicalEmail<P>(provider: P): P {
  const options = (provider as unknown as { options?: { authorize?: CredentialsAuthorize } }).options;
  const inner = options?.authorize;
  if (!options || !inner) {
    throw new Error("@convex-dev/auth: Password sem options.authorize — revisar withCanonicalEmail em convex/auth.ts");
  }
  options.authorize = async (params, ctx) => {
    // Senha digitada nunca pode passar por hash pronto nem passar do teto (ver `withPrehashedSecrets`).
    rejectUnacceptableTypedSecrets(params);
    // `code` só no `reset-verification`: no flow "reset" (e em qualquer outro) a
    // biblioteca confere o código e abre sessão sem trocar a senha nem olhar o
    // e-mail informado. Não usamos `email-verification` (Password sem `verify`).
    if (params.code !== undefined && params.flow !== "reset-verification") {
      throw new Error("Invalid code");
    }
    if (typeof params.email !== "string") return inner(params, ctx);
    const { email, exists } = await ctx.runQuery(internal.authHelpers.resolvePasswordAccountEmail, {
      email: params.email,
    });
    // Cadastro público com uma variante de caixa de conta existente criaria
    // uma SEGUNDA conta — e a partir dali o login/reset poderiam cair nela.
    if (params.flow === "signUp" && exists) {
      throw new ConvexError("Já existe uma conta com este e-mail. Entre ou use \"Esqueci a senha\".");
    }
    return inner(await withPrehashedSecrets({ ...params, email }, ctx), ctx);
  };
  return provider;
}

/** Hash pronto digitado como senha, ou senha acima do teto: recusa antes de qualquer consulta. */
function rejectUnacceptableTypedSecrets(params: Record<string, unknown>) {
  for (const value of [params.password, params.newPassword]) {
    if (isPrehashed(value) || (typeof value === "string" && value.length > MAX_PASSWORD_LENGTH)) {
      throw new Error("Invalid password");
    }
  }
}

/**
 * Troca a senha digitada pelo hash calculado no action Node (scrypt nativo),
 * para a mutation `auth:store` só comparar ou gravar (ver `lib/passwordCrypto.ts`).
 * A regra de tamanho mínimo da biblioteca roda aqui, antes da troca, porque
 * depois ela veria só o hash. No login, conta travada pelo limite de tentativas
 * responde `TooManyFailedAttempts` (o mesmo erro da biblioteca) sem gastar o
 * scrypt; a mutation continua sendo a autoridade do limite. O código de reset
 * NÃO é pré-validado aqui: seria um oráculo sem contagem de tentativas.
 */
export async function withPrehashedSecrets(
  params: Record<string, unknown>,
  ctx: Pick<GenericActionCtxWithAuthConfig<DataModel>, "runAction" | "runQuery">,
): Promise<Record<string, unknown>> {
  rejectUnacceptableTypedSecrets(params);
  const flow = params.flow;
  const next = { ...params };
  if (flow === "signIn" && typeof params.password === "string" && typeof params.email === "string") {
    const state: { salt: string | null; locked: boolean } = await ctx.runQuery(
      internal.authHelpers.getPasswordSignInState,
      { email: params.email, now: Date.now() },
    );
    if (state.locked) throw new Error("TooManyFailedAttempts");
    next.password = await ctx.runAction(internal.passwordCryptoNode.prepareSignInSecret, {
      password: params.password,
      salt: state.salt,
    });
  } else if (flow === "signUp" && typeof params.password === "string") {
    validatePasswordLength(params.password);
    next.password = await ctx.runAction(internal.passwordCryptoNode.prepareNewSecret, {
      password: params.password,
    });
  } else if (flow === "reset-verification" && typeof params.newPassword === "string") {
    validatePasswordLength(params.newPassword);
    next.newPassword = await ctx.runAction(internal.passwordCryptoNode.prepareNewSecret, {
      password: params.newPassword,
    });
  }
  return next;
}

// Mesma regra e mesma mensagem da biblioteca (`validateDefaultPasswordRequirements`).
function validatePasswordLength(password: string) {
  if (!password || password.length < 8) throw new Error("Invalid password");
}

// Sem `afterUserCreatedOrUpdated`: ele vinculava ao novo usuário todo membro
// pendente com o mesmo e-mail — e o cadastro não prova posse do e-mail, então
// quem se cadastrasse primeiro com o endereço de um convite entrava na org
// (como admin, se fosse o caso). Hoje todo vínculo nasce com `userId` pelo
// convite (`nodeActions.inviteHumanMember`); pendente legado é adotado quando
// o admin convida de novo.
export const { auth, signIn, signOut, store: authStore, isAuthenticated } = convexAuth({
  // Não passar `validatePasswordRequirements` aqui: ela veria só o hash (sempre longo). A regra
  // de tamanho roda em `withPrehashedSecrets`, antes da troca.
  providers: [withCanonicalEmail(Password({ reset: passwordResetProvider, crypto: passwordProviderCrypto }))],
});

export const loggedInUser = query({
  args: {},
  returns: v.any(),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return null;
    }
    const user = await ctx.db.get("users", userId);
    if (!user) {
      return null;
    }
    return user;
  },
});

/**
 * GHSA-579h-4cfp-fh53 (`@convex-dev/auth` < 0.0.96): `auth:signIn` sem login,
 * com `refreshToken` "<id>|<id>" de outra tabela, fazia `db.get`/`delete` nesse
 * documento (e `verifierSignature` patch num id qualquer). Contorno do próprio
 * aviso: a biblioteca chama `auth:store` pelo nome, então o `store` exportado
 * confere os ids com `normalizeId` e só então repassa ao da biblioteca
 * (`authStore`). Ao subir para >= 0.0.96: apagar este embrulho e exportar de
 * novo o `store` da biblioteca com esse nome (`authAdvisories.test.ts` fica).
 */
export const store = internalMutation({
  args: { args: v.any() },
  returns: v.any(),
  handler: async (ctx, { args }): Promise<any> => {
    if (args?.type === "refreshSession") {
      const [refreshTokenId, sessionId] = String(args.refreshToken ?? "").split("|");
      if (
        ctx.db.normalizeId("authRefreshTokens", refreshTokenId ?? "") === null ||
        ctx.db.normalizeId("authSessions", sessionId ?? "") === null
      ) {
        return null;
      }
    }
    if (args?.type === "verifierSignature" && ctx.db.normalizeId("authVerifiers", String(args.verifier ?? "")) === null) {
      throw new Error("Invalid verifier");
    }
    return await ctx.runMutation(internal.auth.authStore, { args });
  },
});
