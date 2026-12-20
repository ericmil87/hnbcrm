import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { usePageTitle } from "@/hooks/usePageTitle";
import { VOCAB } from "@/lib/vocab";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Ban, Cloud, Copy, Megaphone, MoreHorizontal, Pause, Pencil, Play, Plus, Radio, Trash2, XCircle } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { usePermissions } from "@/hooks/usePermissions";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { campaignProviderCodec, campaignStatusCodec, type CampaignStatusFilter } from "@/lib/campaignFilters";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Spinner } from "@/components/ui/Spinner";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { CampaignWizard, type CampaignPrefill } from "@/components/campaigns/CampaignWizard";
import { CampaignDetail } from "@/components/campaigns/CampaignDetail";
import { OptOutsPanel } from "@/components/campaigns/OptOutsPanel";
import type { CampaignListItem, CampaignProvider, CampaignStatus } from "@/components/campaigns/types";
import {
  CAMPAIGN_STATUS_LABELS,
  CAMPAIGN_STATUS_VARIANT,
  formatDateTime,
  formatUsd,
} from "@/components/campaigns/campaignUtils";

const STATUS_FILTERS: { id: CampaignStatusFilter; label: string }[] = defineCopy(() => [
  { id: "all", label: t`Todas` },
  { id: "active", label: t`Ativas` },
  { id: "draft", label: t`Rascunhos` },
  { id: "paused", label: t`Pausadas` },
  { id: "completed", label: t`Concluídas` },
  { id: "canceled", label: t`Canceladas` },
]);

function contagemEnviadas(enviadas: number, total: number) {
  return t`${enviadas}/${total} enviadas`;
}

