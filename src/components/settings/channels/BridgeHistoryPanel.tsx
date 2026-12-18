import { useEffect, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { PermissionGate } from "@/components/guards/PermissionGate";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { RefreshCw, ChevronDown, History } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ChannelConfig } from "./types";

// --- Histórico do aparelho (bridge, por número) ---
//
// Fica DENTRO do card do número, e não numa aba geral de configurações, porque
// a config é por conexão: cada número tem seu volume, seu risco e
// seu estado de sessão. Ver o interruptor ao lado do status de pareamento é o
// que deixa claro de qual número se está falando.
//
// Desligado por padrão: enquanto estiver assim o CRM não chama nenhum endpoint
// de histórico do servidor de conexão.


const HISTORY_LIMIT_MIN = 10;
const HISTORY_LIMIT_MAX = 500;
const HISTORY_DAYS_MIN = 1;
const HISTORY_DAYS_MAX = 30;

export function BridgeHistoryPanel({
  organizationId,
  config,
}: {
  organizationId: Id<"organizations">;
  config: ChannelConfig;
}) {
  const setHistoryConfig = useAction(api.bridge.setBridgeHistoryConfig);
  const syncHistory = useAction(api.bridge.syncBridgeHistory);

  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  // Rascunhos locais: o input precisa aceitar estados intermediários enquanto se
  // digita (inclusive vazio) sem que cada tecla vire uma escrita no servidor.
  const [limitDraft, setLimitDraft] = useState(String(config.bridgeHistoryLimit));
  const [daysDraft, setDaysDraft] = useState(String(config.bridgeHistoryDays));

  // Reconcilia quando o servidor devolve um valor diferente do digitado (ele
  // normaliza para a faixa aceita) ou quando outra aba mexeu na config.
  useEffect(() => {
    setLimitDraft(String(config.bridgeHistoryLimit));
  }, [config.bridgeHistoryLimit]);
  useEffect(() => {
    setDaysDraft(String(config.bridgeHistoryDays));
  }, [config.bridgeHistoryDays]);

  const enabled = config.bridgeHistoryEnabled;
  const paired = config.bridgeSessionState === "connected";
  const diasJanela = config.bridgeHistoryDays;
  const limiteMsgs = config.bridgeHistoryLimit;
  const ultimoResultado = config.bridgeHistoryLastResult;
  const quandoSync = config.bridgeHistoryLastSyncAt
    ? new Date(config.bridgeHistoryLastSyncAt).toLocaleString("pt-BR")
    : "";

  const persist = async (patch: { enabled?: boolean; limit?: number; days?: number }) => {
    setSaving(true);
    try {
      const result = await setHistoryConfig({ configId: config._id, ...patch });
      // `applied: false` = preferência salva mas o servidor não confirmou.
      // É um aviso, não um erro: a próxima sincronização reenvia o teto.
      if (result.gatewayApplied) toast.success(result.detail);
      else toast.warning(result.detail);
    } catch (e: any) {
      toast.error(e?.message ?? t`Não foi possível salvar`);
    } finally {
      setSaving(false);
    }
  };

  const commitNumber = (
    draft: string,
    current: number,
    min: number,
    max: number,
    key: "limit" | "days"
  ) => {
    const parsed = Number.parseInt(draft, 10);
    if (!Number.isFinite(parsed)) {
      // Campo vazio/inválido volta para o valor vigente em vez de virar default.
      if (key === "limit") setLimitDraft(String(current));
      else setDaysDraft(String(current));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    if (key === "limit") setLimitDraft(String(clamped));
    else setDaysDraft(String(clamped));
    if (clamped === current) return;
    void persist({ [key]: clamped } as { limit?: number; days?: number });
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const result = await syncHistory({ configId: config._id });
      toast.success(result.detail);
    } catch (e: any) {
      toast.error(e?.message ?? t`Não foi possível sincronizar.`);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="mt-3 rounded-lg bg-surface-base border border-border-subtle p-2.5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 items-center gap-2 text-left"
          aria-expanded={expanded}
        >
          <History size={15} className="shrink-0 text-text-muted" />
          <span className="min-w-0">
            <span className="block text-sm text-text-primary"><Trans>Histórico do aparelho</Trans></span>
            <span className="block text-xs text-text-muted mt-0.5">
              {enabled
                ? t`Últimos ${diasJanela} dias · até ${limiteMsgs} msgs por conversa`
                : t`Recupera mensagens enviadas pelo celular que o CRM não recebeu`}
            </span>
          </span>
          <ChevronDown
            size={14}
            className={cn(
              "shrink-0 text-text-muted transition-transform",
              expanded && "rotate-180"
            )}
          />
        </button>
        <PermissionGate
          organizationId={organizationId}
          category="settings"
          level="manage"
          fallback={
            <Badge variant={enabled ? "success" : "default"}>
              {enabled ? t`Ativado` : t`Desativado`}
            </Badge>
          }
        >
          <Switch
            checked={enabled}
            onCheckedChange={(next) => void persist({ enabled: next })}
            label={t`Histórico do aparelho`}
            hideLabel
            disabled={saving}
          />
        </PermissionGate>
      </div>

      {expanded && (
        <div className="mt-3 space-y-3 border-t border-border-subtle pt-3">
          <p className="text-xs text-text-muted leading-relaxed">
            <Trans>
              A conexão guarda uma cópia das mensagens deste número e o CRM importa o
              que estiver faltando — mensagens digitadas no app do celular, ou
              recebidas enquanto o CRM estava fora do ar. Importar duas vezes não
              duplica nada.
            </Trans>
          </p>

          <PermissionGate organizationId={organizationId} category="settings" level="manage">
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="block text-xs text-text-muted mb-1">
                  <Trans>Msgs por conversa ({HISTORY_LIMIT_MIN}–{HISTORY_LIMIT_MAX})</Trans>
                </span>
                <Input
                  type="number"
                  min={HISTORY_LIMIT_MIN}
                  max={HISTORY_LIMIT_MAX}
                  value={limitDraft}
                  disabled={!enabled || saving}
                  onChange={(e) => setLimitDraft(e.target.value)}
                  onBlur={() =>
                    commitNumber(
                      limitDraft,
                      config.bridgeHistoryLimit,
                      HISTORY_LIMIT_MIN,
                      HISTORY_LIMIT_MAX,
                      "limit"
                    )
                  }
                />
              </label>
              <label className="block">
                <span className="block text-xs text-text-muted mb-1">
                  <Trans>Janela em dias ({HISTORY_DAYS_MIN}–{HISTORY_DAYS_MAX})</Trans>
                </span>
                <Input
                  type="number"
                  min={HISTORY_DAYS_MIN}
                  max={HISTORY_DAYS_MAX}
                  value={daysDraft}
                  disabled={!enabled || saving}
                  onChange={(e) => setDaysDraft(e.target.value)}
                  onBlur={() =>
                    commitNumber(
                      daysDraft,
                      config.bridgeHistoryDays,
                      HISTORY_DAYS_MIN,
                      HISTORY_DAYS_MAX,
                      "days"
                    )
                  }
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!enabled || syncing || !paired}
                onClick={() => void handleSync()}
              >
                {syncing ? <Spinner size="sm" /> : <RefreshCw size={14} />}
                <Trans>Sincronizar agora</Trans>
              </Button>
              {!paired && (
                <span className="text-xs text-text-muted">
                  <Trans>Número precisa estar conectado</Trans>
                </span>
              )}
            </div>
          </PermissionGate>

          {config.bridgeHistoryLastResult && (
            <p className="text-xs text-text-muted break-words">
              {config.bridgeHistoryLastSyncAt ? (
                <Trans>Última sincronização em {quandoSync}: {ultimoResultado}</Trans>
              ) : (
                <Trans>Última sincronização: {ultimoResultado}</Trans>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
