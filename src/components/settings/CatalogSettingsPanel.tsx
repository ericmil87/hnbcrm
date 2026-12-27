import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { Package } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CatalogSettingsSections } from "@/components/catalog/settings/CatalogSettingsSections";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SectionCard } from "@/components/ui/SectionCard";
import { Switch } from "@/components/ui/Switch";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePermissions } from "@/hooks/usePermissions";
import { mutationErrorMessage } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";

/** Liga e desliga o módulo de catálogo (desligar não apaga nada) e, ligado, mostra o resto das configurações. */
export function CatalogSettingsPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { modules, isLoading } = useOrgModules(organizationId);
  const { can } = usePermissions(organizationId);
  const setOrgModules = useMutation(api.orgModules.setOrgModules);
  const navigate = useNavigate();
  // A liberação decide se dá para ligar e, com o módulo ligado, se desligar tem volta.
  const releases = useQuery(api.orgModules.getModuleReleases, !isLoading ? { organizationId } : "skip");
  const settings = useQuery(api.catalogSettings.getSettings, modules.catalog ? { organizationId } : "skip");
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const canManage = can("settings", "manage");
  const unavailable = !modules.catalog && releases?.catalog === false;

  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      await setOrgModules({ organizationId, modules: { catalog: next } });
      toast.success(next ? t`Catálogo ligado` : t`Catálogo desligado`);
      return true;
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível alterar o módulo.`));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // O servidor não deixaria religar (sem liberação, bloqueada ou modo fechado): pergunta antes de desligar.
  const change = (next: boolean) => {
    if (!next && releases?.catalog === false) setConfirmOff(true);
    else void toggle(next);
  };

  // Sem liberação a seção some junto com o módulo: volta ao início das Configurações. A troca de painel já pode ter
  // desmontado este componente quando a mutação responde; o `navigate` continua valendo.
  const turnOffForGood = async () => {
    if (await toggle(false)) navigate(TAB_ROUTES.settings, { replace: true });
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title={t`Produtos e serviços`}
        description={t`Cadastre ou importe o que você vende, com preço fixo, a partir de um valor ou sob consulta. Desligar esconde a tela e mantém os dados.`}
        icon={<Package size={20} aria-hidden="true" />}
      >
        {unavailable ? (
          <p className="text-sm text-text-secondary">
            <Trans>O catálogo ainda não está disponível para esta organização.</Trans>
          </p>
        ) : (
          <Switch
            label={t`Usar o catálogo nesta organização`}
            checked={modules.catalog}
            onCheckedChange={change}
            disabled={!canManage || busy || isLoading || !releases || (modules.catalog && !settings)}
          />
        )}
        {modules.catalog && (
          <p className="mt-1 text-sm">
            <Link className="inline-flex min-h-11 items-center text-brand-500 underline" to={TAB_ROUTES.catalog}>
              <Trans>Abrir produtos e serviços</Trans>
            </Link>
          </p>
        )}
        {!canManage && !unavailable && (
          <p className="mt-3 text-xs text-text-muted">
            <Trans>Só administradores podem ligar ou desligar módulos.</Trans>
          </p>
        )}
      </SectionCard>
      {modules.catalog &&
        (settings ? <CatalogSettingsSections organizationId={organizationId} settings={settings} /> : null)}
      <ConfirmDialog
        open={confirmOff}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => void turnOffForGood()}
        title={t`Desligar o catálogo?`}
        description={t`Os dados são mantidos, mas esta organização não poderá religar o catálogo sozinha: no momento ele não está liberado para ela.`}
        confirmLabel={t`Desligar`}
      />
    </div>
  );
}