export function CampaignsPage() {
  usePageTitle(VOCAB.campaigns.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { can, isLoading } = usePermissions(organizationId);
  const canView = can("campaigns", "view");
  const canManage = can("campaigns", "manage");
  const canFull = can("campaigns", "full");

  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = (searchParams.get("campanha") as Id<"campaigns"> | null) ?? null;
  const [wizardId, setWizardId] = useState<Id<"campaigns"> | null | "new">(null);
  const [prefill, setPrefill] = useState<CampaignPrefill | null>(null);
  // Filtros na URL (replace): sobrevivem ao recarregar e ao compartilhar o link.
  const { value: statusFilter, set: setStatusFilter } = useSearchParamState("status", campaignStatusCodec, { preventScrollReset: true });
  const { value: providerFilter, set: setProviderFilter } = useSearchParamState("provider", campaignProviderCodec, { preventScrollReset: true });
  const [confirmDelete, setConfirmDelete] = useState<Id<"campaigns"> | null>(null);
  const [optOutsOpen, setOptOutsOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<Id<"campaigns"> | null>(null);

  const campaigns = useQuery(api.campaigns.listCampaigns, canView ? { organizationId } : "skip") as CampaignListItem[] | undefined;

  const pause = useMutation(api.campaigns.pauseCampaign);
  const resume = useMutation(api.campaigns.resumeCampaign);
  const cancel = useMutation(api.campaigns.cancelCampaign);
  const duplicate = useMutation(api.campaigns.duplicateCampaign);
  const remove = useMutation(api.campaigns.deleteCampaign);

  const openDetail = useCallback(
    (id: Id<"campaigns">) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("campanha", id);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );
  const closeDetail = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("campanha");
        return next;
      },
      { replace: true }
    );
  }, [setSearchParams]);

  /**
   * Portas de entrada da F5: /app/campanhas?novo=1&source=…&groupChatId=…&phones=…
   *
   * A página de Grupos, o header do grupo no inbox e a seleção no painel de
   * membros caem todos aqui, com o wizard já preenchido. Os params são
   * consumidos uma vez e limpos da URL — recarregar não reabre o wizard.
   */
  useEffect(() => {
    if (searchParams.get("novo") !== "1") return;
    const source = searchParams.get("source");
    const groupChatId = searchParams.get("groupChatId") ?? searchParams.get("sourceGroupChatId");
    const phonesParam = searchParams.get("phones");
    const phones = phonesParam
      ? phonesParam.split(",").map((p) => p.trim()).filter(Boolean).slice(0, 500)
      : [];
    const next: CampaignPrefill = {
      ...(source === "groups" || source === "group_members" || source === "manual"
        ? { source }
        : {}),
      ...(groupChatId ? { groupChatIds: [groupChatId as Id<"groupChats">] } : {}),
      ...(phones.length > 0 ? { phones } : {}),
    };
    setPrefill(next);
    setWizardId("new");
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        for (const key of ["novo", "source", "groupChatId", "sourceGroupChatId", "phones"]) p.delete(key);
        return p;
      },
      { replace: true }
    );
  }, [searchParams, setSearchParams]);

  const filtered = useMemo(() => {
    return (campaigns ?? []).filter((c) => {
      if (providerFilter !== "all" && c.provider !== providerFilter) return false;
      if (statusFilter === "all") return true;
      if (statusFilter === "active") return c.status === "running" || c.status === "scheduled";
      return c.status === statusFilter;
    });
  }, [campaigns, statusFilter, providerFilter]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      toast.success(label);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível concluir a ação.`));
    }
  };

  if (isLoading) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }
  if (!canView) {
    return (
      <div className="p-6">
        <EmptyState icon={Megaphone} title={t`Sem acesso`} description={t`Você não tem permissão para ver campanhas. Peça a um administrador.`} />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl mx-auto">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 mr-auto">
          <Megaphone size={22} className="text-brand-500" />
          <h1 className="text-xl font-semibold text-text-primary"><Trans>Campanhas</Trans></h1>
        </div>
        <Button variant="secondary" onClick={() => setOptOutsOpen(true)}>
          <Ban size={16} /> <Trans>Descadastrados</Trans>
        </Button>
        {canManage && (
          <Button onClick={() => setWizardId("new")}>
            <Plus size={16} /> <Trans>Nova campanha</Trans>
          </Button>
        )}
      </div>
      <OptOutsPanel organizationId={organizationId} open={optOutsOpen} onClose={() => setOptOutsOpen(false)} />

      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex gap-1 overflow-x-auto pb-1">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={cn(
                "rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap min-h-[36px] transition-colors",
                statusFilter === f.id ? "bg-brand-600 text-white" : "bg-surface-overlay text-text-secondary hover:bg-surface-raised"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <select
          className="ml-auto h-9 rounded-lg border border-border bg-surface-raised px-2 text-sm text-text-primary"
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value as CampaignProvider | "all")}
          aria-label={t`Filtrar por canal`}
        >
          <option value="all"><Trans>Todos os canais</Trans></option>
          <option value="meta"><Trans>WhatsApp oficial (Meta)</Trans></option>
          <option value="bridge"><Trans>WhatsApp por QR code</Trans></option>
        </select>
      </div>

      {campaigns === undefined ? (
        <div className="flex justify-center py-16">
          <Spinner size="lg" />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Megaphone}
          title={campaigns.length === 0 ? VOCAB.campaigns.empty.title : t`Nada com esse filtro`}
          description={
            campaigns.length === 0
              ? VOCAB.campaigns.empty.hint
              : undefined
          }
          action={canManage && campaigns.length === 0 ? { label: t`Criar a primeira`, onClick: () => setWizardId("new") } : undefined}
        />
      ) : (
        <>
          {/* Mobile: cards */}
          <ul className="md:hidden space-y-2">
            {filtered.map((c) => (
              <li key={c._id}>
                <button type="button" onClick={() => openDetail(c._id)} className="w-full text-left rounded-card border border-border bg-surface-raised p-3.5 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-text-primary truncate flex-1">{c.name}</span>
                    <Badge variant={CAMPAIGN_STATUS_VARIANT[c.status]}>{CAMPAIGN_STATUS_LABELS[c.status]}</Badge>
                  </div>
                  <ProgressBar item={c} />
                  <div className="flex items-center gap-2 text-xs text-text-muted">
                    <ProviderPill provider={c.provider} />
                    <span className="tabular-nums">{contagemEnviadas(c.stats.sent + c.stats.delivered + c.stats.read + c.stats.replied, c.stats.total)}</span>
                    <span className="ml-auto">{formatDateTime(c.startedAt ?? c.createdAt)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>

          {/* Desktop: tabela */}
          <div className="hidden md:block rounded-card border border-border bg-surface-raised overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-caption uppercase tracking-wide text-text-muted border-b border-border">
                  <th className="px-4 py-2.5 font-medium"><Trans>Campanha</Trans></th>
                  <th className="px-3 py-2.5 font-medium"><Trans>Canal</Trans></th>
                  <th className="px-3 py-2.5 font-medium"><Trans>Status</Trans></th>
                  <th className="px-3 py-2.5 font-medium w-48"><Trans>Progresso</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Env.</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Entr.</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Lidas</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Resp.</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Falhas</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Descadastrados</Trans></th>
                  <th className="px-3 py-2.5 font-medium text-right"><Trans>Custo</Trans></th>
                  <th className="px-3 py-2.5 font-medium"><Trans>Quando</Trans></th>
                  <th className="px-2 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((c) => {
                  const s = c.stats;
                  const isRunning = c.status === "running" || c.status === "scheduled";
                  return (
                    <tr key={c._id} className="cursor-pointer" onClick={() => openDetail(c._id)}>
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-text-primary truncate max-w-[220px]">{c.name}</p>
                        <p className="text-xs text-text-muted truncate max-w-[220px]">{c.creatorName ?? ""}{c.pausedReason ? ` · ${c.pausedReason}` : ""}</p>
                      </td>
                      <td className="px-3 py-2.5"><ProviderPill provider={c.provider} /></td>
                      <td className="px-3 py-2.5"><Badge variant={CAMPAIGN_STATUS_VARIANT[c.status]}>{CAMPAIGN_STATUS_LABELS[c.status]}</Badge></td>
                      <td className="px-3 py-2.5"><ProgressBar item={c} /></td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-text-primary">{s.sent + s.delivered + s.read + s.replied}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-text-secondary">{s.delivered + s.read + s.replied}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-text-secondary">{s.read + s.replied}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-brand-400">{s.replied}</td>
                      <td className={cn("px-3 py-2.5 text-right tabular-nums", s.failed > 0 ? "text-semantic-error" : "text-text-secondary")}>{s.failed}</td>
                      <td className={cn("px-3 py-2.5 text-right tabular-nums", s.optedOut > 0 ? "text-semantic-warning" : "text-text-secondary")}>{s.optedOut}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-text-secondary">{c.provider === "bridge" ? "—" : formatUsd(s.estimatedCostUsd)}</td>
                      <td className="px-3 py-2.5 text-xs text-text-muted tabular-nums whitespace-nowrap">{formatDateTime(c.startedAt ?? c.scheduledStartAt ?? c.createdAt)}</td>
                      <td className="px-2 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setMenuFor(menuFor === c._id ? null : c._id)}
                            className="h-9 w-9 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay"
                            aria-label={t`Ações`}
                          >
                            <MoreHorizontal size={16} />
                          </button>
                          {menuFor === c._id && (
                            <>
                              <div className="fixed inset-0 z-10" onClick={() => setMenuFor(null)} aria-hidden="true" />
                              <div className="absolute right-0 z-20 mt-1 min-w-[190px] rounded-xl border border-border bg-surface-overlay shadow-elevated p-1">
                                {c.status === "draft" && canManage && (
                                  <MenuItem icon={Pencil} label={t`Continuar rascunho`} onClick={() => { setMenuFor(null); setWizardId(c._id); }} />
                                )}
                                {isRunning && canManage && (
                                  <MenuItem icon={Pause} label={t`Pausar`} onClick={() => { setMenuFor(null); void act(t`Campanha pausada`,() => pause({ campaignId: c._id })); }} />
                                )}
                                {c.status === "paused" && canManage && (
                                  <MenuItem icon={Play} label={t`Retomar`} onClick={() => { setMenuFor(null); void act(t`Campanha retomada`,() => resume({ campaignId: c._id })); }} />
                                )}
                                {canManage && (
                                  <MenuItem icon={Copy} label={t`Duplicar`} onClick={() => { setMenuFor(null); void act(t`Duplicada como rascunho`,async () => { const id = await duplicate({ campaignId: c._id }); setWizardId(id); }); }} />
                                )}
                                {(isRunning || c.status === "paused") && canFull && (
                                  <MenuItem icon={XCircle} label={t`Cancelar`} danger onClick={() => { setMenuFor(null); void act(t`Campanha cancelada`,() => cancel({ campaignId: c._id })); }} />
                                )}
                                {["draft", "canceled", "completed", "failed"].includes(c.status) && canFull && (
                                  <MenuItem icon={Trash2} label={t`Excluir`} danger onClick={() => { setMenuFor(null); setConfirmDelete(c._id); }} />
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/*
        Fronteiras de erro nos dois pontos que recebem id CRU da URL
        (`?campanha=`, e o `groupChatId` que vira prévia de público): link
        truncado, campanha de outra org ou grupo que deixou de ser acompanhado
        fazem a query LANÇAR, e sem isto o ErrorBoundary do AuthLayout troca a
        página inteira por "Algo deu errado".
      */}
      {wizardId !== null && (
        <ErrorBoundary
          key={wizardId === "new" ? `wizard:new-${prefill?.groupChatIds?.[0] ?? "0"}` : `wizard:${wizardId}`}
          fallback={<></>}
        >
          <CampaignWizard
            organizationId={organizationId}
            campaignId={wizardId === "new" ? null : wizardId}
            {...(wizardId === "new" && prefill ? { prefill } : {})}
            onClose={() => {
              setWizardId(null);
              setPrefill(null);
            }}
            onLaunched={(id) => openDetail(id)}
          />
        </ErrorBoundary>
      )}
      {selectedId && wizardId === null && (
        <ErrorBoundary key={`detail:${selectedId}`} fallback={<></>}>
          <CampaignDetail
            organizationId={organizationId}
            campaignId={selectedId}
            onClose={closeDetail}
            onEdit={(id) => { closeDetail(); setWizardId(id); }}
            onDuplicated={(id) => { closeDetail(); setWizardId(id); }}
          />
        </ErrorBoundary>
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          const id = confirmDelete;
          setConfirmDelete(null);
          if (id) void act(t`Campanha excluída`,() => remove({ campaignId: id }));
        }}
        title={t`Excluir a campanha?`}
        description={t`Os destinatários e o relatório desta campanha serão apagados. As mensagens já enviadas continuam nas conversas.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />
    </div>
  );
}

