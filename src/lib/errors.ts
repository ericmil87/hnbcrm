import { ConvexError } from "convex/values";
import { tServer } from "../i18n/serverText";
// Erros de mutation do Convex chegam com prefixo técnico ("Uncaught Error: ...")
// — extrai só a mensagem PT-BR que o backend lançou. O texto que veio do servidor passa por
// `tServer` (src/i18n/serverText.ts): em outro idioma mostra a tradução quando há; o `fallback` é
// texto do próprio frontend e já chega traduzido.
export function mutationErrorMessage(error: unknown, fallback: string): string {
  // ConvexError carrega a mensagem em `data` e chega inteira ao cliente mesmo
  // em produção (Error comum vira "Server Error").
  if (error instanceof ConvexError) {
    const data: unknown = error.data;
    if (typeof data === "string" && data.trim()) return tServer(data.trim());
    if (data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string") {
      return tServer((data as { message: string }).message);
    }
  }
  if (!(error instanceof Error) || !error.message) return fallback;
  const cleaned = error.message.replace(/^.*Uncaught Error: /, "").split("\n")[0].trim();
  return cleaned ? tServer(cleaned) : fallback;
}

/**
 * Texto de um `ConvexError` (PT-BR, escrito para a pessoa) ou o `fallback`. Para os envios: uma recusa do
 * servidor ("Este número está fora do CRM neste WhatsApp.") aparece como veio. Só vale `data` string ou
 * objeto com `message` string; qualquer outra forma (objeto, número, lista) e todo erro técnico viram o
 * `fallback`, nunca um JSON no toast.
 */
export function convexErrorOr(error: unknown, fallback: string): string {
  if (!(error instanceof ConvexError)) return fallback;
  const data: unknown = error.data;
  if (typeof data === "string") return tServer(data.trim()) || fallback;
  if (data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string") {
    return tServer((data as { message: string }).message.trim()) || fallback;
  }
  return fallback;
}
