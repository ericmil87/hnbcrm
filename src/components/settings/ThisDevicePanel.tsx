import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { CheckCircle2, Download, Smartphone } from "lucide-react";
import { toast } from "sonner";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { SectionCard } from "@/components/ui/SectionCard";
import { InstallIosSteps } from "@/components/pwa/InstallIosSteps";
import { useInstallState } from "@/hooks/useInstallState";
import { PushActivationCard } from "@/components/notifications/PushActivationCard";
import { promptInstall } from "@/lib/pwa/installStore";
import { installHelpKind } from "@/lib/pwa/platform";
import { defineCopy } from "@/i18n/defineCopy";

const HELP = defineCopy(() => ({
  "android-menu": t`No Chrome, abra o menu ⋮ e toque em Instalar app (ou Adicionar à Tela de Início).`,
  "mac-safari": t`No Safari, use Arquivo › Adicionar ao Dock.`,
  "desktop-menu": t`No Chrome ou no Edge, use o ícone de instalar na barra de endereço ou o menu ⋮ › Instalar HNBCRM.`,
}) as const);

/** Settings › Conta › Este aparelho: fixed entry point to install the app (never depends on the invite). */
export function ThisDevicePanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { installed, canPrompt, platform } = useInstallState();
  const kind = installHelpKind({ platform, userAgent: navigator.userAgent, canPrompt, installed });
  const [busy, setBusy] = useState(false);

  const install = async () => {
    setBusy(true);
    try {
      const outcome = await promptInstall();
      if (outcome === "accepted") toast.success(t`App instalado`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionCard
        title={t`Este aparelho`}
        description={t`Instale o HNBCRM para abrir direto da Tela de Início.`}
        icon={<Smartphone size={20} aria-hidden="true" />}
      >
        {kind === "installed" ? (
          <p className="flex items-center gap-2 text-sm text-text-primary">
            <CheckCircle2 size={18} className="text-semantic-success" aria-hidden="true" />
            <Trans>App instalado</Trans>
          </p>
        ) : kind === "prompt" ? (
          <Button size="lg" loading={busy} onClick={install}>
            <Download size={18} aria-hidden="true" />
            <Trans>Instalar app</Trans>
          </Button>
        ) : kind === "ios-safari" || kind === "ios-other" ? (
          <div className="space-y-3">
            {kind === "ios-other" && (
              <p className="text-sm text-text-secondary">
                <Trans>No iPhone, outros navegadores também adicionam pelo Compartilhar (iOS 16.4 ou mais novo). Se não aparecer, abra no Safari.</Trans>
              </p>
            )}
            <InstallIosSteps />
            <p className="text-caption text-text-muted"><Trans>Se já instalou, abra pelo ícone na Tela de Início.</Trans></p>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-text-secondary">{HELP[kind]}</p>
            <p className="text-caption text-text-muted"><Trans>Se já instalou, abra pelo ícone na Tela de Início.</Trans></p>
          </div>
        )}
      </SectionCard>
      <PushActivationCard organizationId={organizationId} hideInstall />
    </div>
  );
}
