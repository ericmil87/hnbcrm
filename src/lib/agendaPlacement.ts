/**
 * Regra ÚNICA de "sem lugar" para as telas da Agenda (painel, cartão rápido da grade e fila de pendências).
 * Módulo mínimo e sem imports: o painel e a grade não podem puxar `agendaConflict` (ConvexError) para o chunk deles.
 * Espelha `setAppointmentStatusCore`: aprovar com recurso não alocado é recusado, exceto com a marca `no_resource`.
 */

/** Agendamento que o operador deixou "resolvido por fora": ativo, sem alocação, marcado `no_resource`. */
export function isManualNoPlace(a: { needsAttention?: { code: string } | undefined }): boolean {
  return a.needsAttention?.code === "no_resource";
}

/** Algum recurso sem alocação e sem a marca `no_resource`: não aprova, não confirma, não dá chegada (resolver antes). */
export function mustResolveBeforeApprove(a: { resources: ReadonlyArray<{ allocated: boolean }>; needsAttention?: { code: string } | undefined }): boolean {
  return a.resources.some((r) => !r.allocated) && !isManualNoPlace(a);
}
