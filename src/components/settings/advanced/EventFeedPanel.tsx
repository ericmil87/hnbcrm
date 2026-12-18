import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Card } from "@/components/ui/Card";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";

/**
 * Liga/desliga o feed de eventos da API (`GET /api/v1/events`, MCP `crm_poll_events`). Desligado por padrão: com ele
 * desligado nada é gravado. Ligar exige `settings: manage` e fica na auditoria.
 */
export function EventFeedPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const settings = useQuery(api.eventFeed.getEventFeedSettings, { organizationId });
  const setEnabled = useMutation(api.eventFeed.setEventFeedEnabled);
  const [saving, setSaving] = useState(false);

  if (settings === undefined) {
    return (
      <Card>
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      </Card>
    );
  }
  if (settings === null) {
    return (
      <Card>
        <p className="text-text-secondary"><Trans>Você não tem permissão para ver esta configuração.</Trans></p>
      </Card>
    );
  }

  const retentionDays = settings.retentionDays;
  const onChange = async (enabled: boolean) => {
    setSaving(true);
    try {
      await setEnabled({ organizationId, enabled });
      toast.success(enabled ? t`Feed de eventos ligado.` : t`Feed de eventos desligado.`);
    } catch (error) {
      console.error("Failed to toggle event feed:", error);
      toast.error(error instanceof Error && error.message ? error.message : t`Não foi possível salvar.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold text-text-primary"><Trans>Feed de eventos</Trans></h3>
        <p className="mt-1 text-sm text-text-secondary">
          <Trans>
            Deixa sistemas e agentes de IA buscarem os eventos do CRM (lead criado, mensagem recebida, tarefa concluída…)
            pela API, sem precisar de um endereço de webhook. São os mesmos eventos dos webhooks, guardados por{" "}
            {retentionDays} dias. Cada chave de API só recebe as áreas que pode ver.
          </Trans>
        </p>
        <p className="mt-2 text-sm text-text-secondary">
          <Trans>
            O que fica guardado: o nome do evento, a hora e os identificadores (lead, contato, mensagem…), situações e os
            nomes dos campos alterados. Nunca o texto de mensagens, notas e comentários, nomes de quem escreveu, e-mails nem
            motivos digitados; telefones ficam só com os 4 últimos dígitos. Quem integra busca o detalhe pela API com o
            identificador do evento. O status de entrega de cada mensagem e as mensagens de grupo não entram aqui (volume
            alto; só por webhook).
          </Trans>
        </p>
      </div>
      <Switch
        checked={settings.enabled}
        onCheckedChange={(enabled) => void onChange(enabled)}
        label={t`Guardar eventos para a API`}
        description={
          settings.enabled
            ? t`Ligado: os eventos novos ficam disponíveis em GET /api/v1/events. Desligar para de guardar na hora; o que já foi guardado deixa de ser entregue e é apagado em até 7 dias.`
            : t`Desligado: nada é guardado e a API responde que o feed está desligado. Ao religar, volta a guardar dali em diante; o que aconteceu enquanto esteve desligado não entra (os webhooks não são afetados).`
        }
        disabled={!settings.canManage || saving}
      />
      {!settings.canManage && (
        <p className="text-xs text-text-muted"><Trans>Só quem administra as configurações pode ligar ou desligar.</Trans></p>
      )}
      <p className="text-xs text-text-muted">
        <Trans>Como usar: veja &quot;Puxar eventos&quot; na página de desenvolvedores (/developers#puxar-eventos).</Trans>
      </p>
    </Card>
  );
}
