import { useInlineCrud } from "@/hooks/useInlineCrud";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useState } from "react";
import { useQuery, useMutation, useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { toast } from "sonner";
import { ConvexError } from "convex/values";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ApiKeyRevealModal } from "@/components/ui/ApiKeyRevealModal";
import { Spinner } from "@/components/ui/Spinner";
import { track } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { formatLocale } from "@/i18n/formatLocale";
import { Trans } from "@lingui/react/macro";
import { ApiKeyCreateForm, type ApiKeyFormMember, type ApiKeyFormValues } from "./ApiKeyCreateForm";
import { memberPermissions } from "../../../../convex/lib/apiKeyModel";

const EMPTY_FORM = {};

/** Chave antiga sem `actsAs` segue o tipo do membro (IA = agente; humano = pessoa), como o servidor. */
function actsAsOf(key: { actsAs?: "agent" | "person"; teamMemberType?: "human" | "ai" | null }): "agent" | "person" {
  if (key.teamMemberType === "ai") return "agent";
  return key.actsAs ?? "person";
}

/** Mensagem do servidor quando é um ConvexError de texto (regra de negócio, já em PT-BR); senão o texto padrão. */
export function apiKeyErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && typeof error.data === "string" && error.data.trim()) return error.data;
  return fallback;
}

export function ApiKeysPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const {
    showForm: showCreateApiKey,
    confirmDeleteId: confirmRevokeId,
    openForm,
    cancel,
    saved,
    askDelete,
    cancelDelete,
  } = useInlineCrud(EMPTY_FORM);
  const [revealedApiKey, setRevealedApiKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const { modules } = useOrgModules(organizationId);

  const apiKeys = useQuery(api.apiKeys.listApiKeysWithMembers, {
    organizationId,
  });

  const teamMembers = useQuery(api.teamMembers.getTeamMembers, {
    organizationId,
  });

  const currentMember = useQuery(api.teamMembers.getCurrentTeamMember, { organizationId });

  const createApiKey = useAction(api.nodeActions.createApiKey);
  const revokeApiKey = useMutation(api.apiKeys.revokeApiKey);

  // Chave API para membro removido nasceria morta (a autenticação recusa). Pessoas e agentes de IA.
  const members: ApiKeyFormMember[] = (teamMembers ?? [])
    .filter((m: any) => !m.removed)
    .map((m: any) => ({ _id: m._id, name: m.name, type: m.type === "ai" ? "ai" : "human", role: m.role, permissions: m.permissions }));

  const handleCreateApiKey = async (values: ApiKeyFormValues) => {
    setSubmitting(true);
    try {
      const result = await createApiKey({
        organizationId,
        teamMemberId: values.teamMemberId as Id<"teamMembers">,
        name: values.name,
        expiresAt: values.expiresAt,
        preset: values.preset,
        actsAs: values.actsAs,
        ...(values.actsAs === "person" ? { confirmActsAsPerson: values.confirmActsAsPerson } : {}),
      });

      setRevealedApiKey(result.apiKey);
      track("api_key_created");
      saved();
    } catch (error) {
      toast.error(apiKeyErrorMessage(error, t`Não foi possível criar a chave de integração.`));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (apiKeyId: string) => {
    try {
      await revokeApiKey({
        apiKeyId: apiKeyId as Id<"apiKeys">,
        organizationId,
      });
      toast.success(t`Chave revogada`);
      cancelDelete();
    } catch (error) {
      toast.error(apiKeyErrorMessage(error, t`Não foi possível revogar a chave.`));
    }
  };

  return (
    <Card>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold text-text-primary"><Trans>Chaves de integração</Trans></h3>
        <Button onClick={() => openForm()}>
          <Trans>Criar chave</Trans>
        </Button>
      </div>

      {!apiKeys && (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      )}

      {apiKeys && apiKeys.length > 0 ? (
        <div className="space-y-3">
          {apiKeys.map((key: any) => {
            const criadaPor = key.createdByName;
            const criadaEm = new Date(key.createdAt).toLocaleDateString(formatLocale());
            const ultimoUso = key.lastUsed ? new Date(key.lastUsed).toLocaleDateString(formatLocale()) : null;
            const expiraEm = key.expiresAt ? new Date(key.expiresAt).toLocaleDateString(formatLocale()) : null;
            return (
            <div key={key._id} className="flex flex-col sm:flex-row sm:items-center justify-between p-3 bg-surface-sunken rounded-lg gap-3">
              <div className="min-w-0 flex-1">
                <h4 className="font-medium text-text-primary">{key.name}</h4>
                <p className="text-sm text-text-secondary">
                  {key.teamMemberName && <span className="text-text-muted">{key.teamMemberName} &bull; </span>}
                  {key.createdByName && key.createdBy !== key.teamMemberId && (
                    <span className="text-text-muted"><Trans>Criada por {criadaPor}</Trans> &bull; </span>
                  )}
                  <Trans>Criada em {criadaEm}</Trans>
                  {ultimoUso && t` \u2022 Último uso ${ultimoUso}`}
                  {expiraEm && t` \u2022 Expira ${expiraEm}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
                {key.readOnly && <Badge variant="info"><Trans>Somente leitura</Trans></Badge>}
                {actsAsOf(key) === "person" ? (
                  <Badge variant="warning"><Trans>Age como pessoa</Trans></Badge>
                ) : (
                  <Badge><Trans>Agente</Trans></Badge>
                )}
                <Badge variant={key.isActive ? "success" : "default"}>
                  {key.isActive ? <Trans>Ativa</Trans> : <Trans>Revogada</Trans>}
                </Badge>
                {key.isActive && (
                  <button
                    onClick={() => askDelete(key._id)}
                    className="min-h-11 px-2 text-sm text-semantic-error hover:text-semantic-error/80"
                  >
                    <Trans>Revogar</Trans>
                  </button>
                )}
              </div>
            </div>
            );
          })}
        </div>
      ) : apiKeys ? (
        <p className="text-text-secondary"><Trans>Nenhuma chave de integração criada.</Trans></p>
      ) : null}

      <ConfirmDialog
        open={!!confirmRevokeId}
        onClose={() => cancelDelete()}
        onConfirm={() => {
          if (confirmRevokeId) handleRevoke(confirmRevokeId);
        }}
        title={t`Revogar chave de integração`}
        description={t`Tem certeza que deseja revogar esta chave? Todas as integrações que a utilizam pararão de funcionar imediatamente.`}
        confirmLabel={t`Revogar`}
        variant="danger"
      />

      <Modal
        open={showCreateApiKey}
        onClose={() => cancel()}
        title={t`Criar chave de integração`}
      >
        <ApiKeyCreateForm
          members={members}
          currentMemberId={currentMember?._id}
          canChooseMember={currentMember?.role === "admin"}
          creatorPermissions={currentMember ? memberPermissions(currentMember) : undefined}
          catalogEnabled={modules.catalog}
          submitting={submitting}
          onSubmit={handleCreateApiKey}
          onCancel={() => cancel()}
        />
      </Modal>

      {revealedApiKey && (
        <ApiKeyRevealModal
          open={!!revealedApiKey}
          onClose={() => setRevealedApiKey(null)}
          apiKey={revealedApiKey}
        />
      )}
    </Card>
  );
}

