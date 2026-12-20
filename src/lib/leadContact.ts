/**
 * Último contato do lead em QUALQUER direção (pura, sem Lingui): o maior entre a última mensagem do cliente
 * (`lastCustomerMessageAt`) e o último contato da equipe (`lastTeamContactAt` = max(humano, IA)). Lead sem nenhum
 * dos dois (sem mensagem, ou anterior ao backfill) cai em `lastActivityAt ?? updatedAt`.
 *
 * Espelho de `convex/lib/leadContact.ts#lastContactAt` (paridade em `src/lib/leadContact.test.ts`). Os carimbos
 * são gravados só pelo servidor; aqui é só leitura.
 */
export type LeadContactView = {
  lastCustomerMessageAt?: number;
  lastTeamContactAt?: number;
  lastActivityAt?: number;
  updatedAt?: number;
};

export function lastContactAt(lead: LeadContactView): number | undefined {
  const customer = lead.lastCustomerMessageAt;
  const team = lead.lastTeamContactAt;
  if (customer !== undefined || team !== undefined) {
    if (customer === undefined) return team;
    if (team === undefined) return customer;
    return Math.max(customer, team);
  }
  return lead.lastActivityAt ?? lead.updatedAt;
}
