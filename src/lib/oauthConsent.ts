/**
 * Pure rules of the OAuth consent screen (`/oauth/consentir`, components/oauth/OAuthConsentPage.tsx). The backend
 * (`convex/oauth.ts`) re-checks everything: this only reads the query string and words the choices.
 */

export type OAuthConsentParams = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scope?: string;
  resource?: string;
};

export type OAuthAccessLevel = "readOnly" | "member";

const MAX_PARAM_LENGTH = 2000;

/** The authorization request forwarded by `/oauth/authorize`, or null when something required is missing. */
export function parseConsentParams(search: URLSearchParams): OAuthConsentParams | null {
  const clientId = search.get("client_id");
  const redirectUri = search.get("redirect_uri");
  const codeChallenge = search.get("code_challenge");
  if (!clientId || !redirectUri || !codeChallenge) return null;
  const out: OAuthConsentParams = { clientId, redirectUri, codeChallenge };
  for (const [name, key] of [["state", "state"], ["scope", "scope"], ["resource", "resource"]] as const) {
    const value = search.get(name);
    if (value !== null) out[key] = value;
  }
  if (Object.values(out).some((v) => typeof v === "string" && v.length > MAX_PARAM_LENGTH)) return null;
  return out;
}

/** Labels of the access levels. Read-only always comes first and is the default. */
export const ACCESS_LEVEL_COPY: Record<OAuthAccessLevel, { label: string; description: string }> = {
  readOnly: {
    label: "Só leitura",
    description: "Vê leads, contatos, conversas e tarefas, mas não cria nem altera nada.",
  },
  member: {
    label: "Acesso completo",
    description: "Pode criar e alterar registros, com as mesmas permissões que você tem.",
  },
};

/** Default choice: read-only when offered (it always is), else the first level. */
export function defaultLevel(levels: readonly OAuthAccessLevel[]): OAuthAccessLevel {
  return levels.includes("readOnly") ? "readOnly" : (levels[0] ?? "readOnly");
}

/** Message of a refused approval: the backend's own Portuguese text when it sent one, otherwise a generic line. */
export function consentErrorMessage(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "string" && data.trim()) return data.trim();
  return "Não deu certo agora. Tente de novo.";
}
