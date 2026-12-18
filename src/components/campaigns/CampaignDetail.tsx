import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { useState } from "react";
import { useMutation, usePaginatedQuery, useQuery, type PaginatedQueryReference } from "convex/react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Target,
  XCircle,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { SlideOver } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { usePermissions } from "@/hooks/usePermissions";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";
import type { CampaignDoc, CampaignRecipient, CampaignReport, RecipientStatus } from "./types";
import {
  CAMPAIGN_STATUS_LABELS,
  CAMPAIGN_STATUS_VARIANT,
  ERROR_CODE_LABELS,
  PROVIDER_LABELS,
  RECIPIENT_STATUS_LABELS,
  RECIPIENT_STATUS_ORDER,
  RECIPIENT_STATUS_VARIANT,
  SKIP_REASON_LABELS,
  TIMELINE_LABELS,
  downloadTextFile,
  formatDateTime,
  formatPercent,
  formatPhone,
  formatUsd,
  pacingSummary,
  scheduleSummary,
  slugify,
  toCsv,
} from "./campaignUtils";

interface CampaignDetailProps {
  organizationId: Id<"organizations">;
  campaignId: Id<"campaigns">;
  onClose: () => void;
  onEdit: (campaignId: Id<"campaigns">) => void;
  onDuplicated: (campaignId: Id<"campaigns">) => void;
}

const AUDIENCE_SOURCE_LABELS: Record<string, string> = defineCopy(() => ({
  segment: tr`Segmento`,
  import: tr`Importado`,
  manual: tr`Manual`,
  groups: tr`Grupos de WhatsApp (a sala)`,
  group_members: tr`Membros de grupos (privado, 1 a 1)`,
}));

