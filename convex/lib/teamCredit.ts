/**
 * Equipe, Relatórios e Painel: a regra "de quem é este lead", ÚNICA para tela, REST, Copiloto e rollup.
 * Pura (sem `ctx`): quem chama carrega os donos do número e os membros da conta.
 *
 * `creditedMember`:
 *  1. responsável do lead é uma pessoa → ela, mesmo removida da equipe (o histórico é dela);
 *  2. senão (sem responsável, ou responsável IA) → dono efetivo do número do lead;
 *  3. sem número, ou número sem dono humano ativo → "none".
 *
 * `effectiveChannelOwner` (o "dono efetivo"): só donos humanos ativos; um → ele; vários → tira quem vê a conta
 * toda (admin e gerente) e, se sobrar exatamente um, é ele; senão "shared". Um número costuma ter dois admins e
 * um atendente como donos: o crédito é do atendente. Ver docs/architecture/dashboard.md.
 */
import type { Doc, Id } from "../_generated/dataModel";
import { isMembershipRevoked } from "./auth";

/** Pessoa, "shared" (número compartilhado) ou "none" (sem responsável). */
export type TeamCredit = Id<"teamMembers"> | "shared" | "none";
export type CreditMember = Pick<Doc<"teamMembers">, "_id" | "type" | "role" | "status" | "removedAt">;
export type CreditLead = Pick<Doc<"leads">, "assignedTo" | "channelConfigId">;
/** Donos (`channelConfigs.ownerMemberIds`) por id do número. */
export type ChannelOwners = ReadonlyMap<Id<"channelConfigs">, readonly Id<"teamMembers">[]>;

export function effectiveChannelOwner(
  owners: readonly Id<"teamMembers">[] | undefined,
  members: readonly CreditMember[]
): TeamCredit {
  const ownerIds = new Set(owners ?? []);
  const active = members.filter((m) => ownerIds.has(m._id) && m.type === "human" && !isMembershipRevoked(m));
  if (active.length === 0) return "none";
  if (active.length === 1) return active[0]._id;
  const attendants = active.filter((m) => m.role !== "admin" && m.role !== "manager");
  return attendants.length === 1 ? attendants[0]._id : "shared";
}

export function creditedMember(
  lead: CreditLead,
  channelOwners: ChannelOwners,
  members: readonly CreditMember[]
): TeamCredit {
  const assignee = lead.assignedTo && members.find((m) => m._id === lead.assignedTo);
  if (assignee && assignee.type === "human") return assignee._id;
  if (!lead.channelConfigId) return "none";
  return effectiveChannelOwner(channelOwners.get(lead.channelConfigId), members);
}
