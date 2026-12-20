import { VOCAB } from "@/lib/vocab";
import { formatCount } from "@/lib/format";

/**
 * Regras puras do Painel atual. O estoque do funil (`dashboard.getPipelineOverview`) lê os leads e
 * não é assinado: o painel pede de novo a cada 5 min com a tela visível, ou no "Atualizar".
 */
export const PIPELINE_REFRESH_MS = 5 * 60_000;

/** Pede o estoque de novo? Só com a aba visível, e quando nunca pediu ou já passou o intervalo. */
export function shouldRefreshSnapshot(fetchedAt: number | null, now: number, visible: boolean): boolean {
  if (!visible) return false;
  return fetchedAt === null || now - fetchedAt >= PIPELINE_REFRESH_MS;
}

type BoardTotals = { openLeads: number; openValue: number; capped: boolean };

/** "Leads ativos" e "Valor do funil": soma dos funis, só etapas abertas (o servidor já tirou ganho/perda). */
export function pipelineTotals(boards: ReadonlyArray<BoardTotals>): BoardTotals {
  return boards.reduce(
    (acc, b) => ({
      openLeads: acc.openLeads + b.openLeads,
      openValue: acc.openValue + b.openValue,
      capped: acc.capped || b.capped,
    }),
    { openLeads: 0, openValue: 0, capped: false }
  );
}

/** Contagem com teto: "500+" quando a leitura bateu no limite (o número é "pelo menos"); nunca "0+". */
export function formatCappedCount(n: number, capped: boolean): string {
  return capped && n > 0 ? `${formatCount(n)}+` : formatCount(n);
}

/**
 * Colunas da grade de cartões de números do painel (3 fixos + "Requer atenção" + "Sem contato", cada um
 * só para quem tem a permissão). 3 em linha; 4 em 2x2 (celular) e 4 (md); 5 em 2 colunas no celular e 3 em md
 * (o último cartão ocupa 2 colunas nos dois, ver `statLastCardClass`: 2+2+1 e 3+2 sem casa vazia) e 5 em xl.
 */
export function statGridClass(cardCount: number): string {
  if (cardCount <= 3) return "grid-cols-1 sm:grid-cols-3";
  if (cardCount === 4) return "grid-cols-2 md:grid-cols-4";
  return "grid-cols-2 md:grid-cols-3 xl:grid-cols-5";
}

/** Com 5 cartões, o último ocupa 2 colunas até o xl (celular: 2 de 2; md: 2 de 3), onde a grade tem 5 colunas. */
export function statLastCardClass(cardCount: number): string | undefined {
  return cardCount >= 5 ? "col-span-2 xl:col-span-1" : undefined;
}

/**
 * No celular (abaixo do `sm`), cartão em grade de 2 colunas (4 ou 5 cartões) põe o ícone acima do texto:
 * lado a lado, rótulo e valor não cabem em ~160 px. Cartão que ocupa a linha toda (1 coluna, ou o último
 * de 5 com `col-span-2`) segue lado a lado.
 */
export function statCardStacked(cardCount: number, isLast: boolean): boolean {
  if (cardCount <= 3) return false;
  return !(isLast && statLastCardClass(cardCount) !== undefined);
}

/** Começo e fim do dia local de `now` (o cartão de tarefas conta "de hoje" no fuso do aparelho). */
export function localDayBounds(now: number): { dayStart: number; dayEnd: number } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return { dayStart: start.getTime(), dayEnd: end.getTime() };
}

// Sem uso na tela hoje (o painel atual não mostra origem): fica pronto para o cartão de origens do PR-5.
/**
 * Nome da origem para a TELA. A resposta de `getDashboardStats` (também servida pela REST e pelo
 * MCP) mantém "No Source"/"Unknown", que é contrato com integrações; só a tela traduz.
 */
export function sourceLabel(sourceName: string): string {
  if (sourceName === "No Source") return VOCAB.origin.none;
  if (sourceName === "Unknown") return VOCAB.origin.unknown;
  return sourceName;
}
