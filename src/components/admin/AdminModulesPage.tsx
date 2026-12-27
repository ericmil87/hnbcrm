import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { CircleCheck, Circle, Package } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionCard } from "@/components/ui/SectionCard";
import { usePageTitle } from "@/hooks/usePageTitle";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { KEEPS_USING_NOTE, MODE_COPY, MODE_ORDER, moduleCountsText, type ModuleCounts, type ModuleReleaseMode } from "@/lib/adminModules";
import { ADMIN_TIME_ZONE, AdminLoading } from "./adminUi";
import { ConfirmActionModal } from "./ConfirmActionModal";

export interface AdminModuleRelease {
  module: "catalog";
  mode: ModuleReleaseMode;
  updatedAt: number | null;
  counts: ModuleCounts;
  countsTruncated: boolean;
}

function moduleTitle(module: AdminModuleRelease["module"]): string {
  switch (module) {
    case "catalog":
      return t`Produtos e serviços (catálogo)`;
  }
}

function ModuleCard({ release, onPick }: { release: AdminModuleRelease; onPick: (mode: ModuleReleaseMode) => void }) {
  const changedOn = release.updatedAt === null ? null : formatDate(release.updatedAt, { timeZone: ADMIN_TIME_ZONE });
  return (
    <SectionCard title={moduleTitle(release.module)} icon={<Package size={18} aria-hidden="true" />}>
      <div role="group" aria-label={t`Quem pode ligar o módulo`} className="grid grid-cols-1 gap-2 md:grid-cols-3">
        {MODE_ORDER.map((mode) => {
          const selected = mode === release.mode;
          const Icon = selected ? CircleCheck : Circle;
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                if (!selected) onPick(mode);
              }}
              className={cn(
                "flex min-h-11 items-start gap-2 rounded-field border p-3 text-left transition-colors",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base",
                selected ? "border-brand-500 bg-brand-500/10" : "border-border-strong bg-surface-raised hover:border-brand-500",
              )}
            >
              <Icon size={18} aria-hidden="true" className={cn("mt-0.5 shrink-0", selected ? "text-brand-500" : "text-text-muted")} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-text-primary">{MODE_COPY[mode].label}</span>
                <span className="block text-caption text-text-secondary">{MODE_COPY[mode].help}</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-sm text-text-secondary">{KEEPS_USING_NOTE.text}</p>
      <p className="mt-3 text-sm tabular-nums text-text-primary">{moduleCountsText(release.counts)}</p>
      {release.countsTruncated && (
        <p className="text-caption text-semantic-warning">
          <Trans>Contagem parcial: há mais empresas do que o limite lido.</Trans>
        </p>
      )}
      {changedOn && <p className="text-caption tabular-nums text-text-muted">{t`Última mudança em ${changedOn}`}</p>}
      <p className="mt-3 text-sm text-text-secondary">
        <Trans>Para liberar ou bloquear uma empresa, abra a página dela.</Trans>
      </p>
      <Link to="/admin/empresas" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-500 hover:underline">
        <Trans>Ver empresas</Trans>
      </Link>
    </SectionCard>
  );
}

interface AdminModulesViewProps {
  /** `undefined` while loading. */
  modules: ReadonlyArray<AdminModuleRelease> | undefined;
  onSetMode: (module: AdminModuleRelease["module"], mode: ModuleReleaseMode) => Promise<void>;
}

export function AdminModulesView({ modules, onSetMode }: AdminModulesViewProps) {
  const [picked, setPicked] = useState<{ module: AdminModuleRelease["module"]; mode: ModuleReleaseMode } | null>(null);
  const modeLabel = picked ? MODE_COPY[picked.mode].label : "";
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title={t`Módulos`} subtitle={t`Quais empresas podem ligar cada módulo opcional.`} />
      {modules === undefined ? (
        <AdminLoading />
      ) : (
        modules.map((m) => <ModuleCard key={m.module} release={m} onPick={(mode) => setPicked({ module: m.module, mode })} />)
      )}
      <ConfirmActionModal
        open={picked !== null}
        title={t`Mudar para "${modeLabel}"?`}
        confirmLabel={t`Mudar modo`}
        errorFallback={t`Não foi possível alterar o modo geral.`}
        onClose={() => setPicked(null)}
        onConfirm={async () => {
          if (picked) await onSetMode(picked.module, picked.mode);
        }}
      >
        {picked && <p className="text-sm text-text-primary">{MODE_COPY[picked.mode].consequence}</p>}
        <p className="text-sm text-text-secondary">{KEEPS_USING_NOTE.text}</p>
      </ConfirmActionModal>
    </div>
  );
}

export function AdminModulesPage() {
  usePageTitle(t`Administração · Módulos`);
  const data = useQuery(api.platformModules.getModuleReleases, {});
  const setMode = useMutation(api.platformModules.setModuleReleaseMode);
  return (
    <AdminModulesView
      modules={data?.modules}
      onSetMode={async (module, mode) => {
        await setMode({ module, mode });
        toast.success(t`Modo geral do catálogo alterado`);
      }}
    />
  );
}