export function CampaignDetail({ organizationId, campaignId, onClose, onEdit, onDuplicated }: CampaignDetailProps) {
  const navigate = useNavigate();
  const { can } = usePermissions(organizationId);
  const canManage = can("campaigns", "manage");
  const canFull = can("campaigns", "full");

  const campaign = useQuery(api.campaigns.getCampaign, { campaignId }) as CampaignDoc | null | undefined;
  const report = useQuery(api.campaigns.getCampaignReport, { campaignId }) as CampaignReport | undefined;

  const pause = useMutation(api.campaigns.pauseCampaign);
  const resume = useMutation(api.campaigns.resumeCampaign);
  const cancel = useMutation(api.campaigns.cancelCampaign);
  const duplicate = useMutation(api.campaigns.duplicateCampaign);
  const retryFailed = useMutation(api.campaigns.retryFailed);

  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      toast.success(label);
    } catch (e) {
      toast.error(mutationErrorMessage(e, tr`Não foi possível concluir a ação.`));
    } finally {
      setBusy(false);
    }
  };

  if (campaign === undefined || report === undefined) {
    return (
      <SlideOver open onClose={onClose} title={tr`Campanha`} className="md:w-[720px] lg:w-[980px]">
        <div className="flex justify-center py-16">
          <Spinner size="lg" />
        </div>
      </SlideOver>
    );
  }
  if (campaign === null) {
    return (
      <SlideOver open onClose={onClose} title={tr`Campanha`} className="md:w-[720px]">
        <p className="p-6 text-sm text-text-muted"><Trans>Campanha não encontrada.</Trans></p>
      </SlideOver>
    );
  }

  const s = report.stats;
  const isRunning = campaign.status === "running" || campaign.status === "scheduled";
  const isPaused = campaign.status === "paused";
  const canEditDraft = campaign.status === "draft" && canManage;
  const processedLabel = (s.total - s.pending - s.queued).toLocaleString("pt-BR");
  const totalLabel = s.total.toLocaleString("pt-BR");
  const templateName = String(campaign.content.template?.name);
  const variantCount = campaign.content.variants.length;
  const creatorLabel = campaign.creatorName ?? "—";
  const createdLabel = formatDateTime(campaign.createdAt);

  return (
    <SlideOver
      open
      onClose={onClose}
      title={campaign.name}
      className="md:w-[720px] lg:w-[980px]"
      headerActions={<Badge variant={CAMPAIGN_STATUS_VARIANT[campaign.status]}>{CAMPAIGN_STATUS_LABELS[campaign.status]}</Badge>}
    >
      <div className="px-4 md:px-6 py-4 space-y-5">
        {/* Ações */}
        <div className="flex items-center gap-2 flex-wrap">
          {canEditDraft && (
            <Button size="sm" onClick={() => onEdit(campaign._id)}>
              <Pencil size={14} /> <Trans>Continuar rascunho</Trans>
            </Button>
          )}
          {isRunning && canManage && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(tr`Campanha pausada`, () => pause({ campaignId }))}>
              <Pause size={14} /> <Trans>Pausar</Trans>
            </Button>
          )}
          {isPaused && canManage && (
            <Button size="sm" disabled={busy} onClick={() => void run(tr`Campanha retomada`, () => resume({ campaignId }))}>
              <Play size={14} /> <Trans>Retomar</Trans>
            </Button>
          )}
          {(isRunning || isPaused) && canFull && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmCancel(true)} className="text-semantic-error">
              <XCircle size={14} /> <Trans>Cancelar</Trans>
            </Button>
          )}
          {/* Cancelada não reenvia (desfaria o cancelamento); pausada reenfileira e continua pausada. */}
          {(campaign.status === "completed" || campaign.status === "paused") && canManage && s.failed > 0 && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run(
                  isPaused
                    ? campaign.pauseCode === "plan_quota"
                      ? tr`Falhas reenfileiradas — a campanha volta sozinha quando a franquia renovar`
                      : tr`Falhas reenfileiradas — retome a campanha para enviar`
                    : tr`Falhas reenfileiradas`,
                  async () => {
                    const r = await retryFailed({ campaignId });
                    if (r.requeued === 0) throw new Error(tr`Nenhuma falha elegível para reenvio agora`);
                  }
                )
              }
            >
              <RotateCcw size={14} /> <Trans>Reenviar falhas elegíveis</Trans>
            </Button>
          )}
          {canManage && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(tr`Campanha duplicada como rascunho`, async () => {
                  const id = await duplicate({ campaignId });
                  onDuplicated(id);
                })
              }
            >
              <Copy size={14} /> <Trans>Duplicar</Trans>
            </Button>
          )}
        </div>

        {/* Motivo da pausa */}
        {campaign.pausedReason && (
          <div className="flex items-start gap-2.5 rounded-lg border border-semantic-warning/40 bg-semantic-warning/10 p-3.5">
            <AlertTriangle size={18} className="shrink-0 text-semantic-warning mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-text-primary"><Trans>Pausada automaticamente</Trans></p>
              <p className="text-sm text-text-secondary">{campaign.pausedReason}</p>
            </div>
            {isPaused && canManage && (
              <Button size="sm" onClick={() => void run(tr`Campanha retomada`, () => resume({ campaignId }))} disabled={busy}>
                <Trans>Retomar</Trans>
              </Button>
            )}
          </div>
        )}
        {campaign.lastError && !campaign.pausedReason && (
          <p className="text-sm text-semantic-error">{campaign.lastError}</p>
        )}

        {/* Progresso */}
        <div>
          <div className="flex items-center justify-between text-xs text-text-muted mb-1">
            <span>
              <Trans>{processedLabel} de {totalLabel} processados</Trans>
            </span>
            <span className="tabular-nums">{formatPercent(report.progress)}</span>
          </div>
          <div className="w-full bg-surface-sunken rounded-full h-2 overflow-hidden">
            <div className="h-2 rounded-full bg-brand-600 transition-all duration-300" style={{ width: `${Math.max(report.progress, 1)}%` }} />
          </div>
        </div>

        {/* Tiles */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Tile label={tr`Enviadas`} value={report.dispatched} />
          <Tile label={tr`Entregues`} value={s.delivered + s.read + s.replied} sub={formatPercent(report.rates.delivered)} tone="success" />
          <Tile label={tr`Lidas`} value={s.read + s.replied} sub={formatPercent(report.rates.read)} tone="success" />
          <Tile label={tr`Responderam`} value={s.replied} sub={formatPercent(report.rates.replied)} tone="brand" />
          <Tile label={tr`Falhas`} value={s.failed} sub={formatPercent(report.rates.failed)} tone={s.failed > 0 ? "error" : undefined} />
          <Tile label={tr`Descadastrados`} value={s.optedOut} sub={formatPercent(report.rates.optedOut)} tone={s.optedOut > 0 ? "warning" : undefined} />
          <Tile label={tr`Pulados`} value={s.skipped} tone={s.skipped > 0 ? "warning" : undefined} />
          <Tile label={tr`Custo`} value={campaign.provider === "bridge" ? "—" : formatUsd(report.estimatedCostUsd)} />
        </div>
        {(s.optedOut > 0 || s.failed > 0) && (
          <p className="text-xs text-text-muted">
            <Trans>Descadastros e bloqueios são os indicadores que antecedem uma restrição do número — se subirem, pause e revise a lista antes de continuar.</Trans>
          </p>
        )}

        {/* Quebras */}
        {(Object.keys(report.errorBreakdown).length > 0 || Object.keys(report.skipBreakdown).length > 0) && (
          <div className="grid gap-3 md:grid-cols-2">
            {Object.keys(report.errorBreakdown).length > 0 && (
              <Breakdown title={tr`Falhas por motivo`} entries={report.errorBreakdown} labels={ERROR_CODE_LABELS} />
            )}
            {Object.keys(report.skipBreakdown).length > 0 && (
              <Breakdown title={tr`Pulados por motivo`} entries={report.skipBreakdown} labels={SKIP_REASON_LABELS} />
            )}
          </div>
        )}

        {/* Por grupo de origem (F5) */}
        {report.byGroup.length > 0 && (
          <div className="rounded-lg border border-border bg-surface-sunken p-4">
            <p className="text-sm font-medium text-text-primary mb-2">
              {campaign.audience.source === "groups" ? <Trans>Por grupo</Trans> : <Trans>Por grupo de origem</Trans>}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-text-muted">
                  <tr className="text-left">
                    <th className="py-1 pr-2 font-medium"><Trans>Grupo</Trans></th>
                    <th className="py-1 px-2 font-medium text-right"><Trans>Enviadas</Trans></th>
                    <th className="py-1 px-2 font-medium text-right"><Trans>Entregues</Trans></th>
                    <th className="py-1 px-2 font-medium text-right"><Trans>Lidas</Trans></th>
                    <th className="py-1 px-2 font-medium text-right"><Trans>Responderam</Trans></th>
                    <th className="py-1 pl-2 font-medium text-right"><Trans>Na fila</Trans></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {report.byGroup.map((g) => (
                    <tr key={g.groupChatId}>
                      <td className="py-1.5 pr-2 text-text-primary max-w-[220px] truncate">{g.subject}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-text-secondary">{g.sent}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-text-secondary">{g.delivered}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-text-secondary">{g.read}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-brand-400">{g.replied}</td>
                      <td className="py-1.5 pl-2 text-right tabular-nums text-text-muted">{g.pending}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {campaign.audience.source === "group_members" && (
              <p className="mt-2 text-caption text-text-muted">
                <Trans>O envio é espalhado em dias respeitando o teto por grupo — a coluna "Na fila" cai a cada dia.</Trans>
              </p>
            )}
          </div>
        )}

        {/* Config */}
        <div className="rounded-lg border border-border bg-surface-sunken p-4 text-sm space-y-1.5">
          <Row label={tr`Canal`} value={`${campaign.channel?.displayName ?? "—"} · ${PROVIDER_LABELS[campaign.provider]}`} />
          <Row label={tr`Público`} value={AUDIENCE_SOURCE_LABELS[campaign.audience.source] ?? campaign.audience.source} />
          <Row label={tr`Mensagem`} value={campaign.content.kind === "template" ? tr`Template «${templateName}»` : tr`${variantCount} variante(s)`} />
          <Row label={tr`Limites`} value={`${pacingSummary(campaign.pacing)}${campaign.safeMode ? tr` · modo seguro` : tr` · OVERRIDE`}`} />
          <Row label={tr`Janela`} value={scheduleSummary(campaign.schedule)} />
          {campaign.tierAtLaunch && <Row label={tr`Tier no lançamento`} value={campaign.tierAtLaunch} />}
          {campaign.targetBoardName && <Row label={tr`Leads novos em`} value={`${campaign.targetBoardName}${campaign.targetStageName ? ` → ${campaign.targetStageName}` : ""}`} />}
          <Row label={tr`Criada por`} value={tr`${creatorLabel} em ${createdLabel}`} />
          {campaign.startedAt && <Row label={tr`Lançada`} value={formatDateTime(campaign.startedAt)} />}
          {campaign.completedAt && <Row label={tr`Concluída`} value={formatDateTime(campaign.completedAt)} />}
        </div>

        {/* Timeline */}
        {report.timeline.length > 0 && (
          <div>
            <p className="text-sm font-medium text-text-primary mb-2"><Trans>Linha do tempo</Trans></p>
            <ol className="space-y-1.5 border-l border-border pl-3">
              {[...report.timeline].reverse().map((t, i) => (
                <li key={`${t.at}-${i}`} className="text-xs">
                  <span className="text-text-muted tabular-nums">{formatDateTime(t.at)}</span>{" "}
                  <span className="text-text-primary">{TIMELINE_LABELS[t.kind] ?? t.kind}</span>
                  {t.detail && <span className="text-text-secondary"> — {t.detail}</span>}
                </li>
              ))}
            </ol>
          </div>
        )}

        <RecipientsTable campaignId={campaignId} campaignName={campaign.name} onOpenConversation={(id) => navigate(`${TAB_ROUTES.inbox}?conversation=${id}`)} onOpenLead={(id) => navigate(`${TAB_ROUTES.board}?lead=${id}`)} />
      </div>

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => {
          setConfirmCancel(false);
          void run(tr`Campanha cancelada`, () => cancel({ campaignId }));
        }}
        title={tr`Cancelar a campanha?`}
        description={tr`Os destinatários que ainda não receberam ficam como pulados. Mensagens já enviadas não são desfeitas.`}
        confirmLabel={tr`Cancelar campanha`}
        variant="danger"
      />
    </SlideOver>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: number | string; sub?: string; tone?: "success" | "error" | "warning" | "brand" }) {
  return (
    <div className="rounded-lg bg-surface-raised border border-border px-3 py-2">
      <p className="text-caption text-text-muted">{label}</p>
      <p
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone === "success" && "text-semantic-success",
          tone === "error" && "text-semantic-error",
          tone === "warning" && "text-semantic-warning",
          tone === "brand" && "text-brand-400",
          !tone && "text-text-primary"
        )}
      >
        {typeof value === "number" ? value.toLocaleString("pt-BR") : value}
      </p>
      {sub && <p className="text-caption text-text-muted tabular-nums">{sub}</p>}
    </div>
  );
}

