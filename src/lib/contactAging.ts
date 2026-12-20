import { lastContactAt, type LeadContactView } from "./leadContact";

/** Quem falou por último: o cliente, a equipe (humano ou IA) ou desconhecido (lead sem carimbos, só `lastActivityAt`). */
export type ContactAgingWho = "customer" | "team" | "unknown";

export type ContactAging = {
  /** Dias inteiros desde o último contato (nunca negativo). */
  days: number;
  who: ContactAgingWho;
};

const DAY_MS = 86_400_000;

/**
 * Idade do último contato para o cartão do funil. `days` usa `lastContactAt` (max cliente/equipe, com
 * fallback em `lastActivityAt ?? updatedAt`); `who` só é conhecido quando há carimbo de mensagem.
 * Empate entre cliente e equipe conta como "cliente" (ele está aguardando resposta).
 */
export function contactAging(lead: LeadContactView, now: number): ContactAging {
  const at = lastContactAt(lead) ?? now;
  const days = Math.max(0, Math.floor((now - at) / DAY_MS));
  const customer = lead.lastCustomerMessageAt;
  const team = lead.lastTeamContactAt;
  let who: ContactAgingWho = "unknown";
  if (customer !== undefined && (team === undefined || customer >= team)) who = "customer";
  else if (team !== undefined) who = "team";
  return { days, who };
}

/** Faixa de cor do cartão: 3 dias vira atenção, mais de 7 vira alerta. */
export function agingTone(days: number): "success" | "warning" | "error" {
  return days > 7 ? "error" : days >= 3 ? "warning" : "success";
}
