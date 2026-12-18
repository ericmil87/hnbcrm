import { useAction } from "convex/react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Switch } from "@/components/ui/Switch";
import { usePermissions } from "@/hooks/usePermissions";
import { t } from "@lingui/core/macro";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
const TITLE = "Transcrever áudios automaticamente";

/** Apresentação do toggle: sem permissão vira um selo "Ativado/Desativado". */
export function TranscriptionToggleView({
  checked,
  onToggle,
  canManage,
  description = t`Transcreve os áudios recebidos dos contatos e os enviados pela equipe. A transcrição fica no histórico e o Atendente IA a lê.`,
  busy,
}: {
  checked: boolean;
  onToggle: () => void;
  canManage: boolean;
  /** `null` esconde a descrição. */
  description?: string | null;
  busy?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-base p-2.5">
      <div className="min-w-0">
        <span className="text-sm text-text-primary">{TITLE}</span>
        {description && <p className="mt-0.5 text-xs text-text-muted">{description}</p>}
      </div>
      {canManage ? (
        <Switch checked={checked} onCheckedChange={onToggle} label={TITLE} hideLabel disabled={busy} />
      ) : (
        <Badge variant={checked ? "success" : "default"}>{checked ? t`Ativado` : t`Desativado`}</Badge>
      )}
    </div>
  );
}

/**
 * Transcrição automática de áudio de UM canal (campo `autoTranscribeAudio` de
 * `channelConfigs`, via `updateChannelConfig`). Usado em Recursos da IA e no
 * cartão do número.
 */
export function ChannelTranscriptionToggle({
  organizationId,
  configId,
  checked,
  description,
}: {
  organizationId: Id<"organizations">;
  configId: Id<"channelConfigs">;
  checked: boolean;
  description?: string | null;
}) {
  const updateChannelConfig = useAction(api.channelConfigs.updateChannelConfig);
  const { can } = usePermissions(organizationId);
  const onToggle = () => {
    const next = !checked;
    toast.promise(updateChannelConfig({ configId, autoTranscribeAudio: next }), {
      loading: t`Atualizando…`,
      success: next ? t`Transcrição automática ativada` : t`Transcrição automática desativada`,
      error: t`Não foi possível atualizar transcrição automática.`,
    });
  };
  return (
    <TranscriptionToggleView
      checked={checked}
      onToggle={onToggle}
      canManage={can("settings", "manage")}
      description={description}
    />
  );
}
