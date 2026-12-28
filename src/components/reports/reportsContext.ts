import { createContext, useContext, useEffect, useId, useMemo } from "react";
import type { CsvCell } from "@/lib/csv";
import type { WidgetId } from "../../../convex/lib/widgetCatalog";

/** O que um cartão põe na planilha da página. */
export interface CardSheet {
  widgetId: WidgetId;
  title: string;
  rows: CsvCell[][];
}

export interface ReportsPageValue {
  /** Comparar com o período anterior (chave da barra). */
  compare: boolean;
  /** Guarda (ou tira, com `null`) as linhas do cartão. */
  putSheet: (id: string, sheet: CardSheet | null) => void;
  /** Ficha da pessoa, com os dias da página; ausente = sem link (não vê a equipe, quem saiu, IA). */
  personHref: (memberId: string) => string | undefined;
}

/**
 * Fora da página de Relatórios (o mesmo cartão pode ir para o Painel) vale o padrão: compara, e não há
 * planilha para montar.
 */
const ReportsPageContext = createContext<ReportsPageValue>({ compare: true, putSheet: () => {}, personHref: () => undefined });
export const ReportsPageProvider = ReportsPageContext.Provider;
export const useReportsPage = () => useContext(ReportsPageContext);

/** Deixa as linhas do cartão prontas para o "Baixar planilha": só o que já está na tela. */
export function useCardSheet(widgetId: WidgetId, title: string, rows: CsvCell[][] | undefined): void {
  const id = useId();
  const { putSheet } = useReportsPage();
  // As linhas são montadas a cada render: o texto delas diz se mudaram.
  const signature = rows ? JSON.stringify(rows) : null;
  const sheet = useMemo(
    () => (signature === null ? null : { widgetId, title, rows: JSON.parse(signature) as CsvCell[][] }),
    [signature, widgetId, title]
  );
  useEffect(() => {
    putSheet(id, sheet);
    return () => putSheet(id, null);
  }, [id, sheet, putSheet]);
}
