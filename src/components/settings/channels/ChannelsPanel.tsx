import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useAction } from "convex/react";
import { Link, useSearchParams } from "react-router";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { usePermissions } from "@/hooks/usePermissions";
import { useOrgModules } from "@/hooks/useOrgModules";
import { PermissionGate } from "@/components/guards/PermissionGate";
import { toast } from "sonner";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Spinner } from "@/components/ui/Spinner";
import { MessageCircle, Plus, ShieldAlert } from "lucide-react";
import { mutationErrorMessage } from "@/lib/errors";
import { FINALIZE_FAILED_TEXT, FINALIZE_WRONG_ORG_HINT, RECONNECT_FLAG_KEY, finalizeMetaAction, metaReturnMessage, safeSession } from "@/lib/metaConnect";
import { MetaPageSelectionModal } from "@/components/settings/MetaPageSelectionModal";
import { ChannelHealthPanel } from "@/components/settings/ChannelHealthPanel";
import type { ChannelConfig } from "./types";
import { copyToClipboard } from "./copyToClipboard";
import { ChannelConnectCard } from "./ChannelConnectCard";
import { useCreateManagedChannel } from "./useConnectActions";
import { ChannelEditForm } from "./ChannelEditForm";
import { Modal } from "@/components/ui/Modal";
import { VOCAB } from "@/lib/vocab";
import { ChannelCard } from "./ChannelCard";
import { ChannelLimitCta } from "./ChannelLimitCta";
import { BridgeQrModal } from "./BridgeQrModal";
import { MemberScopeCard } from "@/components/settings/MemberScopeCard";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PRIVATE_CONTACTS_COPY } from "@/lib/privateContactsUi";
import { PrivateContactsCard } from "@/components/settings/PrivateContactsCard";
import { canEditChannelOwners } from "@/lib/memberScopeUi";
import { trackAfter } from "@/lib/analytics/after";
import { track } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

