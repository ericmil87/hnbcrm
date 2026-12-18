import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AlertTriangle, Clock, DollarSign, Gauge, MessageSquareText, Radio, Users } from "lucide-react";
import { Checkbox } from "@/components/ui/Checkbox";
import { WhatsAppPreview } from "../WhatsAppPreview";
import type { CampaignPacing, CampaignSchedule } from "../types";
import { estimateCampaignDurationMs, formatDuration, formatUsd, pacingSummary, scheduleSummary } from "../campaignUtils";
import { SAMPLE_RECIPIENT_VARS, isWithinSafe, type WizardDraft } from "../wizardState";

interface StepReviewProps {
  draft: WizardDraft;
  recipientsTotal: number;
  channelName: string;
  safePacing: CampaignPacing | null;
  consentAck: boolean;
  bridgeRiskAck: boolean;
  onConsentAck: (v: boolean) => void;
  onBridgeRiskAck: (v: boolean) => void;
  /** Aviso de número bridge recém-conectado (null = não se aplica) — exige aceite próprio. */
  newNumberRisk: string | null;
  newNumberRiskAck: boolean;
  onNewNumberRiskAck: (v: boolean) => void;
  /**
   * D15: mensagem privada a quem não iniciou conversa. Vale para o público
   * `group_members` E para a seleção manual vinda do painel de membros — o
   * servidor cobra o aceite nos dois, então a tela precisa oferecê-lo nos dois.
   */
  needsGroupMembersDmAck: boolean;
  groupMembersDmAck: boolean;
  onGroupMembersDmAck: (v: boolean) => void;
  canLaunch: boolean;
  estimatedCostUsd: number | null;
  warnings: string[];
}

