import { useState } from "react";
import { toast } from "sonner";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Trans } from "@lingui/react/macro";
import { t } from "@lingui/core/macro";
import { Button } from "@/components/ui/Button";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Spinner } from "@/components/ui/Spinner";
import { QrRiskNotice } from "./QrRiskNotice";
import type {
  ChannelConfig,
  CreateChannelConfigFn,
  CreateManagedChannelFn,
  UpdateChannelConfigFn,
} from "./types";

/** Servidor gerenciado do HNBCRM: quando existe, criar o número não pede URL nem token. */
export interface QrConnectDefaults {
  managedAvailable: boolean;
  managedGatewayUrl?: string | null;
}

/** De onde vem a conexão: servidor do HNBCRM, servidor próprio (criar) ou conexão que já existe. */
type Source = "managed" | "own" | "existing";

interface QrCodeConnectFormProps {
  organizationId: Id<"organizations">;
  /** Edição de um número existente; sem isso é um número novo. */
  config: ChannelConfig | null;
  /** `undefined` enquanto carrega. */
  defaults: QrConnectDefaults | undefined;
  onClose: () => void;
  createChannelConfig: CreateChannelConfigFn;
  updateChannelConfig: UpdateChannelConfigFn;
  createManagedChannel: CreateManagedChannelFn;
  /** Número novo criado: segue para o passo de conexão. */
  onCreated?: (configId: Id<"channelConfigs">) => void;
  onBack?: () => void;
  /**
   * IA da org ligada e sem o aceite da IA no QR code: o aceite de banimento também libera a IA
   * neste tipo de número (`grant` = `aiSettings.setBridgeAiAck`, auditado). Só roda depois do
   * clique em "Conectar número" com a caixa marcada e com o número criado.
   */
  aiAck?: { grant: () => Promise<unknown> };
}

/**
 * Formulário do WhatsApp por QR code. Número novo: aviso de risco com aceite e "Conectar número"
 * (os campos manuais ficam no bloco "Configuração manual (avançado)"). Edição: nome e, no bloco
 * avançado, os dados da conexão (segredos sempre mascarados).
 */
