import { useEffect, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { toast } from "sonner";
import { CalendarDays } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Checkbox } from "@/components/ui/Checkbox";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

/**
 * Agenda externa do atendente (v0.64): endpoint da org que é a fonte de
 * verdade de datas, valores e vagas. Ligada, o atendente ganha a consulta
 * `consultarAgenda` e pode mandar o flyer do evento. A chave é write-only —
 * a tela só mostra os 4 últimos caracteres.
 */
export function ExternalAgendaSection({
  organizationId,
  agentMemberId,
}: {
  organizationId: Id<"organizations">;
  agentMemberId: Id<"teamMembers">;
}) {
  const config = useQuery(api.aiSettings.getExternalAgendaConfig, { agentMemberId });
  const save = useAction(api.aiSettings.setExternalAgenda);
  const ultimos4 = config?.keyLast4;

  const [enabled, setEnabled] = useState(false);
  const [url, setUrl] = useState("");
  const [headerName, setHeaderName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (config === undefined || loaded) return;
    setEnabled(config?.enabled ?? false);
    setUrl(config?.url ?? "");
    setHeaderName(config && config.headerName !== "X-API-Key" ? config.headerName : "");
    setLoaded(true);
  }, [config, loaded]);

  const handleSave = async () => {
    if (!url.trim()) {
      toast.error(t`Informe a URL da agenda`);
      return;
    }
    setBusy(true);
    try {
      await save({
        organizationId,
        agentMemberId,
        enabled,
        url: url.trim(),
        headerName: headerName.trim() || undefined,
        apiKey: apiKey.trim() ? apiKey.trim() : null,
      });
      setApiKey("");
      toast.success(t`Agenda externa salva`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t`Não foi possível salvar a agenda externa.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 pt-4 border-t border-border">
      <div className="flex items-start gap-2">
        <CalendarDays size={16} className="shrink-0 text-text-muted mt-0.5" />
        <div>
          <p className="text-sm font-medium text-text-primary"><Trans>Agenda externa</Trans></p>
          <p className="text-xs text-text-muted mt-0.5">
            <Trans>
              Endpoint (https) que devolve as próximas datas, valores e vagas. Ligada, a IA consulta
              antes de falar de qualquer evento e pode enviar o flyer — nunca cita data de memória.
            </Trans>
          </p>
        </div>
      </div>
      <Checkbox
        checked={enabled}
        onChange={() => setEnabled((v) => !v)}
        label={<span className="text-sm text-text-secondary"><Trans>Consultar a agenda externa</Trans></span>}
      />
      <div className="grid gap-3 sm:grid-cols-2 max-w-2xl">
        <div className="sm:col-span-2">
          <Input
            label={t`URL da agenda`}
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://seusite.com/api/agenda"
          />
        </div>
        <Input
          label={t`Nome do header (opcional)`}
          type="text"
          value={headerName}
          onChange={(e) => setHeaderName(e.target.value)}
          placeholder="X-API-Key"
        />
        <div>
          <Input
            label={t`Chave de API`}
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={config?.hasKey ? t`Deixe em branco para manter` : t`Opcional`}
          />
          {config?.hasKey && (
            <p className="text-xs text-text-muted mt-1.5"><Trans>Chave salva ••••{ultimos4}</Trans></p>
          )}
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={() => void handleSave()} disabled={busy}>
        {busy ? <Trans>Salvando…</Trans> : <Trans>Salvar agenda</Trans>}
      </Button>
    </section>
  );
}