export function ChannelsPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can, role } = usePermissions(organizationId);
  const canManage = can("settings", "manage");
  // A carteira restringe o papel `agent`: mesmo com settings:manage ele não liga nem desliga.
  const canToggleMemberScope = canEditChannelOwners(role, canManage);

  const [showForm, setShowForm] = useState(false);
  const [editingConfig, setEditingConfig] = useState<ChannelConfig | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<Id<"channelConfigs"> | null>(null);
  const [testingId, setTestingId] = useState<Id<"channelConfigs"> | null>(null);
  const [qrConfig, setQrConfig] = useState<ChannelConfig | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const { modules } = useOrgModules(organizationId);
  const metaEnabled = modules.metaMessaging;

  const allConfigs = useQuery(api.channelConfigs.getChannelConfigs, { organizationId }) as
    | (ChannelConfig | { channel: "instagram" | "messenger" })[]
    | undefined;
  // WhatsApp (oficial e por QR code) segue no fluxo de sempre; Instagram/Messenger ficam em InstagramPanel.
  const configs = allConfigs?.filter((c): c is ChannelConfig => c.channel === "whatsapp");
  const metaNotActive = (allConfigs ?? []).filter(
    (c) => c.channel !== "whatsapp" && (c as { status?: string }).status !== "active"
  ).length;

  // Volta do OAuth da Meta: /app/configuracoes?secao=channels&meta=<code>[&pendente=<id>].
  const [searchParams, setSearchParams] = useSearchParams();
  const metaCode = searchParams.get("meta");
  const pendingId = searchParams.get("pendente");
  useEffect(() => {
    if (!metaCode || metaCode === "selecionar") return;
    const reconnecting = metaCode === "ok" && safeSession.get(RECONNECT_FLAG_KEY) === "1";
    safeSession.remove(RECONNECT_FLAG_KEY);
    const message = metaReturnMessage(metaCode, reconnecting);
    if (message) {
      // `id` evita toast duplicado no StrictMode.
      const opts = { id: `meta-${metaCode}` };
      if (message.kind === "success") toast.success(message.text, opts);
      else if (message.kind === "info") toast.info(message.text, opts);
      else toast.error(message.text, opts);
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("meta");
        next.delete("pendente");
        // Conectado: as contas moram em "Instagram e Messenger".
        if (metaCode === "ok") next.set("secao", "instagram");
        return next;
      },
      { replace: true }
    );
  }, [metaCode, setSearchParams]);

  // Novo fluxo: a Meta volta com ?meta=finalizar&state=<nonce>; o usuário autenticado finaliza.
  const finalizeMetaOAuth = useAction(api.metaMessaging.finalizeMetaOAuth);
  const startMetaConnect = useAction(api.metaMessaging.startMetaConnect);
  const metaState = searchParams.get("state");
  const finalizeStarted = useRef<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeError, setFinalizeError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [finalizedPendingId, setFinalizedPendingId] = useState<Id<"metaOAuthPending"> | null>(null);
  useEffect(() => {
    if (metaCode !== "finalizar" || !metaState) return;
    if (finalizeStarted.current === metaState) return;
    finalizeStarted.current = metaState;
    const state = metaState;
    setFinalizing(true);
    setFinalizeError(false);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("meta");
        next.delete("state");
        return next;
      },
      { replace: true }
    );
    void (async () => {
      try {
        const result = await finalizeMetaOAuth({ organizationId, state });
        const reconnecting = result.code === "ok" && safeSession.get(RECONNECT_FLAG_KEY) === "1";
        safeSession.remove(RECONNECT_FLAG_KEY);
        const action = finalizeMetaAction(result, reconnecting);
        if (action.type === "select") {
          setFinalizedPendingId(action.pendingId as Id<"metaOAuthPending">);
        } else {
          const { kind, text } = action.message;
          if (kind === "success") toast.success(text);
          else if (kind === "info") toast.info(text);
          else toast.error(text);
          if (kind === "success") {
            if (!reconnecting) track("channel_connected", { channel: "meta" });
            setSearchParams(
              (prev) => {
                const next = new URLSearchParams(prev);
                next.set("secao", "instagram");
                return next;
              },
              { replace: true }
            );
          }
        }
      } catch {
        setFinalizeError(true);
        toast.error(FINALIZE_FAILED_TEXT);
      } finally {
        setFinalizing(false);
      }
    })();
  }, [metaCode, metaState, organizationId, finalizeMetaOAuth, setSearchParams]);

  const retryMetaConnect = async () => {
    setRetrying(true);
    try {
      const { url } = await startMetaConnect({ organizationId });
      track("channel_connect_started", { channel: "meta" });
      window.location.href = url;
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível iniciar a conexão com a Meta`));
      setRetrying(false);
    }
  };

  const closeSelection = useCallback(() => {
    setFinalizedPendingId(null);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("meta");
        next.delete("pendente");
        return next;
      },
      { replace: true }
    );
  }, [setSearchParams]);

  const createChannelConfig = useAction(api.channelConfigs.createChannelConfig);
  const updateChannelConfig = useAction(api.channelConfigs.updateChannelConfig);
  const createManagedChannel = useCreateManagedChannel();
  const setChannelConfigStatus = useMutation(api.channelConfigs.setChannelConfigStatus);
  const deleteChannelConfig = useMutation(api.channelConfigs.deleteChannelConfig);
  const checkChannelHealth = useAction(api.channelConfigs.checkChannelHealth);

  const openCreateForm = () => {
    setEditingConfig(null);
    setShowForm(true);
  };

  const openEditForm = (config: ChannelConfig) => {
    setEditingConfig(config);
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingConfig(null);
  };

  const handleToggleStatus = (config: ChannelConfig) => {
    const nextStatus = config.status === "active" ? "disabled" : "active";
    toast.promise(setChannelConfigStatus({ configId: config._id, status: nextStatus }), {
      loading: nextStatus === "active" ? t`Ativando número...` : t`Desativando número...`,
      success: nextStatus === "active" ? t`Número ativado` : t`Número desativado`,
      error: t`Não foi possível atualizar status do número.`,
    });
  };

  const handleTogglePhoneNotifications = (config: ChannelConfig) => {
    const next = !(config.bridgePhoneNotifications ?? true);
    toast.promise(updateChannelConfig({ configId: config._id, bridgePhoneNotifications: next }), {
      loading: t`Atualizando…`,
      success: next ? t`Notificações no celular ativadas` : t`Notificações no celular desativadas`,
      error: t`Não foi possível atualizar as notificações no celular.`,
    });
  };

  const handleDelete = (configId: Id<"channelConfigs">) => {
    const deleted = deleteChannelConfig({ configId });
    trackAfter(deleted, "channel_disconnected", { channel: "whatsapp" });
    toast.promise(deleted, {
      loading: t`Excluindo número…`,
      success: t`Número desconectado`,
      error: t`Não foi possível excluir número.`,
    });
    setConfirmDeleteId(null);
  };

  const handleTestConnection = async (config: ChannelConfig) => {
    setTestingId(config._id);
    try {
      const result = await checkChannelHealth({ configId: config._id });
      if (result.ok) {
        if (config.provider === "bridge") {
          const numeroBridge = result.displayPhoneNumber;
          toast.success(numeroBridge ? t`Conectado (${numeroBridge})` : t`Conectado`);
        } else {
          const nomeConta = result.verifiedName ?? config.displayName;
          const numeroMeta = String(result.displayPhoneNumber ?? config.phoneNumberId);
          toast.success(t`Conectado: ${nomeConta} (${numeroMeta})`);
        }
      } else {
        toast.error(result.error ?? t`Não foi possível testar a conexão.`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t`Não foi possível testar a conexão.`);
    } finally {
      setTestingId(null);
    }
  };

  const handleCopy = async (field: string, value: string, message: string) => {
    await copyToClipboard(value, message);
    setCopiedField(field);
    setTimeout(() => setCopiedField((current) => (current === field ? null : current)), 2000);
  };

  return (
    <div className="space-y-6">
      <ChannelLimitCta organizationId={organizationId} canView={can("settings", "view")} />
      {finalizing && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-card border border-border bg-surface-raised p-4 text-sm text-text-secondary"
        >
          <Spinner size="sm" />
          <Trans>Concluindo a conexão com a Meta…</Trans>
        </div>
      )}
      {finalizeError && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-card border border-semantic-error/30 bg-semantic-error/10 p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-text-primary">
            {FINALIZE_FAILED_TEXT} {FINALIZE_WRONG_ORG_HINT}
          </p>
          <Button
            variant="secondary"
            className="min-h-11 shrink-0"
            disabled={retrying}
            onClick={() => void retryMetaConnect()}
          >
            <Trans>Conectar de novo</Trans>
          </Button>
        </div>
      )}
      {metaNotActive > 0 && (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-card border border-semantic-warning/30 bg-semantic-warning/10 p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-text-primary">
            {metaNotActive === 1
              ? t`Uma conta do Instagram ou Messenger não está ativa.`
              : t`${metaNotActive} contas do Instagram ou Messenger não estão ativas.`}
          </p>
          <Link to="?secao=instagram" className="inline-flex min-h-11 items-center font-medium text-brand-500 underline hover:text-brand-400">
            <Trans>Reconectar em Instagram e Messenger</Trans>
          </Link>
        </div>
      )}

      {canToggleMemberScope && <MemberScopeCard organizationId={organizationId} enabled={modules.memberScope} />}
      {canToggleMemberScope && (
        // Uma leitura que falha (resumo) derruba só este cartão, não o painel de números.
        <ErrorBoundary fallback={<Card><p className="text-sm text-text-muted">{PRIVATE_CONTACTS_COPY.name}: {PRIVATE_CONTACTS_COPY.summaryLoadError}</p></Card>}>
          <PrivateContactsCard
            organizationId={organizationId}
            enabled={modules.privateContacts}
            memberScopeOn={modules.memberScope}
            whatsappCount={configs?.length ?? 0}
          />
        </ErrorBoundary>
      )}

      <Card>
        <div className="flex items-start justify-between gap-3 mb-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-500/10">
              <MessageCircle size={20} className="text-brand-500" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-text-primary"><Trans>Números de WhatsApp</Trans></h3>
              <p className="text-sm text-text-secondary">
                <Trans>Conecte números de WhatsApp pelo WhatsApp oficial (Meta) ou por QR code.</Trans>
              </p>
            </div>
          </div>
          <PermissionGate organizationId={organizationId} category="settings" level="manage">
            <Button onClick={openCreateForm} size="md">
              <Plus size={18} />
              <Trans>Conectar número</Trans>
            </Button>
          </PermissionGate>
        </div>

        {!canManage && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-surface-sunken px-3.5 py-2.5 text-sm text-text-secondary">
            <ShieldAlert size={16} className="text-text-muted shrink-0" />
            <Trans>Você tem acesso somente leitura a esta seção.</Trans>
          </div>
        )}

        {configs === undefined && (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        )}

        {configs && configs.length === 0 && (
          <p className="text-text-secondary py-4"><Trans>Nenhum número de WhatsApp conectado ainda.</Trans></p>
        )}

        {configs && configs.length > 0 && (
          <div className="space-y-3">
            {configs.map((config) => (
              <ChannelCard
                key={config._id}
                organizationId={organizationId}
                config={config}
                testing={testingId === config._id}
                copiedField={copiedField}
                onTest={() => handleTestConnection(config)}
                onEdit={() => openEditForm(config)}
                onToggle={() => handleToggleStatus(config)}
                onTogglePhoneNotifications={() => handleTogglePhoneNotifications(config)}
                onDelete={() => setConfirmDeleteId(config._id)}
                onShowQr={() => setQrConfig(config)}
                onCopy={handleCopy}
              />
            ))}
          </div>
        )}

        {configs && configs.length > 0 && <ChannelHealthPanel organizationId={organizationId} />}
      </Card>

      <ConfirmDialog
        open={!!confirmDeleteId}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={() => {
          if (confirmDeleteId) handleDelete(confirmDeleteId);
        }}
        title={t`Desconectar número`}
        description={t`Tem certeza que deseja desconectar este número de WhatsApp? Conversas em andamento pararão de receber mensagens e esta ação não pode ser desfeita.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />

      {metaEnabled && canManage && (finalizedPendingId || (metaCode === "selecionar" && pendingId)) && (
        <MetaPageSelectionModal
          organizationId={organizationId}
          pendingId={(finalizedPendingId ?? pendingId) as Id<"metaOAuthPending">}
          onClose={closeSelection}
        />
      )}

      {showForm && (
        <Modal
          open
          onClose={closeForm}
          title={editingConfig ? t`Editar número` : VOCAB.connectNumber}
        >
          {editingConfig ? (
            <ChannelEditForm
              organizationId={organizationId}
              config={editingConfig}
              onClose={closeForm}
              createChannelConfig={createChannelConfig}
              updateChannelConfig={updateChannelConfig}
              createManagedChannel={createManagedChannel}
            />
          ) : (
            <ChannelConnectCard
              organizationId={organizationId}
              onConnected={closeForm}
              onClose={closeForm}
            />
          )}
        </Modal>
      )}

      {qrConfig && (
        <BridgeQrModal organizationId={organizationId} config={qrConfig} onClose={() => setQrConfig(null)} />
      )}
    </div>
  );
}
