/**
 * Modelo da chave de API (P1-3). Puro: serve ao router, a `nodeActions.createApiKey`/`apiKeys.ts` e à tela.
 *
 * - Permissões EFETIVAS = interseção (o menor nível por categoria) entre as da chave e as do membro dono.
 *   Chave sem permissões próprias = as do membro (o comportamento de toda chave criada antes desta versão).
 *   A chave restringe, nunca amplia: membro rebaixado depois rebaixa a chave junto.
 * - Presets da tela: `readOnly` (cada categoria no maior nível de LEITURA), `attendance` (atender e
 *   registrar: leads/tarefas `edit_own`, contatos `edit`, caixa `reply`, agenda `edit`) e `member`
 *   (sem permissões próprias = completo do membro). Sempre gravados já cruzados com o membro.
 */
import {
  DEFAULT_PERMISSIONS,
  completeLegacyPermissions,
  getLevelsForCategory,
  hasPermission,
  resolvePermissions,
  type PermissionCategory,
  type Permissions,
  type Role,
} from "./permissions";

export const PERMISSION_CATEGORIES: readonly PermissionCategory[] = Object.keys(DEFAULT_PERMISSIONS.admin) as PermissionCategory[];

/** Menor nível de ESCRITA de cada categoria (abaixo dele, a categoria é só leitura). */
export const WRITE_FLOOR: Record<PermissionCategory, string> = {
  leads: "edit_own",
  contacts: "edit",
  inbox: "reply",
  tasks: "edit_own",
  reports: "full",
  team: "manage",
  settings: "manage",
  // Auditoria não tem nível de escrita: nunca conta como escrita.
  auditLogs: "__none__",
  apiKeys: "manage",
  campaigns: "manage",
  agenda: "edit",
  catalog: "edit_own",
};

function minLevel(category: PermissionCategory, a: string, b: string): string {
  const h = getLevelsForCategory(category);
  const ia = h.indexOf(a);
  const ib = h.indexOf(b);
  // Nível desconhecido de qualquer lado = negado (mesma regra de `hasPermission`).
  if (ia === -1 || ib === -1) return "none";
  return h[Math.min(ia, ib)];
}

/** Interseção por categoria (o menor dos dois níveis). */
export function intersectPermissions(a: Permissions, b: Permissions): Permissions {
  const out = {} as Record<PermissionCategory, string>;
  for (const c of PERMISSION_CATEGORIES) out[c] = minLevel(c, a[c] ?? "none", b[c] ?? "none");
  return out as unknown as Permissions;
}

/** `a` cabe inteiro em `b` (nenhuma categoria acima). */
export function isSubsetOf(a: Permissions, b: Permissions): boolean {
  return PERMISSION_CATEGORIES.every((c) => hasPermission(b, c, a[c] ?? "none"));
}

/** Nenhuma categoria com nível de escrita. */
export function isReadOnlyPermissions(p: Permissions): boolean {
  return PERMISSION_CATEGORIES.every((c) => WRITE_FLOOR[c] === "__none__" || !hasPermission(p, c, WRITE_FLOOR[c]));
}

type MemberLike = { role: string; permissions?: unknown };

/** Permissões do membro (explícitas ou do papel), como `requirePermission`. */
export function memberPermissions(member: MemberLike | null | undefined): Permissions {
  return resolvePermissions((member?.role ?? "agent") as Role, (member?.permissions ?? undefined) as Permissions | undefined);
}

/**
 * Permissões efetivas de uma chave: interseção chave ∩ membro. Chave sem `permissions` = as do membro.
 * Chave legada sem `agenda` deriva de `tasks` antes do cruzamento (`completeLegacyPermissions`).
 */
export function effectiveKeyPermissions(member: MemberLike | null | undefined, keyPermissions: unknown): Permissions {
  const fromMember = memberPermissions(member);
  if (!keyPermissions) return fromMember;
  const key = completeLegacyPermissions(keyPermissions as Permissions & { tasks: Permissions["tasks"] }) as Permissions;
  return intersectPermissions(key, fromMember);
}

/**
 * Categoria de módulo desligado vale `none`: não conta como escrita (chave só de leitura continua só de leitura) e não
 * abre rota. Quem devolve as permissões ao cliente ainda omite a chave (`GET /api/v1/me`).
 */
export function withoutDisabledModules(permissions: Permissions, modules: { catalog: boolean }): Permissions {
  return modules.catalog ? permissions : { ...permissions, catalog: "none" };
}

export type ApiKeyPreset = "readOnly" | "attendance" | "member";

const READ_ONLY_TEMPLATE: Permissions = {
  leads: "view_all",
  contacts: "view",
  inbox: "view_all",
  tasks: "view_all",
  reports: "view",
  team: "view",
  settings: "view",
  auditLogs: "view",
  apiKeys: "none",
  campaigns: "view",
  agenda: "view_all",
  catalog: "view",
};

const ATTENDANCE_TEMPLATE: Permissions = {
  leads: "edit_own",
  contacts: "edit",
  inbox: "reply",
  tasks: "edit_own",
  reports: "view",
  team: "view",
  settings: "none",
  auditLogs: "none",
  apiKeys: "none",
  campaigns: "view",
  agenda: "edit",
  catalog: "view",
};

/**
 * Permissões a GRAVAR na chave para um preset, já cruzadas com o membro. `member` = `undefined`
 * (sem permissões próprias: a chave acompanha o membro, como as antigas).
 */
export function presetPermissions(preset: ApiKeyPreset, member: MemberLike): Permissions | undefined {
  if (preset === "member") return undefined;
  const template = preset === "readOnly" ? READ_ONLY_TEMPLATE : ATTENDANCE_TEMPLATE;
  return intersectPermissions(template, memberPermissions(member));
}
