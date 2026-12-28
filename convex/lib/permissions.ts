/**
 * Shared permission types, defaults, and comparison logic.
 * Used by both backend (requirePermission) and frontend (usePermissions).
 */

// Permission categories
export type PermissionCategory =
  | "leads"
  | "contacts"
  | "inbox"
  | "tasks"
  | "reports"
  | "team"
  | "settings"
  | "auditLogs"
  | "apiKeys"
  | "campaigns"
  | "agenda"
  | "catalog";

// Level definitions per category
export type LeadsLevel = "none" | "view_own" | "view_all" | "edit_own" | "edit_all" | "full";
export type ContactsLevel = "none" | "view" | "edit" | "full";
export type InboxLevel = "none" | "view_own" | "view_all" | "reply" | "full";
export type TasksLevel = "none" | "view_own" | "view_all" | "edit_own" | "edit_all" | "full";
export type ReportsLevel = "none" | "view" | "full";
export type TeamLevel = "none" | "view" | "manage";
export type SettingsLevel = "none" | "view" | "manage";
export type AuditLogsLevel = "none" | "view";
export type ApiKeysLevel = "none" | "view" | "manage";
export type CampaignsLevel = "none" | "view" | "manage" | "full";
export type AgendaLevel = "none" | "view_own" | "view_all" | "edit" | "manage";
export type CatalogLevel = "none" | "view" | "edit_own" | "edit_all" | "manage";

export interface Permissions {
  leads: LeadsLevel;
  contacts: ContactsLevel;
  inbox: InboxLevel;
  tasks: TasksLevel;
  reports: ReportsLevel;
  team: TeamLevel;
  settings: SettingsLevel;
  auditLogs: AuditLogsLevel;
  apiKeys: ApiKeysLevel;
  campaigns: CampaignsLevel;
  agenda: AgendaLevel;
  catalog: CatalogLevel;
}

export type Role = "admin" | "manager" | "agent" | "ai";

// Level hierarchies — each array is ordered from lowest to highest
const LEVEL_HIERARCHIES: Record<PermissionCategory, string[]> = {
  leads: ["none", "view_own", "view_all", "edit_own", "edit_all", "full"],
  contacts: ["none", "view", "edit", "full"],
  inbox: ["none", "view_own", "view_all", "reply", "full"],
  tasks: ["none", "view_own", "view_all", "edit_own", "edit_all", "full"],
  reports: ["none", "view", "full"],
  team: ["none", "view", "manage"],
  settings: ["none", "view", "manage"],
  auditLogs: ["none", "view"],
  apiKeys: ["none", "view", "manage"],
  // manage = criar/editar/pausar; full = lançar, cancelar, excluir, override de tetos
  campaigns: ["none", "view", "manage", "full"],
  // Agenda: compromissos internos e agendamentos. manage = serviços, recursos, regras e política da IA.
  agenda: ["none", "view_own", "view_all", "edit", "manage"],
  // Catálogo: edit_own = cadastrar e editar os próprios itens; manage = campos, regras da equipe e configurações.
  catalog: ["none", "view", "edit_own", "edit_all", "manage"],
};

// Default permissions per role
export const DEFAULT_PERMISSIONS: Record<Role, Permissions> = {
  admin: {
    leads: "full",
    contacts: "full",
    inbox: "full",
    tasks: "full",
    reports: "full",
    team: "manage",
    settings: "manage",
    auditLogs: "view",
    apiKeys: "manage",
    campaigns: "full",
    agenda: "manage",
    catalog: "manage",
  },
  manager: {
    leads: "edit_all",
    contacts: "edit",
    inbox: "full",
    tasks: "edit_all",
    reports: "view",
    team: "view",
    settings: "view",
    auditLogs: "view",
    apiKeys: "manage",
    campaigns: "manage",
    agenda: "edit",
    catalog: "edit_all",
  },
  agent: {
    leads: "edit_own",
    contacts: "edit",
    inbox: "reply",
    tasks: "edit_own",
    reports: "view",
    team: "none",
    settings: "none",
    auditLogs: "none",
    apiKeys: "none",
    campaigns: "view",
    agenda: "edit",
    catalog: "edit_own",
  },
  ai: {
    leads: "edit_own",
    contacts: "edit",
    inbox: "reply",
    tasks: "edit_own",
    reports: "view",
    team: "none",
    settings: "none",
    auditLogs: "none",
    apiKeys: "none",
    campaigns: "view",
    agenda: "edit",
    catalog: "view",
  },
};

