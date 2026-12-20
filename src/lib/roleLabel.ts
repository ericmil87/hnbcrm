import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

// PT-BR label of a team member role (shared by the org switcher, /app and the /admin panel).
const ROLE_LABELS: Record<string, string> = defineCopy(() => ({
  admin: t`Administrador`,
  manager: t`Gerente`,
  agent: t`Atendente`,
  ai: t`IA`,
}));

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}
