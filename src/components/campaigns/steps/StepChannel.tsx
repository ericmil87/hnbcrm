import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { useAction, useQuery } from "convex/react";
import { toast } from "sonner";
import { AlertTriangle, Cloud, Gauge, Radio, ShieldAlert } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import type { ChannelConfigItem, SafeDefaults } from "../types";
import type { WizardDraft } from "../wizardState";

interface StepChannelProps {
  organizationId: Id<"organizations">;
  draft: WizardDraft;
  setDraft: (updater: (prev: WizardDraft) => WizardDraft) => void;
  locked: boolean; // campanha já lançada/pausada não troca de canal
  now: number;
}

const SESSION_LABELS: Record<string, { label: string; variant: "success" | "warning" | "error" | "default" }> = defineCopy(() => ({
  connected: { label: t`Conectado`, variant: "success" },
  connecting: { label: t`Conectando`, variant: "warning" },
  qr: { label: t`Aguardando QR`, variant: "warning" },
  disconnected: { label: t`Desconectado`, variant: "error" },
  banned: { label: t`Banido`, variant: "error" },
  logged_out: { label: t`Deslogado`, variant: "error" },
  temporarily_banned: { label: t`Banimento temporário`, variant: "error" },
  outdated: { label: t`Conexão desatualizada`, variant: "error" },
}));

