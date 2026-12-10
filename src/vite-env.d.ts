/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Link do grupo da comunidade (WhatsApp). Sem ele, a seção Comunidade da landing não aparece. */
  readonly VITE_COMMUNITY_URL?: string;
  /** E-mail de reserva mostrado na Ajuda ("Se o app estiver fora do ar, escreva para..."). Sem ele (ou inválido) a linha não aparece. */
  readonly VITE_SUPPORT_EMAIL?: string;
  /** Token público do projeto PostHog. Sem ele a medição de uso fica desligada (nada carrega, nenhum aviso de cookies). */
  readonly VITE_POSTHOG_KEY?: string;
  /** "true" liga a medição também no servidor de desenvolvimento (`vite`), para testar. */
  readonly VITE_POSTHOG_DEV?: string;
}
