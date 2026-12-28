import { createContext, useContext, useEffect, useId, useMemo } from "react";
import type { CsvCell } from "@/lib/csv";
import type { CardProps } from "@/components/cards/registry";

/** O que um cartão põe na planilha da página. */
export interface CardSheet {
  /** Chave do item na página: dois cartões criados têm o mesmo `widgetId`. */
  itemKey: string;
  title: string;
  /** Vazio = o cartão não tem número para mostrar; as notas dizem por quê. */
  rows: CsvCell[][];
  /** Corte, filtro, medição: o que está escrito no cartão. */
  notes: string[];
  loading: boolean;
}

export interface ReportsPageValue {
  /** Comparar com o período anterior (chave da barra). */
  compare: boolean;
  /** Guarda (ou tira, com `null`) as linhas do cartão. */
  putSheet: (id: string, sheet: CardSheet | null) => void;
  /** Ficha da pessoa, com os dias da página; ausente = sem link. Nos cartões por pessoa, use `usePersonLink`. `now` = instante da leitura do número. */
  personHref: (memberId: string, now?: number) => string | undefined;
}

/**
 * Fora da página de Relatórios vale o padrão: compara, e não há planilha para montar. O Painel monta o seu
 * (`DashboardV2View`), só para os links levarem o período dele.
 */
const ReportsPageContext = createContext<ReportsPageValue>({ compare: true, putSheet: () => {}, personHref: () => undefined });
export const ReportsPageProvider = ReportsPageContext.Provider;
export const useReportsPage = () => useContext(ReportsPageContext);

/** Linha de um cartão por pessoa: grupo da divisão ou responsável da Central. */
type PersonRow = { kind: string; key: string } | { type: "ai" | "human"; memberId: string | null };

/** O link da linha para a ficha. Só pessoa da equipe tem ficha: IA, número compartilhado, sem responsável e quem saiu, não. */
export function usePersonLink(): (row: PersonRow) => string | undefined {
  const { personHref } = useReportsPage();
  return (row) => {
    const id = "kind" in row ? (row.kind === "person" ? row.key : null) : row.type === "human" ? row.memberId : null;
    return id === null ? undefined : personHref(id);
  };
}

/** Deixa o cartão pronto para o "Baixar planilha": só o que já está na tela. */
export function useCardSheet({ itemKey, widgetId }: Pick<CardProps, "itemKey" | "widgetId">, title: string, content: Pick<CardSheet, "rows" | "notes" | "loading">): void {
  const id = useId();
  const { putSheet } = useReportsPage();
  // O conteúdo é montado a cada render: o texto dele diz se mudou.
  const signature = JSON.stringify(content);
  const sheet = useMemo<CardSheet>(
    () => ({ itemKey: itemKey ?? widgetId, title, ...(JSON.parse(signature) as typeof content) }),
    [signature, itemKey, widgetId, title]
  );
  useEffect(() => {
    putSheet(id, sheet);
    return () => putSheet(id, null);
  }, [id, sheet, putSheet]);
}
