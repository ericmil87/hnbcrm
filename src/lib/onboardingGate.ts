import { ONBOARDING_ROUTE, TAB_ROUTES } from "./routes";

/**
 * Onde o assistente de configuração inicial pode abrir sozinho, em tela cheia:
 * na entrada do app (pós-login/pós-criação) e na própria rota do assistente.
 * Qualquer outra rota (deep link para Configurações, Conversas…) não é
 * sequestrada: mostra só o aviso "Configuração inicial pendente".
 */
export function isWizardEntryPath(pathname: string): boolean {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return p === "/app" || p === TAB_ROUTES.dashboard || p === ONBOARDING_ROUTE;
}

export type WizardGate = "fullscreen" | "banner" | "none";

export function wizardGate(shouldShow: boolean, pathname: string): WizardGate {
  if (!shouldShow) return "none";
  return isWizardEntryPath(pathname) ? "fullscreen" : "banner";
}
