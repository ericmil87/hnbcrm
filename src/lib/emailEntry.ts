/**
 * Regras puras da entrada unificada por e-mail (`components/auth/EmailEntryCard.tsx`).
 * Passo 1: e-mail → `authEntry.checkEmailForSignIn` responde `{ next }`; passo 2, no mesmo
 * cartão: senha (conta existente) ou criar senha (conta nova).
 */
import { ConvexError } from "convex/values";
import type { SignInCheckNext } from "../../convex/lib/signInCheck";
import type { AuthFlow } from "@/lib/authEntry";
import { t } from "@lingui/core/macro";

export type { SignInCheckNext };

export type EmailEntryStep = "email" | "password" | "signup";

/** Mesma regra do provider Password (`validateDefaultPasswordRequirements`: ≥ 8). */
export const MIN_PASSWORD_LENGTH = 8;

export function stepForNext(next: SignInCheckNext): Exclude<EmailEntryStep, "email"> {
  return next === "password" ? "password" : "signup";
}

export function flowForStep(step: Exclude<EmailEntryStep, "email">): AuthFlow {
  return step === "password" ? "signIn" : "signUp";
}

/** Só o essencial (algo@algo.algo, sem espaço): o servidor aceita contas antigas fora do padrão no login. */
const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function emailFieldError(raw: string): string | null {
  const email = raw.trim();
  if (!email) return t`Digite seu e-mail.`;
  if (email.length > 254 || !EMAIL_LIKE.test(email)) return t`Confira o e-mail: algo como nome@empresa.com.`;
  return null;
}

export function currentPasswordError(password: string): string | null {
  return password ? null : t`Digite sua senha.`;
}

export function newPasswordError(password: string): string | null {
  if (!password) return t`Crie uma senha.`;
  if (password.length < MIN_PASSWORD_LENGTH) return t`A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  return null;
}

/** `{ code, message }` de um `ConvexError` (o objeto chega pronto no cliente; aceita também JSON em texto). */
export function convexErrorData(error: unknown): { code?: string; message?: string } | null {
  if (!(error instanceof ConvexError)) return null;
  const raw: unknown = error.data;
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { message: raw };
    }
    if (!data || typeof data !== "object") return { message: raw };
  }
  if (data && typeof data === "object") {
    const { code, message } = data as { code?: unknown; message?: unknown };
    return {
      code: typeof code === "string" ? code : undefined,
      message: typeof message === "string" ? message : undefined,
    };
  }
  return null;
}

export function isNetworkError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return ["failed to fetch", "network", "offline", "timed out", "timeout"].some((m) => message.includes(m));
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const NETWORK_ERROR_MESSAGE = "Sem conexão com o servidor. Confira sua internet e tente de novo.";

export interface CheckErrorView {
  message: string;
  /**
   * A tela oferece escolher o caminho à mão ("Já tenho conta" / "Criar conta"). Vale para
   * QUALQUER falha da checagem (limite, rede, conflito, função ausente num deploy antigo),
   * menos e-mail inválido: a checagem é só um atalho e nunca pode trancar alguém fora.
   */
  manualChoice: boolean;
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const CHECK_FALLBACK_MESSAGE = "Não foi possível verificar o e-mail agora. Escolha abaixo se já tem conta.";

export function checkErrorView(error: unknown): CheckErrorView {
  const data = convexErrorData(error);
  if (data?.code === "invalid_email") {
    return { message: data.message ?? t`Digite um e-mail válido.`, manualChoice: false };
  }
  if (data?.code === "rate_limited") {
    return {
      message: data.message ?? t`Muitas tentativas com este e-mail. Aguarde alguns minutos ou escolha abaixo se já tem conta.`,
      manualChoice: true,
    };
  }
  if (isNetworkError(error)) {
    return {
      message: t`Sem conexão com o servidor. Confira sua internet e tente de novo. Ou escolha abaixo se já tem conta.`,
      manualChoice: true,
    };
  }
  return { message: CHECK_FALLBACK_MESSAGE, manualChoice: true };
}

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const SIGN_IN_FAILED_MESSAGE = "Não foi possível entrar. Confira a senha ou use \"Esqueci a senha\".";
export const MANUAL_SIGN_IN_HINT = "Se ainda não tem conta, volte e escolha Criar conta.";
/* eslint-enable lingui/no-unlocalized-strings */

/**
 * Mensagem do passo 2 (entrar ou criar conta). Mensagem de `ConvexError` do servidor vence.
 * Entrar falhou = texto neutro (o provider não distingue senha errada de conta inexistente);
 * `manual` = o passo veio da escolha manual, então a conta pode nem existir.
 */
export function passwordStepErrorMessage(
  error: unknown,
  step: Exclude<EmailEntryStep, "email">,
  options: { manual?: boolean } = {},
): string {
  const data = convexErrorData(error);
  if (data?.message) return data.message;
  if (isNetworkError(error)) return NETWORK_ERROR_MESSAGE;
  const raw = error instanceof Error ? error.message : "";
  if (step === "password") {
    return options.manual ? `${SIGN_IN_FAILED_MESSAGE} ${MANUAL_SIGN_IN_HINT}` : SIGN_IN_FAILED_MESSAGE;
  }
  if (raw.includes("Invalid password")) {
    return t`A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  }
  return t`Não foi possível criar a conta. Tente de novo.`;
}
