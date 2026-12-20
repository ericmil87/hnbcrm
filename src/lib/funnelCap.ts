// Aviso do teto de leads do Funil. `api.leads.getLeads` devolve no máximo 200 leads (os mais
// recentes) e `api.boards.getLeadCountsByBoard` conta os ativos do funil até 500 (`capped`).
// O aviso só aparece quando a lista bateu no teto E a contagem diz que há mais.

import { formatCount } from "@/lib/format";
import { t } from "@lingui/core/macro";

/** Mesmo valor do padrão de `getLeads` (a tela não manda `limit`). */
export const FUNNEL_LEADS_LIMIT = 200;

export interface FunnelCapInput {
  /** Leads devolvidos por `getLeads` (antes dos filtros do cliente); `undefined` = carregando. */
  loaded: number | undefined;
  /** Linha do funil em `getLeadCountsByBoard`; `undefined` = carregando ou funil sem linha. */
  counts: { count: number; capped: boolean } | undefined;
  /** Visão de arquivados: a contagem é só de ativos, então não dá para afirmar nada. */
  showArchived: boolean;
  limit?: number;
}

export interface FunnelCapNotice {
  shown: number;
  /** Total real quando a contagem não estourou o próprio teto; `null` = "mais de `atLeast`". */
  total: number | null;
  atLeast: number;
  text: string;
}

export function funnelCapNotice({
  loaded,
  counts,
  showArchived,
  limit = FUNNEL_LEADS_LIMIT,
}: FunnelCapInput): FunnelCapNotice | null {
  if (showArchived || loaded === undefined || !counts) return null;
  if (loaded < limit) return null;
  if (!counts.capped && counts.count <= limit) return null;
  const total = counts.capped ? null : counts.count;
  const quantidade = formatCount(limit);
  const contagem = formatCount(counts.count);
  const text =
    total === null
      ? t`Mostrando os ${quantidade} leads mais recentes de mais de ${contagem}. Os mais antigos não aparecem aqui.`
      : t`Mostrando os ${quantidade} leads mais recentes de ${contagem}. Os mais antigos não aparecem aqui.`;
  return {
    shown: limit,
    total,
    atLeast: counts.count,
    text,
  };
}
