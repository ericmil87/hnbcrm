/**
 * "Próprio × de todos" nas ESCRITAS de lead e tarefa (P0-3). Porta única: REST (`internal*` chamadas pelo
 * router, com as permissões EFETIVAS da chave) e as mutations públicas do app (permissões do membro).
 *
 * Regra:
 *  - abaixo de `edit_own` = não escreve (quem foi configurado "só leitura" passa a ser respeitado);
 *  - `edit_all` (ou acima) = escreve em qualquer registro;
 *  - `edit_own` = escreve no PRÓPRIO; no de outro, só quando o papel do membro tem `edit_own` como PADRÃO.
 *
 * Por que a exceção: `agent` e `ai` têm `edit_own` como padrão (`permissions.ts`) e hoje editam leads e
 * tarefas de qualquer colega (o app e a REST usavam só `requireAuth`). Endurecer para eles mudaria o
 * dia a dia de todo atendente e de toda integração de produção com chave de membro IA. Então `edit_own`
 * vale como "só os próprios" quando alguém BAIXOU o nível de propósito (gerente/admin configurado com
 * `edit_own`, ou chave criada com preset sobre um membro que edita tudo). Ligar a regra estrita também
 * para `agent`/`ai` é decisão do dono: basta esvaziar `LEGACY_EDIT_OWN_ROLES`.
 *
 * "Próprio": lead sem responsável (fila) ou atribuído ao ator; tarefa criada pelo ator ou com ele entre
 * os responsáveis. Lead atribuído a outro membro e tarefa de outro = "de outro".
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { hasPermission, type Permissions } from "./permissions";
import { memberPermissions } from "./apiKeyModel";

export const RECORD_EDIT_DENIED = "Permissão insuficiente";
export const OTHERS_RECORD_DENIED = "Permissão insuficiente: você só pode alterar os seus próprios registros";

/** Papéis cujo PADRÃO é `edit_own` e que hoje editam o de qualquer colega (ver o cabeçalho). */
export const LEGACY_EDIT_OWN_ROLES: readonly string[] = ["agent", "ai"];

export type RecordCategory = "leads" | "tasks";

export function isLeadOfMember(lead: Pick<Doc<"leads">, "assignedTo">, memberId: Id<"teamMembers">): boolean {
  return lead.assignedTo === undefined || lead.assignedTo === memberId;
}

export function isTaskOfMember(
  task: Pick<Doc<"tasks">, "createdBy" | "assignedTo" | "assigneeIds">,
  memberId: Id<"teamMembers">
): boolean {
  return task.createdBy === memberId || task.assignedTo === memberId || (task.assigneeIds ?? []).includes(memberId);
}

export type EditVerdict = { ok: true } | { ok: false; reason: "level" | "others" };

export function recordEditVerdict(args: {
  member: { role: string };
  permissions: Permissions;
  category: RecordCategory;
  isOwn: boolean;
}): EditVerdict {
  const { permissions, category } = args;
  if (hasPermission(permissions, category, "edit_all")) return { ok: true };
  if (!hasPermission(permissions, category, "edit_own")) return { ok: false, reason: "level" };
  if (args.isOwn || LEGACY_EDIT_OWN_ROLES.includes(args.member.role)) return { ok: true };
  return { ok: false, reason: "others" };
}

/**
 * Lança quando o ator não pode escrever no registro. `permissions` ausente = as do membro (app e chamadas
 * de sistema); a REST passa as EFETIVAS da chave (interseção chave ∩ membro).
 */
export function assertCanEditRecord(args: {
  member: { role: string; permissions?: unknown };
  permissions?: Permissions;
  category: RecordCategory;
  isOwn: boolean;
}): void {
  const verdict = recordEditVerdict({ ...args, permissions: args.permissions ?? memberPermissions(args.member) });
  if (verdict.ok) return;
  throw new ConvexError(verdict.reason === "others" ? OTHERS_RECORD_DENIED : RECORD_EDIT_DENIED);
}

/** Só o nível mínimo de escrita da categoria (criação: o registro nasce do ator). */
export function assertCanWriteCategory(args: { member: { role: string; permissions?: unknown }; permissions?: Permissions; category: RecordCategory }): void {
  assertCanEditRecord({ ...args, isOwn: true });
}
