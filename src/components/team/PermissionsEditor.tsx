import { cn } from "@/lib/utils";
import {
  type Permissions,
  type PermissionCategory,
  type Role,
  AGENDA_ONLY_PERMISSIONS,
  CATEGORY_LABELS,
  LEVEL_LABELS,
  getLevelsForCategory,
  DEFAULT_PERMISSIONS,
  resolvePermissions,
} from "../../../convex/lib/permissions";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

// Derivado dos rótulos (fonte única em convex/lib/permissions): categoria nova
// aparece aqui sozinha — a lista fixa tinha esquecido "Campanhas".
const CATEGORIES = Object.keys(CATEGORY_LABELS) as PermissionCategory[];

interface PermissionsEditorProps {
  /** Current permission values */
  value: Permissions;
  /** Callback when any permission changes */
  onChange: (permissions: Permissions) => void;
  /** The role this permission set belongs to (for showing defaults) */
  role?: Role;
  /** Whether the editor is read-only */
  disabled?: boolean;
  /** Módulo Catálogo ligado na org: sem ele a categoria não aparece (o valor gravado é mantido). */
  catalogEnabled?: boolean;
}

export function PermissionsEditor({
  value,
  onChange,
  role,
  disabled = false,
  catalogEnabled = false,
}: PermissionsEditorProps) {
  const categories = CATEGORIES.filter((c) => c !== "catalog" || catalogEnabled);
  const handleChange = (category: PermissionCategory, level: string) => {
    onChange({ ...value, [category]: level });
  };

  const handleResetToDefaults = () => {
    if (role) {
      onChange({ ...DEFAULT_PERMISSIONS[role] });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck size={18} className="text-brand-500" />
          <span className="text-sm font-semibold text-text-primary">
            <Trans>Permissões</Trans>
          </span>
        </div>
        {role && !disabled && (
          <div className="flex flex-wrap gap-1">
            {/* Vale para o papel Atendente: administrador e gerente com só a agenda seriam um papel mentindo. */}
            {role === "agent" && (
              <Button type="button" variant="ghost" size="sm" className="coarse:min-h-11" onClick={() => onChange({ ...AGENDA_ONLY_PERMISSIONS })}>
                <Trans>Só agenda</Trans>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="coarse:min-h-11"
              onClick={handleResetToDefaults}
            >
              <Trans>Restaurar padrão</Trans>
            </Button>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-border overflow-hidden">
        {/* Header */}
        <div className="hidden md:grid md:grid-cols-[180px_1fr] bg-surface-sunken border-b border-border px-4 py-2.5">
          <span className="text-xs font-medium text-text-muted uppercase tracking-wide">
            <Trans>Categoria</Trans>
          </span>
          <span className="text-xs font-medium text-text-muted uppercase tracking-wide">
            <Trans>Nível de acesso</Trans>
          </span>
        </div>

        {/* Rows */}
        {categories.map((category, i) => {
          const levels = getLevelsForCategory(category);
          // Permissões explícitas antigas não têm categorias novas: mesma função do servidor
          // (`resolvePermissions`: `agenda` ausente deriva do `tasks` gravado), a tela não mente.
          const currentLevel = role ? resolvePermissions(role, value as any)[category] : value[category];

          return (
            <div
              key={category}
              className={cn(
                "grid grid-cols-1 md:grid-cols-[180px_1fr] gap-2 md:gap-4 px-4 py-3 items-center",
                i < categories.length - 1 && "border-b border-border-subtle"
              )}
            >
              {/* Category label */}
              <span className="text-sm font-medium text-text-primary">
                {CATEGORY_LABELS[category]}
              </span>

              {/* Level selector */}
              <div className="flex flex-wrap gap-1.5">
                {levels.map((level) => {
                  const isActive = currentLevel === level;
                  return (
                    <button
                      key={level}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleChange(category, level)}
                      className={cn(
                        "px-2.5 py-1 rounded-full text-xs font-medium transition-colors min-h-[32px]",
                        isActive
                          ? "bg-brand-600 text-white"
                          : "bg-surface-raised text-text-secondary hover:bg-surface-overlay hover:text-text-primary border border-border-subtle",
                        disabled && "opacity-50 cursor-not-allowed"
                      )}
                    >
                      {LEVEL_LABELS[level] || level}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
