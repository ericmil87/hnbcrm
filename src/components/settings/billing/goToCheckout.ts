import { safeAsaasUrl } from "@/lib/checkoutForm";

/**
 * Leva a mesma aba para a página segura do Asaas. Só host `asaas.com`; a URL nunca é logada nem
 * guardada. Devolve `false` quando o link não é seguro (o chamador mostra o erro).
 */
export function goToCheckout(url: string | null | undefined): boolean {
  const safe = safeAsaasUrl(url);
  if (!safe) return false;
  window.location.assign(safe);
  return true;
}
