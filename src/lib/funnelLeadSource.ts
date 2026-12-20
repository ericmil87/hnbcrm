import { isValidAttentionNow } from "../../convex/lib/noContactLeads";

export interface FunnelLeadSourceInput<O extends string, B extends string, C extends string> {
  organizationId: O;
  boardId: B | null;
  /** Dias do filtro "sem contato nosso" (`noContactDaysOf`), ou `null` sem filtro. */
  days: number | null;
  showArchived: boolean;
  /** Hora cheia do cliente (`useRoundedNow`). */
  now: number;
  /** Filtro "Número" já validado (`funnelNumberArgs`); `{}` sem número. */
  numberArgs: { channelConfigId?: C };
}

export interface FunnelLeadSource<O extends string, B extends string, C extends string> {
  /** Lista vem de `getLeadsWithoutTeamContact`. */
  useNoContact: boolean;
  /** Args de `getLeads` (também usados no optimistic update); `null` sem funil. */
  leadsArgs: { organizationId: O; boardId: B; archivedOnly: boolean; channelConfigId?: C } | null;
  /** Args de `getLeadsWithoutTeamContact`; `null` quando a lista vem de `getLeads`. */
  noContactArgs: { organizationId: O; boardId: B; noTeamContactForDays: number; now: number } | null;
  /** Filtro ligado em "Arquivados": o servidor não devolve arquivados, então ele não vale. */
  archivedNotice: boolean;
  /** Filtro ligado com relógio inválido: cai em `getLeads` sem o filtro e avisa. */
  clockNotice: boolean;
}

/**
 * Qual consulta alimenta o Funil. Com o filtro ligado, funil escolhido, fora dos arquivados e relógio
 * válido, usa `getLeadsWithoutTeamContact`; senão `getLeads` (relógio errado nunca derruba a página).
 */
export function funnelLeadSource<O extends string, B extends string, C extends string>(
  input: FunnelLeadSourceInput<O, B, C>
): FunnelLeadSource<O, B, C> {
  const { organizationId, boardId, days, showArchived, now, numberArgs } = input;
  const leadsArgs = boardId ? { organizationId, boardId, archivedOnly: showArchived, ...numberArgs } : null;
  const filterOn = days !== null && !showArchived && !!boardId;
  const clockOk = isValidAttentionNow(now);
  const useNoContact = filterOn && clockOk;
  return {
    useNoContact,
    leadsArgs,
    noContactArgs: useNoContact ? { organizationId, boardId: boardId!, noTeamContactForDays: days!, now } : null,
    archivedNotice: days !== null && showArchived,
    clockNotice: filterOn && !clockOk,
  };
}

/** A consulta não recebe o número: o corte é feito aqui, pelo `channelConfigId` do lead. */
export function filterByChannel<T extends { channelConfigId?: string }>(
  leads: readonly T[] | undefined,
  channelConfigId: string | undefined
): T[] | undefined {
  if (!leads || !channelConfigId) return leads as T[] | undefined;
  return leads.filter((l) => l.channelConfigId === channelConfigId);
}