/**
 * Resolve effective permissions for a team member.
 * If explicit permissions are set, use those; otherwise fall back to role defaults.
 */
export function resolvePermissions(
  role: Role,
  explicit?: (Partial<Permissions> & Omit<Permissions, "campaigns" | "agenda" | "catalog">) | null
): Permissions {
  const defaults = DEFAULT_PERMISSIONS[role];
  if (!explicit) return defaults;
  // Categorias criadas depois de o membro ter permissões explícitas gravadas
  // (ex.: campaigns) caem no default do role em vez de "undefined" (= negado). `catalog` não: ver `catalogFromSettings`.
  return {
    ...explicit,
    campaigns: explicit.campaigns ?? defaults.campaigns,
    // Sem `agenda` gravada: deriva do `tasks` EXPLÍCITO do membro (quem teve Tarefas cortadas
    // não ganha Agenda aberta); sem `tasks` explícito, default do papel.
    // Quem já configura a organização (`settings: manage`) e tinha edição em Tarefas também
    // configura a Agenda: sem isso um admin com permissões personalizadas não conseguiria
    // ligar nem ajustar o módulo.
    agenda: explicit.agenda ?? deriveAgendaLevel(explicit.tasks, explicit.settings) ?? defaults.agenda,
    catalog: explicit.catalog ?? catalogFromSettings(explicit.settings),
  };
}

/**
 * ÚNICA derivação de `catalog` para permissões gravadas antes da categoria (membro com permissões personalizadas E chave
 * de API): `settings: manage` (quem já escrevia no catálogo) segue `manage`; todas as outras ficam com `view`, que já era
 * de qualquer membro. Escrita nunca é concedida sozinha, nem pelo padrão do papel: quem teve as permissões cortadas não
 * ganha uma nova. Na chave, o efetivo ainda é chave ∩ membro.
 */
function catalogFromSettings(settings: string | undefined): CatalogLevel {
  return settings === "manage" ? "manage" : "view";
}

/**
 * Chave de API LEGADA: permissões gravadas antes da categoria `agenda` existir
 * não têm a chave, e `hasPermission` trata ausente como negado (a integração
 * perderia o calendário que tinha via `tasks`). Mapa explícito e conservador,
 * derivado do nível de `tasks` DA PRÓPRIA CHAVE (nunca acima do que ele dava):
 * none→none, view_own→view_own, view_all→view_all,
 * edit_own/edit_all/full→edit (escrever no calendário pelo REST continua possível).
 * `manage` só pela MESMA regra do membro (`deriveAgendaLevel`): `settings: manage` gravado + edição em tarefas.
 * Idempotente: quem já tem `agenda` volta igual (mesmo objeto).
 */
const LEGACY_TASKS_TO_AGENDA: Record<TasksLevel, AgendaLevel> = {
  none: "none",
  view_own: "view_own",
  view_all: "view_all",
  edit_own: "edit",
  edit_all: "edit",
  full: "edit",
};

/** Nível de `agenda` derivado de um nível de `tasks` (mapa conservador). */
/** `edit` derivado + `settings: manage` gravado = `manage`. Nunca promove abaixo de `edit`. */
export function promoteAgendaForSettingsManager(
  derived: AgendaLevel | undefined,
  settings: string | undefined
): AgendaLevel | undefined {
  return derived === "edit" && settings === "manage" ? "manage" : derived;
}

export function agendaFromTasks(tasks: string | undefined): AgendaLevel | undefined {
  if (tasks === undefined) return undefined;
  return LEGACY_TASKS_TO_AGENDA[tasks as TasksLevel] ?? "none";
}

/**
 * ÚNICA derivação de `agenda` para permissões gravadas sem a categoria (membro com permissões personalizadas E chave
 * de API legada): do `tasks` gravado, promovido a `manage` quando `settings` é `manage` e o derivado é `edit`.
 * `undefined` = sem `tasks` gravado (quem chama decide o padrão).
 */