export function StepChannel({ organizationId, draft, setDraft, locked, now }: StepChannelProps) {
  const channels = useQuery(api.channelConfigs.getChannelConfigs, { organizationId }) as
    | ChannelConfigItem[]
    | undefined;
  // Campanhas são só WhatsApp: canais Instagram/Messenger não entram.
  const whatsappChannels = (channels ?? []).filter(
    (c) => c.status !== "disabled" && (c.channel ?? "whatsapp") === "whatsapp"
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <Input
          label={t`Nome da campanha`}
          value={draft.name}
          onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          placeholder={t`Ex.: Promoção de setembro`}
          maxLength={80}
        />
        <Input
          label={t`Descrição (opcional)`}
          value={draft.description}
          onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
          placeholder={t`Para a equipe entender o objetivo`}
          maxLength={200}
        />
      </div>

      <div>
        <p className="text-[13px] font-medium text-text-secondary mb-2"><Trans>Número que vai disparar</Trans></p>
        {channels === undefined ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : whatsappChannels.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-text-muted">
            <Trans>Nenhum canal WhatsApp ativo. Conecte um número em Configurações → Canais.</Trans>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {whatsappChannels.map((channel) => {
              const selected = draft.channelConfigId === channel._id;
              const isBridge = channel.provider === "bridge";
              const session = channel.bridgeSessionState ? SESSION_LABELS[channel.bridgeSessionState] : null;
              return (
                <button
                  key={channel._id}
                  type="button"
                  disabled={locked}
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      channelConfigId: channel._id,
                      provider: channel.provider,
                      // Trocar de canal invalida limites/segurança calculados p/ o anterior
                      pacing: d.channelConfigId === channel._id ? d.pacing : null,
                      safety: d.channelConfigId === channel._id ? d.safety : {},
                      tierAtLaunch: null,
                      // Uma sala pertence ao número que a pareou: manter os
                      // grupos escolhidos depois de trocar de canal fazia a
                      // prévia lançar ("o grupo está em outro número") e
                      // derrubava o passo.
                      // Rascunho novo (sem canal ainda) chega com o grupo
                      // pré-selecionado pelo botão "Disparar 1 a 1" — só zera
                      // quando é TROCA de canal de verdade.
                      audience:
                        d.channelConfigId === null || d.channelConfigId === channel._id
                          ? d.audience
                          : { ...d.audience, groupChatIds: [] },
                      content:
                        channel.provider === "bridge" && d.content.kind === "template"
                          ? { kind: "text", variants: [{ text: "" }], contentType: "text" }
                          : d.content,
                    }))
                  }
                  className={cn(
                    "text-left rounded-lg border p-3.5 transition-colors min-h-[44px]",
                    selected
                      ? "border-brand-500 bg-brand-500/10"
                      : "border-border bg-surface-sunken hover:bg-surface-overlay",
                    locked && "opacity-60 cursor-not-allowed"
                  )}
                  aria-pressed={selected}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-text-primary">{channel.displayName}</span>
                    <Badge variant={isBridge ? "warning" : "brand"}>
                      <span className="inline-flex items-center gap-1">
                        {isBridge ? <Radio size={11} /> : <Cloud size={11} />}
                        {isBridge ? t`WhatsApp por QR code` : t`WhatsApp oficial (Meta)`}
                      </span>
                    </Badge>
                    {session && <Badge variant={session.variant}>{session.label}</Badge>}
                    {channel.status === "error" && <Badge variant="error"><Trans>Erro</Trans></Badge>}
                  </div>
                  {channel.displayPhoneNumber && (
                    <p className="text-sm text-text-secondary mt-1 tabular-nums">{channel.displayPhoneNumber}</p>
                  )}
                  <p className="text-xs text-text-muted mt-1">
                    {isBridge
                      ? t`Sem janela de 24h nem templates. Risco de banimento — limites conservadores.`
                      : t`Templates aprovados pela Meta para números novos; cobrança por mensagem.`}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {draft.channelConfigId && <ChannelHealth channelConfigId={draft.channelConfigId} draft={draft} setDraft={setDraft} now={now} />}
    </div>
  );
}

function ChannelHealth({
  channelConfigId,
  draft,
  setDraft,
  now,
}: {
  channelConfigId: Id<"channelConfigs">;
  draft: WizardDraft;
  setDraft: StepChannelProps["setDraft"];
  now: number;
}) {
  const defaults = useQuery(api.campaigns.getSafeDefaults, {
    channelConfigId,
    now,
    ...(draft.tierAtLaunch ? { tier: draft.tierAtLaunch } : {}),
  }) as SafeDefaults | undefined;
  const readTier = useAction(api.whatsappTemplates.readMetaTier);
  const [readingTier, setReadingTier] = useState(false);

  if (!defaults) return null;
  const isBridge = defaults.provider === "bridge";
  const ageDays = Math.max(1, Math.floor((now - defaults.connectedAt) / 86_400_000) + 1);

  const handleReadTier = async () => {
    setReadingTier(true);
    try {
      const result = await readTier({ channelConfigId });
      setDraft((d) => ({ ...d, tierAtLaunch: result.tier }));
      const limiteTexto = result.limit?.toLocaleString("pt-BR") ?? "";
      const faixa = result.tier;
      toast.success(
        result.limit ? t`Limite do portfólio: ${limiteTexto} destinatários/dia` : t`Limite: ${faixa}`
      );
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível ler o limite na Meta`));
    } finally {
      setReadingTier(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-surface-sunken p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
        <Gauge size={16} className="text-brand-500" />
        <Trans>Saúde do número para campanhas</Trans>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
        <Stat
          label={isBridge ? t`Idade da conexão` : t`Idade do canal`}
          value={ageDays > 1 ? t`${ageDays} dias` : t`${ageDays} dia`}
        />
        {isBridge ? (
          <Stat label={t`Dia de aquecimento`} value={`${defaults.warmupDay}`} />
        ) : (
          <Stat label={t`Tier da Meta`} value={draft.tierAtLaunch ?? defaults.tier ?? t`não lido`} />
        )}
        <Stat label={t`Máx. seguro/dia`} value={`${defaults.safe.maxPerDay}`} />
        <Stat
          label={t`Delay seguro`}
          // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
          value={`${defaults.safe.minDelaySec}–${defaults.safe.maxDelaySec}s`}
        />
      </div>
      {!isBridge && (
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="secondary" size="sm" onClick={() => void handleReadTier()} disabled={readingTier}>
            {readingTier ? <Spinner size="sm" /> : null}
            <Trans>Ler limite na Meta</Trans>
          </Button>
          <span className="text-xs text-text-muted">
            <Trans>O limite é por portfólio (250 → 2.000 → 10.000 → 100.000 → ilimitado). Sem leitura, o modo seguro assume 250.</Trans>
          </span>
        </div>
      )}
      {defaults.newNumberRisk && (
        <div className="flex items-start gap-2 rounded-lg border border-semantic-error/40 bg-semantic-error/10 p-3 text-sm text-text-primary">
          <ShieldAlert size={16} className="shrink-0 text-semantic-error mt-0.5" />
          <div>
            <p className="font-medium"><Trans>Número recém-conectado — risco alto de banimento</Trans></p>
            <p className="mt-0.5 text-text-secondary">{defaults.newNumberRisk}</p>
          </div>
        </div>
      )}
      {!defaults.newNumberRisk && defaults.warmupWarning && (
        <div className="flex items-start gap-2 rounded-lg border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
          <AlertTriangle size={16} className="shrink-0 text-semantic-warning mt-0.5" />
          <span>{defaults.warmupWarning}</span>
        </div>
      )}
      {isBridge && (
        <p className="text-xs text-text-muted">
          <Trans>Aquecimento reduz o risco, mas não o elimina: o que derruba o número é denúncia e bloqueio de quem não pediu contato.</Trans>
        </p>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-surface-raised border border-border px-3 py-2">
      <p className="text-caption text-text-muted">{label}</p>
      <p className="font-semibold text-text-primary tabular-nums">{value}</p>
    </div>
  );
}
