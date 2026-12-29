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
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { isMembershipRevoked } from "./auth";
import { seesWholeOrg } from "./memberScope";
import { hasPermission, resolvePermissions } from "./permissions";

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

// ── Acesso aos relatórios da equipe ─────────────────────────────────────────

/** "team" = equipe e qualquer ficha; "self" = só a própria ficha; "none" = nada. */
export type TeamReportAccess = "team" | "self" | "none";
export type ReportViewer = Pick<Doc<"teamMembers">, "type" | "role" | "status" | "removedAt" | "permissions">;

export const MEMBER_REPORT_FORBIDDEN = "Você só pode ver a sua própria ficha.";

/**
 * Quem vê o quê em Equipe e Relatórios (tela, REST e Copiloto). `reports:view` sozinho NÃO dá "team":
 * atendente e IA têm esse nível por padrão. A carteira (`memberScope`) não muda o resultado.
 */
export function teamReportAccess(member: ReportViewer): TeamReportAccess {
  if (isMembershipRevoked(member)) return "none";
  // IA: só com `reports:full` GRAVADO no membro (o padrão de um papel nunca abre para ela).
  if (member.type === "ai") return member.permissions?.reports === "full" ? "team" : "none";
  const canReport = hasPermission(resolvePermissions(member.role, member.permissions), "reports", "view");
  return seesWholeOrg(member) && canReport ? "team" : "self";
}

/**
 * Lança (nunca devolve vazio) quando `access` não permite a ficha de `targetMemberId`. NÃO confere a conta do
 * alvo: com "team", quem chama ainda precisa verificar que ele é da mesma organização.
 */
export function assertCanSeeMember(
  access: TeamReportAccess,
  viewer: Pick<Doc<"teamMembers">, "_id">,
  targetMemberId: Id<"teamMembers">
): void {
  if (access === "team") return;
  if (access === "self" && viewer._id === targetMemberId) return;
  throw new ConvexError(MEMBER_REPORT_FORBIDDEN);
}