export function StepReview({
  draft,
  recipientsTotal,
  channelName,
  safePacing,
  consentAck,
  bridgeRiskAck,
  onConsentAck,
  onBridgeRiskAck,
  newNumberRisk,
  newNumberRiskAck,
  onNewNumberRiskAck,
  needsGroupMembersDmAck,
  groupMembersDmAck,
  onGroupMembersDmAck,
  canLaunch,
  estimatedCostUsd,
  warnings,
}: StepReviewProps) {
  const isBridge = draft.provider === "bridge";
  const source = draft.audience.source;
  const groupCount = draft.audience.groupChatIds.length;
  const isGroups = source === "groups";
  const isGroupMembers = source === "group_members";
  // Seleção explícita no passo Público: o resumo diz que a lista é a dedo, não
  // "todos os membros da sala" — é a diferença entre 8 pessoas e 300.
  const handPicked = isGroupMembers ? draft.audience.memberFilters.includeKeys?.length ?? 0 : 0;
  const pacing = draft.pacing;
  const schedule = draft.schedule as CampaignSchedule;
  const withinSafe = pacing && safePacing ? isWithinSafe(pacing, safePacing) : true;
  const durationMs = pacing && schedule ? estimateCampaignDurationMs(recipientsTotal, pacing, schedule) : 0;
  const previewText =
    draft.content.kind === "template"
      ? draft.content.template?.bodyText ?? `[template ${draft.content.template?.name ?? ""}]`
      : draft.content.variants[0]?.text ?? "";
  const nomeTemplate = String(draft.content.template?.name);
  const idiomaTemplate = String(draft.content.template?.language);
  const categoriaTemplate = draft.content.template?.category?.toLowerCase() ?? "";
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
  const descricaoMensagem = draft.content.kind === "template" ? t`Template «${nomeTemplate}» (${idiomaTemplate})` : `${draft.content.variants.length} variante${draft.content.variants.length > 1 ? "s" : ""} de texto${draft.content.contentType && draft.content.contentType !== "text" ? ` + ${draft.content.contentType === "image" ? "imagem" : draft.content.contentType === "audio" ? "áudio" : "arquivo"}` : ""}`;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <SummaryTile icon={Radio} label={t`Canal`} value={channelName} sub={isBridge ? t`WhatsApp por QR code` : t`WhatsApp oficial (Meta)`} />
          <SummaryTile
            icon={Users}
            label={t`Destinatários`}
            value={
              isGroups
                ? (groupCount === 1 ? t`${groupCount} grupo` : t`${groupCount} grupos`)
                : source === "segment" || isGroupMembers
                ? t`calculado no lançamento`
                : recipientsTotal.toLocaleString("pt-BR")
            }
            sub={
              isGroups
                ? t`a mensagem vai NA sala`
                : isGroupMembers
                ? handPicked > 0
                  ? (handPicked === 1 ? t`${handPicked} pessoa escolhida a dedo, no privado` : t`${handPicked} pessoas escolhidas a dedo, no privado`)
                  : (groupCount === 1 ? t`membros de ${groupCount} grupo, no privado` : t`membros de ${groupCount} grupos, no privado`)
                : source === "segment"
                ? t`segmento congelado ao lançar`
                : source === "import"
                ? t`importados`
                : t`manuais`
            }
          />
          <SummaryTile
            icon={Clock}
            label={t`Duração estimada`}
            value={source === "segment" || isGroupMembers ? t`depende do público` : formatDuration(durationMs)}
            sub={schedule ? scheduleSummary(schedule) : ""}
          />
          <SummaryTile
            icon={DollarSign}
            label={t`Custo estimado`}
            value={isBridge ? t`sem custo da Meta` : formatUsd(estimatedCostUsd)}
            sub={isBridge ? t`custo da sua conexão` : draft.content.template?.category ? t`template ${categoriaTemplate}` : t`texto livre na janela`}
          />
        </div>

        {pacing && (
          <div className={`rounded-lg border p-4 ${withinSafe ? "border-border bg-surface-sunken" : "border-semantic-warning/40 bg-semantic-warning/10"}`}>
            <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <Gauge size={16} className={withinSafe ? "text-semantic-success" : "text-semantic-warning"} />
              {withinSafe ? <Trans>Limites no modo seguro</Trans> : <Trans>Limites ACIMA do modo seguro (override)</Trans>}
            </div>
            <p className="text-xs text-text-secondary mt-1">{pacingSummary(pacing)}</p>
          </div>
        )}

        <div className="rounded-lg border border-border bg-surface-sunken p-4">
          <div className="flex items-center gap-2 text-sm font-medium text-text-primary mb-1">
            <MessageSquareText size={16} className="text-brand-500" />
            <Trans>Mensagem</Trans>
          </div>
          <p className="text-xs text-text-secondary">
            {descricaoMensagem}
          </p>
        </div>

        {warnings.length > 0 && (
          <ul className="space-y-1.5">
            {warnings.map((w) => (
              <li key={w} className="flex items-start gap-2 text-sm text-text-secondary">
                <AlertTriangle size={14} className="shrink-0 mt-0.5 text-semantic-warning" />
                {w}
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-3 rounded-lg border border-border bg-surface-sunken p-4">
          <Checkbox
            checked={consentAck}
            onChange={(e) => onConsentAck(e.target.checked)}
            label={t`Declaro que a organização possui base legal (consentimento ou legítimo interesse documentado) para contatar esta lista`}
            description={t`Exigido pela LGPD e pelos Termos de Uso. Quem pedir para parar entra nos descadastrados e nunca mais recebe campanha.`}
          />
          {isBridge && (
            <Checkbox
              checked={bridgeRiskAck}
              onChange={(e) => onBridgeRiskAck(e.target.checked)}
              label={t`Aceito e reconheço que conectar por QR code viola os Termos de uso do WhatsApp e pode causar banimento permanente do número`}
              description={t`Disparo em massa é o uso de maior risco do WhatsApp por QR code, mesmo dentro dos limites seguros.`}
            />
          )}
          {isBridge && newNumberRisk && (
            <Checkbox
              checked={newNumberRiskAck}
              onChange={(e) => onNewNumberRiskAck(e.target.checked)}
              label={t`Aceito disparar por este número mesmo recém-conectado, antes do aquecimento recomendado`}
              description={newNumberRisk}
            />
          )}
          {needsGroupMembersDmAck && (
            <Checkbox
              checked={groupMembersDmAck}
              onChange={(e) => onGroupMembersDmAck(e.target.checked)}
              label={t`Entendo que vou mandar mensagem privada a pessoas que não iniciaram conversa com a empresa`}
              description={t`É o disparo mais bloqueado pelo WhatsApp e o de maior risco de denúncia. O envio é espalhado em dias, com teto por grupo de origem, e fica registrado na auditoria com os grupos e os filtros usados.`}
            />
          )}
          {!canLaunch && (
            <p className="text-xs text-text-muted"><Trans>Você pode salvar o rascunho, mas só quem tem permissão total em Campanhas consegue lançar. Peça a um administrador.</Trans></p>
          )}
        </div>
      </div>

      <div>
        <WhatsAppPreview
          text={previewText}
          vars={SAMPLE_RECIPIENT_VARS}
          businessName={channelName}
          compact
        />
      </div>
    </div>
  );
}

function SummaryTile({ icon: Icon, label, value, sub }: { icon: React.ElementType; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface-sunken px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-caption text-text-muted">
        <Icon size={12} /> {label}
      </div>
      <p className="text-sm font-semibold text-text-primary mt-0.5 truncate">{value}</p>
      {sub && <p className="text-caption text-text-muted truncate">{sub}</p>}
    </div>
  );
}