function Breakdown({ title, entries, labels }: { title: string; entries: Record<string, number>; labels: Record<string, string> }) {
  return (
    <div className="rounded-lg border border-border bg-surface-sunken p-3">
      <p className="text-xs font-medium text-text-muted mb-1.5">{title}</p>
      <ul className="space-y-1 text-xs">
        {Object.entries(entries)
          .sort((a, b) => b[1] - a[1])
          .map(([k, n]) => (
            <li key={k} className="flex justify-between gap-2">
              <span className="text-text-primary truncate">{labels[k] ?? k}</span>
              <span className="text-text-muted tabular-nums">{n}</span>
            </li>
          ))}
      </ul>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-3">
      <span className="w-32 shrink-0 text-text-muted">{label}</span>
      <span className="text-text-primary min-w-0 break-words">{value}</span>
    </div>
  );
}

// ── Tabela de destinatários ──

function RecipientsTable({
  campaignId,
  campaignName,
  onOpenConversation,
  onOpenLead,
}: {
  campaignId: Id<"campaigns">;
  campaignName: string;
  onOpenConversation: (id: Id<"conversations">) => void;
  onOpenLead: (id: Id<"leads">) => void;
}) {
  const [statusFilter, setStatusFilter] = useState<RecipientStatus | "">("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const listRef = api.campaigns.getCampaignRecipients as unknown as PaginatedQueryReference;
  const { results, status, loadMore } = usePaginatedQuery(
    listRef,
    { campaignId, ...(statusFilter ? { status: statusFilter } : {}), ...(search ? { search } : {}) },
    { initialNumItems: 30 }
  );
  const rows = (results ?? []) as CampaignRecipient[];
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    setExporting(true);
    try {
      // Carrega até 5000 linhas em páginas antes de montar o CSV
      let guard = 0;
      while (status === "CanLoadMore" && rows.length < 5000 && guard < 50) {
        loadMore(500);
        guard++;
        await new Promise((r) => setTimeout(r, 150));
      }
      const columns = ["telefone", "nome", "status", "enviada", "entregue", "lida", "respondeu", "erro", "motivo"];
      const csv = toCsv(
        rows.map((r) => ({
          telefone: `+${r.phone}`,
          nome: r.displayName ?? r.vars?.nome ?? "",
          status: RECIPIENT_STATUS_LABELS[r.status],
          enviada: r.sentAt ? formatDateTime(r.sentAt) : "",
          entregue: r.deliveredAt ? formatDateTime(r.deliveredAt) : "",
          lida: r.readAt ? formatDateTime(r.readAt) : "",
          respondeu: r.repliedAt ? formatDateTime(r.repliedAt) : "",
          erro: r.errorCode ? String(r.errorCode) : "",
          motivo: r.lastError ?? (r.skipReason ? SKIP_REASON_LABELS[r.skipReason] ?? r.skipReason : ""),
        })),
        columns
      );
      downloadTextFile(`campanha-${slugify(campaignName)}-destinatarios.csv`, csv);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-surface-sunken">
      <div className="flex items-center gap-2 flex-wrap px-3 py-2.5 border-b border-border">
        <p className="text-sm font-medium text-text-primary mr-auto"><Trans>Destinatários</Trans></p>
        <div className="relative">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") setSearch(searchInput.trim());
            }}
            onBlur={() => setSearch(searchInput.trim())}
            placeholder={tr`telefone ou nome`}
            className="h-9 w-40 md:w-52 rounded-lg border border-border bg-surface-raised pl-8 pr-2 text-sm text-text-primary"
            aria-label={tr`Buscar destinatário`}
          />
        </div>
        <select
          className="h-9 rounded-lg border border-border bg-surface-raised px-2 text-sm text-text-primary"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as RecipientStatus | "")}
          aria-label={tr`Filtrar por status`}
        >
          <option value=""><Trans>Todos</Trans></option>
          {RECIPIENT_STATUS_ORDER.map((st) => (
            <option key={st} value={st}>
              {RECIPIENT_STATUS_LABELS[st]}
            </option>
          ))}
        </select>
        <Button size="sm" variant="ghost" onClick={() => void exportCsv()} disabled={exporting || rows.length === 0}>
          {exporting ? <Spinner size="sm" /> : <Download size={14} />} CSV
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-text-muted text-center">{status === "LoadingFirstPage" ? <Trans>Carregando…</Trans> : <Trans>Nenhum destinatário.</Trans>}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-caption uppercase tracking-wide text-text-muted">
                <th className="px-3 py-2 font-medium"><Trans>Destinatário</Trans></th>
                <th className="px-3 py-2 font-medium"><Trans>Status</Trans></th>
                <th className="px-3 py-2 font-medium hidden md:table-cell"><Trans>Enviada</Trans></th>
                <th className="px-3 py-2 font-medium hidden lg:table-cell"><Trans>Detalhe</Trans></th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r._id}>
                  <td className="px-3 py-2">
                    <p className="text-text-primary truncate max-w-[180px]">{r.displayName ?? r.vars?.nome ?? tr`Sem nome`}</p>
                    <p className="text-xs text-text-muted tabular-nums">{formatPhone(r.phone)}</p>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={RECIPIENT_STATUS_VARIANT[r.status]}>{RECIPIENT_STATUS_LABELS[r.status]}</Badge>
                    {r.isNewContact && <span className="ml-1 text-caption text-text-muted"><Trans>novo</Trans></span>}
                  </td>
                  <td className="px-3 py-2 hidden md:table-cell text-xs text-text-muted tabular-nums">{formatDateTime(r.sentAt)}</td>
                  <td className="px-3 py-2 hidden lg:table-cell text-xs text-text-secondary max-w-[260px] truncate">
                    {r.lastError ?? (r.skipReason ? SKIP_REASON_LABELS[r.skipReason] ?? r.skipReason : r.errorCode ? ERROR_CODE_LABELS[String(r.errorCode)] ?? r.errorCode : "")}
                    {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
                    {r.status === "pending" && r.scheduledFor && r.scheduledFor > Date.now() ? ` · retry ${formatDateTime(r.scheduledFor)}` : ""}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1 justify-end">
                      {r.conversationId && (
                        <button
                          type="button"
                          onClick={() => onOpenConversation(r.conversationId!)}
                          className="h-9 w-9 flex items-center justify-center rounded-full text-text-muted hover:text-brand-400 hover:bg-surface-overlay"
                          aria-label={tr`Abrir conversa`}
                          title={tr`Abrir conversa`}
                        >
                          <ExternalLink size={14} />
                        </button>
                      )}
                      {r.leadId && (
                        <button
                          type="button"
                          onClick={() => onOpenLead(r.leadId!)}
                          className="h-9 w-9 flex items-center justify-center rounded-full text-text-muted hover:text-brand-400 hover:bg-surface-overlay"
                          aria-label={tr`Abrir lead`}
                          title={tr`Abrir lead`}
                        >
                          <Target size={14} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {status === "CanLoadMore" && (
        <div className="px-3 py-2 border-t border-border">
          <Button variant="ghost" size="sm" onClick={() => loadMore(50)}>
            <Trans>Carregar mais</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}
