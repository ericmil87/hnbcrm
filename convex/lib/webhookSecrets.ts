/**
 * Cifra/decifra do segredo de webhook com mensagem clara quando a chave do
 * servidor (`CHANNEL_ENCRYPTION_KEY`) falta ou é inválida: o log do servidor diz
 * o que houve (SEM o valor da chave nem do segredo) e o usuário vê
 * "Configuração do servidor incompleta; fale com o suporte." em vez de
 * "Server Error". Só para actions.
 */
import { ConvexError } from "convex/values";
import { decryptSecret, encryptSecret } from "./secretCrypto";

export const SERVER_CONFIG_MESSAGE = "Configuração do servidor incompleta; fale com o suporte.";

export function encryptionKeyConfigured(): boolean {
  return Boolean(process.env.CHANNEL_ENCRYPTION_KEY?.trim());
}

function assertKey(op: string): void {
  if (!encryptionKeyConfigured()) {
    console.error(`[webhooks] CHANNEL_ENCRYPTION_KEY não configurada: não dá para ${op} o segredo do webhook.`);
    throw new ConvexError(SERVER_CONFIG_MESSAGE);
  }
}

export async function encryptWebhookSecret(plain: string): Promise<string> {
  assertKey("cifrar");
  try {
    return await encryptSecret(plain);
  } catch {
    console.error("[webhooks] falha ao cifrar o segredo do webhook (CHANNEL_ENCRYPTION_KEY inválida?).");
    throw new ConvexError(SERVER_CONFIG_MESSAGE);
  }
}

export async function decryptWebhookSecret(encrypted: string): Promise<string> {
  assertKey("decifrar");
  try {
    return await decryptSecret(encrypted);
  } catch {
    console.error("[webhooks] falha ao decifrar o segredo do webhook (CHANNEL_ENCRYPTION_KEY trocada?).");
    throw new ConvexError(SERVER_CONFIG_MESSAGE);
  }
}