function ProviderPill({ provider }: { provider: CampaignProvider }) {
  return (
    <Badge variant={provider === "bridge" ? "warning" : "brand"}>
      <span className="inline-flex items-center gap-1">
        {provider === "bridge" ? <Radio size={11} /> : <Cloud size={11} />}
        {provider === "bridge" ? t`WhatsApp por QR code` : t`WhatsApp oficial (Meta)`}
      </span>
    </Badge>
  );
}

function ProgressBar({ item }: { item: CampaignListItem }) {
  const s = item.stats;
  const done = s.total > 0 ? ((s.total - s.pending - s.queued) / s.total) * 100 : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 bg-surface-sunken rounded-full h-1.5 overflow-hidden">
        <div className="h-1.5 rounded-full bg-brand-600" style={{ width: `${Math.min(100, Math.max(done, s.total > 0 ? 1 : 0))}%` }} />
      </div>
      <span className="text-caption text-text-muted tabular-nums w-9 text-right">{Math.round(done)}%</span>
    </div>
  );
}

function MenuItem({ icon: Icon, label, onClick, danger }: { icon: React.ElementType; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm min-h-[40px] text-left",
        danger ? "text-semantic-error hover:bg-semantic-error/10" : "text-text-primary hover:bg-surface-raised"
      )}
    >
      <Icon size={14} /> {label}
    </button>
  );
}
