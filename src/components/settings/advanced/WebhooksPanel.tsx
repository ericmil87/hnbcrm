import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { useInlineCrud } from "@/hooks/useInlineCrud";
import { useNow } from "@/hooks/useNow";
import { usePermissions } from "@/hooks/usePermissions";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Spinner } from "@/components/ui/Spinner";
import { track } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { mutationErrorMessage } from "@/lib/errors";
import { webhookUrlError } from "@/lib/webhookUi";
import { Checkbox } from "@/components/ui/Checkbox";
import { WebhookEventPicker } from "./WebhookEventPicker";
import { WebhookListView, type WebhookItem } from "./WebhookList";
import { WebhookSecretModal, type WebhookSecretMode } from "./WebhookSecretModal";
import { WebhookDeliveriesSheet } from "./WebhookDeliveries";

// Webhook novo nasce com "Mascarar dados pessoais" ligado (`redactPii`); os antigos ficam como estão até alguém ligar.
const EMPTY_FORM = { name: "", url: "", events: [] as string[], redactPii: true };

export function WebhooksPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { showForm, editingId, form, startCreate, startEdit, cancel, saved, patchForm, askDelete, cancelDelete, confirmDeleteId } =
    useInlineCrud(EMPTY_FORM);
  const { can } = usePermissions(organizationId);
  const canManage = can("settings", "manage");
  const now = useNow();

  const webhooks = useQuery(api.webhooks.getWebhooks, { organizationId });
  const createWebhook = useAction(api.webhooks.createWebhookWithSecret);
  const updateWebhook = useMutation(api.webhooks.updateWebhook);
  const deleteWebhook = useMutation(api.webhooks.deleteWebhook);
  const rotateSecret = useAction(api.webhooks.rotateWebhookSecret);
  const revealSecret = useAction(api.webhooks.revealWebhookSecret);
  const sendTest = useAction(api.webhookDeliveryNode.sendTestWebhook);

  const [urlError, setUrlError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [secretView, setSecretView] = useState<{ secret: string; mode: WebhookSecretMode } | null>(null);
  const [historyOf, setHistoryOf] = useState<WebhookItem | null>(null);
  const [rotateOf, setRotateOf] = useState<WebhookItem | null>(null);

  const editingOriginalUrl = editingId ? webhooks?.find((w) => w._id === editingId)?.url : undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const err = webhookUrlError(form.url, editingOriginalUrl);
    setUrlError(err);
    if (err) return;
    const events = form.events;
    if (events.length === 0) {
      toast.error(t`Escolha ao menos um evento.`);
      return;
    }
    setSaving(true);
    try {
      if (editingId) {
        await updateWebhook({
          webhookId: editingId as Id<"webhooks">,
          name: form.name,
          url: form.url.trim(),
          events,
          redactPii: form.redactPii,
        });
        toast.success(t`Webhook atualizado`);
        saved();
      } else {
        const { secret } = await createWebhook({
          organizationId,
          name: form.name,
          url: form.url.trim(),
          events,
          redactPii: form.redactPii,
        });
        track("webhook_created");
        saved();
        setSecretView({ secret, mode: "created" });
      }
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível salvar o webhook.`));
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (w: WebhookItem) => {
    setUrlError(null);
    startEdit(w._id, { name: w.name, url: w.url, events: [...w.events], redactPii: w.redactPii === true });
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteWebhook({ webhookId: id as Id<"webhooks"> });
      toast.success(t`Webhook excluído`);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível excluir o webhook.`));
    }
  };

  const withBusy = async (w: WebhookItem, fn: () => Promise<void>) => {
    setBusyId(w._id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = (w: WebhookItem) =>
    withBusy(w, async () => {
      try {
        const r = await sendTest({ webhookId: w._id as Id<"webhooks"> });
        const httpStatus = r.httpStatus;
        const motivo = r.error ?? t`falha`;
        if (r.ok) toast.success(httpStatus ? t`Teste entregue (HTTP ${httpStatus})` : t`Teste entregue`);
        else toast.error(t`O teste não foi entregue: ${motivo}`);
      } catch (error) {
        toast.error(mutationErrorMessage(error, t`Não foi possível enviar o teste.`));
      }
    });

  const handleReveal = (w: WebhookItem) =>
    withBusy(w, async () => {
      try {
        const { secret } = await revealSecret({ webhookId: w._id as Id<"webhooks"> });
        setSecretView({ secret, mode: "revealed" });
      } catch (error) {
        toast.error(mutationErrorMessage(error, t`Não foi possível mostrar o segredo.`));
      }
    });

  const handleRotate = (w: WebhookItem) =>
    withBusy(w, async () => {
      try {
        const { secret } = await rotateSecret({ webhookId: w._id as Id<"webhooks"> });
        setSecretView({ secret, mode: "rotated" });
      } catch (error) {
        toast.error(mutationErrorMessage(error, t`Não foi possível gerar um novo segredo.`));
      }
    });

  const handleReactivate = async (w: WebhookItem) => {
    try {
      await updateWebhook({ webhookId: w._id as Id<"webhooks">, isActive: true });
      toast.success(t`Webhook reativado`);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível reativar o webhook.`));
    }
  };

  return (
    <Card>
      <div className="flex items-center justify-between gap-3 mb-4">
        <h3 className="text-lg font-semibold text-text-primary"><Trans>Webhooks</Trans></h3>
        {canManage && (
          <Button
            onClick={() => {
              setUrlError(null);
              startCreate();
            }}
          >
            <Trans>Adicionar webhook</Trans>
          </Button>
        )}
      </div>

      {!webhooks && (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      )}

      {webhooks && webhooks.length > 0 ? (
        <WebhookListView
          webhooks={webhooks}
          canManage={canManage}
          now={now}
          busyId={busyId}
          onEdit={handleEdit}
          onDelete={(w) => askDelete(w._id)}
          onTest={handleTest}
          onHistory={setHistoryOf}
          onRotate={setRotateOf}
          onReveal={handleReveal}
          onReactivate={handleReactivate}
        />
      ) : webhooks ? (
        <p className="text-text-secondary"><Trans>Nenhum webhook configurado.</Trans></p>
      ) : null}

      <ConfirmDialog
        open={!!confirmDeleteId}
        onClose={cancelDelete}
        onConfirm={() => {
          if (confirmDeleteId) void handleDelete(confirmDeleteId);
        }}
        title={t`Excluir webhook`}
        description={t`Tem certeza que deseja excluir este webhook? Esta ação não pode ser desfeita.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />

      <ConfirmDialog
        open={rotateOf !== null}
        onClose={() => setRotateOf(null)}
        onConfirm={() => {
          if (rotateOf) void handleRotate(rotateOf);
          setRotateOf(null);
        }}
        title={t`Gerar novo segredo?`}
        description={t`O cabeçalho antigo (X-Webhook-Signature) passa a usar o novo segredo na hora. No cabeçalho X-HNBCRM-Signature o anterior continua assinando junto por 24 h, para você trocar sem perder avisos.`}
        confirmLabel={t`Gerar novo segredo`}
      />

      <Modal open={showForm} onClose={() => cancel()} title={editingId ? t`Editar webhook` : t`Adicionar webhook`}>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <Input
            label={t`Nome`}
            type="text"
            value={form.name}
            onChange={(e) => patchForm({ name: e.target.value })}
            required
          />
          <Input
            label={t`URL`}
            type="url"
            inputMode="url"
            value={form.url}
            onChange={(e) => {
              patchForm({ url: e.target.value });
              if (urlError) setUrlError(null);
            }}
            placeholder="https://exemplo.com/webhook"
            error={urlError ?? undefined}
            required
          />
          <WebhookEventPicker value={form.events} onChange={(events) => patchForm({ events })} />
          <Checkbox
            label={t`Mascarar dados pessoais (telefone, e-mail, textos)`}
            description={t`Telefones vão só com os 4 últimos dígitos; e-mails, textos de mensagem, notas e nomes ficam de fora; campos alterados vão só pelo nome. Busque o detalhe pela API com o id do evento.`}
            checked={form.redactPii}
            onChange={(e) => patchForm({ redactPii: e.target.checked })}
          />
          {!editingId && (
            <p className="text-caption text-text-muted">
              <Trans>O segredo de assinatura é gerado pelo HNBCRM e aparece uma vez, logo depois de salvar.</Trans>
            </p>
          )}
          <div className="flex gap-2 pt-4">
            <Button type="button" variant="secondary" onClick={() => cancel()} className="flex-1">
              <Trans>Cancelar</Trans>
            </Button>
            <Button type="submit" className="flex-1" loading={saving}>
              <Trans>Salvar</Trans>
            </Button>
          </div>
        </form>
      </Modal>

      {secretView && (
        <WebhookSecretModal
          open
          onClose={() => setSecretView(null)}
          secret={secretView.secret}
          mode={secretView.mode}
        />
      )}

      <WebhookDeliveriesSheet
        webhookId={(historyOf?._id as Id<"webhooks"> | undefined) ?? null}
        webhookName={historyOf?.name ?? ""}
        canManage={canManage}
        onClose={() => setHistoryOf(null)}
      />
    </Card>
  );
}
