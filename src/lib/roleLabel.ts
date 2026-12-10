// PT-BR label of a team member role (shared by the org switcher, /app and the /admin panel).
const ROLE_LABELS: Record<string, string> = {
  admin: "Administrador",
  manager: "Gerente",
  agent: "Atendente",
  ai: "IA",
};

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}
