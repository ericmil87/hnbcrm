import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { isMembershipRevoked } from "./auth";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "./permissions";

/**
 * PORTA ÚNICA do que o app e a REST/MCP recebem sobre um membro da equipe. Nenhuma query do app devolve o
 * documento de `teamMembers` de outra pessoa: ou passa por `colleagueCard` (responsável, autor, remetente
 * embutidos em leads, conversas, tarefas, repasses) ou por `teamMemberRow` (lista da equipe, conforme a
 * permissão). Na REST, a pessoa embutida passa por `apiMemberCard`: o mesmo cartão, com `removed` e, quando
 * a chave tem `team: view`, o e-mail. As formas reduzidas são lista do que ENTRA: campo novo no schema não sai sozinho.
 * Guardas: `teamMemberFields.test.ts` (app) e `restMemberFields.test.ts` (REST). `GET /team-members` tem
 * contrato próprio (`router.ts`).
 */

/** Membro embutido em outro registro: o que a tela usa para dar nome, foto e selo. */
export function colleagueCard(m: Doc<"teamMembers">) {
  return {
    _id: m._id,
    name: m.name,
    type: m.type,
    role: m.role,
    status: m.status,
    // `TaskAiFollowUp` só oferece "Pedir para a IA executar" quando o responsável é o atendente.
    ...(m.agentProfile ? { agentProfile: { kind: m.agentProfile.kind } } : {}),
  };
}

export type ColleagueCard = ReturnType<typeof colleagueCard>;

/** O `Map` do `batchGet` de membros, já em cartões. */
export function colleagueCards(members: Map<string, Doc<"teamMembers">>): Map<string, ColleagueCard> {
  return new Map([...members].map(([id, m]) => [id, colleagueCard(m)]));
}

/**
 * Pessoa embutida numa resposta da REST: o cartão, `removed` (mesmo sentido de `GET /team-members`) e, para chave
 * com `team: view`, o e-mail (integrações casam pessoas por ele).
 */
export function apiMemberCard(m: Doc<"teamMembers">, withEmail?: boolean): ColleagueCard & { removed: boolean; email?: string } {
  return { ...colleagueCard(m), removed: isMembershipRevoked(m), ...(withEmail && m.email !== undefined ? { email: m.email } : {}) };
}

export type ApiMemberCard = ReturnType<typeof apiMemberCard>;

/** O `Map` do `batchGet` de membros, já em cartões da REST. */
export function apiMemberCards(members: Map<string, Doc<"teamMembers">>, withEmail?: boolean): Map<string, ApiMemberCard> {
  return new Map([...members].map(([id, m]) => [id, apiMemberCard(m, withEmail)]));
}

const memberFields = schema.tables.teamMembers.validator.fields;

/**
 * Linha de `getTeamMembers`. Um formato só para as duas respostas: o que apenas quem vê a equipe (ou o
 * próprio membro) recebe é opcional, e a tela trata a ausência.
 */
export const teamMemberRowValidator = v.object({
  ...memberFields,
  createdAt: v.optional(v.number()),
  updatedAt: v.optional(v.number()),
  _id: v.id("teamMembers"),
  _creationTime: v.optional(v.number()),
  avatarUrl: v.union(v.string(), v.null()),
  removed: v.boolean(),
  pending: v.boolean(),
});

export type TeamMemberRow = Infer<typeof teamMemberRowValidator>;

/** Vê o cadastro dos colegas (e-mail, permissões, convite): `team:view`. */
export function seesTeamRecords(viewer: Doc<"teamMembers">): boolean {
  const permissions = resolvePermissions(viewer.role as Role, viewer.permissions as Permissions | undefined);
  return hasPermission(permissions, "team", "view");
}

/**
 * Uma linha da lista para `viewerId`. O próprio cadastro vem inteiro; o dos colegas só com `seesAll`, e sem
 * o tema e o idioma (preferência pessoal que nenhuma tela mostra). Sem a permissão: o que dá para mostrar e
 * escolher a pessoa.
 */
export function teamMemberRow(
  m: Doc<"teamMembers">,
  extra: { avatarUrl: string | null; removed: boolean; pending: boolean },
  viewer: { viewerId: Id<"teamMembers">; seesAll: boolean },
): TeamMemberRow {
  if (m._id === viewer.viewerId) return { ...m, ...extra };
  if (viewer.seesAll) {
    const { uiTheme: _theme, uiLocale: _locale, ...record } = m;
    return { ...record, ...extra };
  }
  return {
    _id: m._id,
    organizationId: m.organizationId,
    name: m.name,
    type: m.type,
    role: m.role,
    status: m.status,
    ...extra,
  };
}