export function QrCodeConnectForm({
  organizationId,
  config,
  defaults,
  onClose,
  createChannelConfig,
  updateChannelConfig,
  createManagedChannel,
  onCreated,
  onBack,
  aiAck,
}: QrCodeConnectFormProps) {
  const isEditing = !!config;
  const managedAvailable = defaults?.managedAvailable ?? false;
  const [sourceOverride, setSourceOverride] = useState<Source | null>(null);
  const source: Source = sourceOverride ?? (managedAvailable ? "managed" : "existing");
  const [form, setForm] = useState(() => ({
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (enviado ao servidor)
    displayName: config?.displayName ?? "WhatsApp",
    bridgeBaseUrl: config?.bridgeBaseUrl ?? "",
    bridgeInstanceId: config?.bridgeInstanceId ?? "",
    bridgeToken: "",
    adminToken: "",
  }));
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [saving, setSaving] = useState(false);

  // Editar um número que já existe não pede o aceite de novo.
  const needsRiskAck = !isEditing;

  const finish = async (id?: Id<"channelConfigs">) => {
    // Número novo com a IA ligada: o mesmo aceite libera a IA no QR code (porta própria, auditada).
    if (id && aiAck && riskAccepted) {
      try {
        await aiAck.grant();
        toast.success(t`A IA também vai responder neste número`);
      } catch (error) {
        toast.error(
          error instanceof Error && error.message
            ? error.message
            : t`Não foi possível liberar a IA neste número. Libere em Recursos da IA.`,
        );
      }
    }
    if (id && onCreated) onCreated(id);
    else onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsRiskAck && !riskAccepted) {
      toast.error(t`Aceite o aviso de risco para conectar por QR code.`);
      return;
    }
    setSaving(true);
    try {
      if (isEditing && config) {
        await toast.promise(
          updateChannelConfig({
            configId: config._id,
            displayName: form.displayName,
            bridgeBaseUrl: form.bridgeBaseUrl,
            bridgeInstanceId: form.bridgeInstanceId,
            bridgeToken: form.bridgeToken ? form.bridgeToken : undefined,
          }),
          {
            loading: t`Salvando alterações…`,
            success: t`Número atualizado`,
            error: (error) => (error instanceof Error ? error.message : t`Não foi possível atualizar o número.`),
          }
        ).unwrap();
        await finish();
      } else if (source === "existing") {
        const id = await toast.promise(
          createChannelConfig({
            organizationId,
            channel: "whatsapp",
            provider: "bridge",
            displayName: form.displayName,
            bridgeBaseUrl: form.bridgeBaseUrl,
            bridgeInstanceId: form.bridgeInstanceId,
            bridgeToken: form.bridgeToken,
          }),
          {
            loading: t`Conectando número…`,
            success: t`Número adicionado`,
            error: (error) => (error instanceof Error ? error.message : t`Não foi possível conectar o número.`),
          }
        ).unwrap();
        await finish(id);
      } else {
        const id = await toast.promise(
          createManagedChannel({
            organizationId,
            displayName: form.displayName,
            ...(source === "managed"
              ? { useManagedGateway: true }
              : { bridgeBaseUrl: form.bridgeBaseUrl, adminToken: form.adminToken }),
          }),
          {
            loading: t`Conectando número…`,
            success: t`Número adicionado`,
            error: (error) => (error instanceof Error ? error.message : t`Não foi possível conectar o número.`),
          }
        ).unwrap();
        await finish(id);
      }
    } catch {
      // toast.promise já mostrou o erro
    } finally {
      setSaving(false);
    }
  };

  // Evita piscar: o padrão depende de haver servidor do HNBCRM.
  if (!isEditing && defaults === undefined) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  const sourceOptions = [
    ...(managedAvailable ? [{ value: "managed", label: t`Servidor do HNBCRM` }] : []),
    { value: "own", label: t`Criar no meu servidor` },
    { value: "existing", label: t`Conexão existente` },
  ];

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {needsRiskAck && (
        <QrRiskNotice accepted={riskAccepted} onAcceptedChange={setRiskAccepted} aiAlsoAnswers={!!aiAck} />
      )}

      <Input
        label={t`Nome de exibição`}
        type="text"
        value={form.displayName}
        onChange={(e) => setForm({ ...form, displayName: e.target.value })}
        placeholder={t`ex.: WhatsApp vendas (QR code)`}
        required
      />

      <CollapsibleSection title={t`Configuração manual (avançado)`} defaultOpen={isEditing || !managedAvailable || source !== "managed"}>
        <div className="space-y-4">
          {!isEditing && (
            <SegmentedControl
              ariaLabel={t`Origem da conexão`}
              value={source}
              onValueChange={(v) => setSourceOverride(v as Source)}
              options={sourceOptions}
              className="w-full"
            />
          )}

          {!isEditing && source === "managed" && (
            <p className="text-xs text-text-secondary">
              <Trans>A conexão será criada automaticamente no Servidor do HNBCRM, sem URL nem token para configurar.</Trans>
            </p>
          )}

          {(isEditing || source !== "managed") && (
            <Input
              label={t`URL do servidor de conexão`}
              type="text"
              value={form.bridgeBaseUrl}
              onChange={(e) => setForm({ ...form, bridgeBaseUrl: e.target.value })}
              // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
              placeholder="ex: https://wa-gw.seudominio.com.br"
              required
            />
          )}

          {(isEditing || source === "existing") && (
            <>
              <Input
                label={t`ID da conexão`}
                type="text"
                value={form.bridgeInstanceId}
                onChange={(e) => setForm({ ...form, bridgeInstanceId: e.target.value })}
                // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                placeholder="ex: org_minhaempresa"
                required={!isEditing}
                disabled={isEditing}
              />
              <Input
                label={t`Token da conexão`}
                type="password"
                autoComplete="new-password"
                value={form.bridgeToken}
                onChange={(e) => setForm({ ...form, bridgeToken: e.target.value })}
                placeholder={isEditing ? t`•••• (cole para substituir)` : t`Token da conexão`}
                required={!isEditing}
              />
              {isEditing && (
                <p className="-mt-2 text-[13px] text-text-muted">
                  <Trans>O ID da conexão não pode ser alterado. Deixe o token em branco para manter o atual; ele fica
                  sempre mascarado.</Trans>
                </p>
              )}
            </>
          )}

          {!isEditing && source === "own" && (
            <>
              <Input
                label={t`Token de administrador do servidor`}
                type="password"
                autoComplete="new-password"
                value={form.adminToken}
                onChange={(e) => setForm({ ...form, adminToken: e.target.value })}
                placeholder={t`Token de administração do servidor`}
                required
              />
              <p className="-mt-2 text-[13px] text-text-muted">
                <Trans>Usado só uma vez para criar a conexão. Não é armazenado.</Trans>
              </p>
            </>
          )}
        </div>
      </CollapsibleSection>

      <div className="flex gap-2 pt-2">
        <Button type="button" variant="secondary" onClick={onBack ?? onClose} className="flex-1">
          {onBack ? <Trans>Voltar</Trans> : <Trans>Cancelar</Trans>}
        </Button>
        <Button type="submit" className="flex-1" disabled={saving || (needsRiskAck && !riskAccepted)}>
          {saving ? <Trans>Salvando…</Trans> : isEditing ? <Trans>Salvar</Trans> : <Trans>Conectar número</Trans>}
        </Button>
      </div>
    </form>
  );
}
