/**
 * Regras puras da tela de webhooks (Configurações → Webhooks). A validação de
 * URL é a MESMA do servidor (`convex/lib/webhookDelivery.validateWebhookUrl`).
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { validateWebhookUrl } from "../../convex/lib/webhookDelivery";

export type DeliveryStatus = "pending" | "succeeded" | "failed" | "canceled";

export interface DeliveryRow {
  _id: string;
  event: string;
  eventId: string;
  status: DeliveryStatus;
  attempt: number;
  nextAttemptAt?: number;
  lastAttemptAt?: number;
  httpStatus?: number;
  durationMs?: number;
  error?: string;
  isTest: boolean;
  manual: boolean;
  createdAt: number;
}

export const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = defineCopy(() => ({
  pending: t`Na fila`,
  succeeded: t`Entregue`,
  failed: t`Falhou`,
  canceled: t`Cancelada`,
}));

export const DELIVERY_STATUS_VARIANT: Record<DeliveryStatus, "info" | "success" | "error" | "default"> = {
  pending: "info",
  succeeded: "success",
  failed: "error",
  canceled: "default",
};

/** "820 ms" / "2,4 s". */
export function formatDurationMs(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
}

/** Só uma entrega que terminou sem sucesso (e não é teste) pode ser reenviada. */
export function canResend(row: Pick<DeliveryRow, "status" | "isTest">): boolean {
  return !row.isTest && (row.status === "failed" || row.status === "canceled");
}

/** Linha de detalhe: "HTTP 503 · 2,4 s · tentativa 3 de 6". */
export function deliveryDetail(row: DeliveryRow, maxAttempts: number): string {
  const parts: string[] = [];
  if (row.error) parts.push(row.error);
  else if (row.httpStatus) parts.push(`HTTP ${row.httpStatus}`);
  const d = formatDurationMs(row.durationMs);
  if (d) parts.push(d);
  if (row.attempt > 0 && !row.isTest) {
    const attempt = row.attempt;
    parts.push(t`tentativa ${attempt} de ${maxAttempts}`);
  }
  return parts.join(" · ");
}

/**
 * Erro do campo URL no formulário (null = ok). Como no servidor, a URL só é validada
 * quando muda: editar só o nome de um webhook antigo (http ou destino interno) passa.
 */
export function webhookUrlError(url: string, originalUrl?: string): string | null {
  if (!url.trim()) return t`Informe o endereço do webhook.`;
  if (originalUrl !== undefined && url.trim() === originalUrl.trim()) return null;
  const r = validateWebhookUrl(url);
  return r.ok ? null : r.message;
}

/** Eventos digitados (separados por vírgula) → lista sem vazios nem repetidos. */
export function parseEventsInput(raw: string): string[] {
  return Array.from(new Set(raw.split(",").map((s) => s.trim()).filter(Boolean)));
}
