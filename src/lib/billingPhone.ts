/**
 * Campo "Celular (WhatsApp)" dos dados de cobrança: máscara BR e validação (a regra do celular vem de
 * `convex/lib/phone`, a mesma do servidor). O número nunca vai para log nem para storage.
 */
import { t } from "@lingui/core/macro";
import { isValidBrMobile } from "../../convex/lib/phone";

/** Só dígitos, sem o DDI 55 digitado/colado, no máximo 11 (DDD + 9 dígitos). */
export function phoneDigits(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  return d.slice(0, 11);
}

/** "(11) 91234-5678" enquanto digita. */
export function formatBrPhone(raw: string): string {
  const d = phoneDigits(raw);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function isValidBillingPhone(raw: string): boolean {
  return isValidBrMobile(`55${phoneDigits(raw)}`);
}

/** Erro do campo: obrigatório no cartão; vazio no resto é aceito. */
export function billingPhoneError(raw: string, required: boolean): string | undefined {
  if (raw.trim() === "") return required ? t`Informe o celular com WhatsApp (DDD + número).` : undefined;
  return isValidBillingPhone(raw) ? undefined : t`Celular inválido. Informe DDD e 9 dígitos.`;
}