export function deriveAgendaLevel(tasks: string | undefined, settings: string | undefined): AgendaLevel | undefined {
  return promoteAgendaForSettingsManager(agendaFromTasks(tasks), settings);
}

export function completeLegacyPermissions<
  T extends { tasks: TasksLevel; agenda?: AgendaLevel; catalog?: CatalogLevel; settings?: string },
>(perms: T): T & { agenda: AgendaLevel; catalog: CatalogLevel } {
  if (perms.agenda !== undefined && perms.catalog !== undefined) {
    return perms as T & { agenda: AgendaLevel; catalog: CatalogLevel };
  }
  return {
    ...perms,
    agenda: perms.agenda ?? deriveAgendaLevel(perms.tasks, perms.settings) ?? "none",
    catalog: perms.catalog ?? catalogFromSettings(perms.settings),
  };
}

/**
 * Check if a permission level meets or exceeds the required level.
 */
export function hasPermission(
  permissions: Permissions,
  category: PermissionCategory,
  requiredLevel: string
): boolean {
  const hierarchy = LEVEL_HIERARCHIES[category];
  const currentLevel = permissions[category];
  const currentIndex = hierarchy.indexOf(currentLevel);
  const requiredIndex = hierarchy.indexOf(requiredLevel);
  if (currentIndex === -1 || requiredIndex === -1) return false;
  return currentIndex >= requiredIndex;
}

/**
 * Quem vê o Painel (valores do funil, leads, equipe): basta Relatórios OU Leads. Só perde o Painel quem não tem nenhum dos dois
 * (perfil "Só agenda"); quem já via continua vendo. Menu, tela e consultas usam esta mesma regra.
 */
export function canSeeDashboard(can: (category: PermissionCategory, level: string) => boolean): boolean {
  return can("reports", "view") || can("leads", "view_own");
}

type AccessMember = { role: string; type?: string; permissions?: unknown };
/**
 * Sem Conversas E sem Leads: o menu não leva a nenhuma conversa ou lead, então as leituras públicas também respondem vazio (antes pediam só
 * login). A regra é estreita de propósito: quem tem UM dos dois segue vendo o que via (a ficha do lead mostra a conversa).
 */
export function seesNoCustomerWork(member: AccessMember): boolean {
  const p = resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
  return p.inbox === "none" && p.leads === "none";
}

/** Além disso, sem Tarefas. */
export function seesNoTasks(member: AccessMember): boolean {
  return seesNoCustomerWork(member) && resolvePermissions(member.role as Role, member.permissions as Permissions | undefined).tasks === "none";
}

/** Perfil "Só agenda": marca e aprova horários e consulta contatos, sem conversas, leads, tarefas nem relatórios. */
export const AGENDA_ONLY_PERMISSIONS: Permissions = {
  leads: "none",
  contacts: "view",
  inbox: "none",
  tasks: "none",
  reports: "none",
  team: "none",
  settings: "none",
  auditLogs: "none",
  apiKeys: "none",
  campaigns: "none",
  agenda: "edit",
  catalog: "none",
};

/**
 * Get the hierarchy of levels for a category (for UI rendering).
 */
export function getLevelsForCategory(category: PermissionCategory): string[] {
  return LEVEL_HIERARCHIES[category];
}

// PT-BR labels for categories
export const CATEGORY_LABELS: Record<PermissionCategory, string> = {
  leads: "Leads",
  contacts: "Contatos",
  inbox: "Caixa de Entrada",
  tasks: "Tarefas",
  reports: "Relatórios",
  team: "Equipe",
  settings: "Configurações",
  auditLogs: "Auditoria",
  apiKeys: "Chaves API",
  campaigns: "Campanhas",
  agenda: "Agenda",
  catalog: "Catálogo",
};

// PT-BR labels for levels
export const LEVEL_LABELS: Record<string, string> = {
  none: "Nenhum",
  view_own: "Ver Próprios",
  view_all: "Ver Todos",
  edit_own: "Editar Próprios",
  edit_all: "Editar Todos",
  full: "Total",
  view: "Visualizar",
  edit: "Editar",
  reply: "Responder",
  manage: "Gerenciar",
};
