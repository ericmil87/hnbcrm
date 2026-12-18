import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import {
  AlertTriangle,
  ChevronDown,
  HardDrive,
  Inbox,
  Link2,
  LogOut,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Timer,
  Users,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { PermissionGate } from "@/components/guards/PermissionGate";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Spinner } from "@/components/ui/Spinner";
import { GroupAiPolicyModal } from "@/components/groups/GroupAiPolicyModal";
import { GroupMediaPolicyModal } from "@/components/groups/GroupMediaPolicyModal";
import { GroupMediaDefaultsSection } from "@/components/settings/GroupMediaDefaultsSection";
import { usePermissions } from "@/hooks/usePermissions";
import type { GroupChatDoc } from "@/components/inbox/types";
import { TAB_ROUTES } from "@/lib/routes";
import { relativeTime } from "@/lib/groupDisplay";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import {
  hasGroupMediaOverride,
  normalizeGroupMediaOverrides,
} from "@/lib/groupMedia";

/**
 * Painel "Grupos" do card de um número bridge (ao lado do histórico do
 * aparelho, e pelo mesmo motivo: a configuração é POR INSTÂNCIA do gateway).
 *
 * Ligar aqui exige o aceite de risco `bridgeGroupsAck` (D12) — a API é
 * não-oficial, grupo aumenta a exposição a banimento e os membros são
 * terceiros que nunca falaram com a empresa. Avisar e registrar o aceite, não
 * bloquear: a decisão é do operador.
 *
 * Acompanhar continua sendo opt-in POR GRUPO (D4): ligar no número só faz o
 * CRM LISTAR as salas.
 */
export function BridgeGroupsPanel({
  organizationId,
  config,
}: {
  organizationId: Id<"organizations">;
  config: {
    _id: Id<"channelConfigs">;
    displayName: string;
    status: "active" | "disabled" | "error";
    bridgeSessionState: string | null;
  };
}) {
  const navigate = useNavigate();
  const { can } = usePermissions(organizationId);

  const settings = useQuery(api.groupChats.listChannelGroupSettings, { organizationId });
  const mine = settings?.find((s) => s.channelConfigId === config._id);
  const enabled = mine?.groupsEnabled === true;
  const ackDone = (mine?.groupsAckAt ?? null) !== null;

  const groups = useQuery(
    api.groupChats.listGroups,
    enabled ? { organizationId, channelConfigId: config._id } : "skip"
  ) as GroupChatDoc[] | undefined;

  const acceptAck = useMutation(api.groupChats.acceptGroupsAck);
  const setGroupsEnabled = useMutation(api.groupChats.setGroupsEnabled);
  const setMonitored = useMutation(api.groupChats.setMonitored);
  const syncGroups = useAction(api.groupChats.syncGroups);
  const joinByInviteLink = useAction(api.groupChats.joinByInviteLink);
  const leaveGroup = useAction(api.groupChats.leaveGroup);

  const [expanded, setExpanded] = useState(false);
  const [ackOpen, setAckOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [aiGroup, setAiGroup] = useState<GroupChatDoc | null>(null);
  const [mediaGroup, setMediaGroup] = useState<GroupChatDoc | null>(null);
  const [confirmLeave, setConfirmLeave] = useState<GroupChatDoc | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  // Trava só O switch que está em voo — clique duplo num outro grupo enquanto
  // o primeiro ainda não confirmou não pode ficar bloqueado por ele.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [followAllBusy, setFollowAllBusy] = useState(false);

  const [joinOpen, setJoinOpen] = useState(false);
  const [joinLink, setJoinLink] = useState("");
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinPreview, setJoinPreview] = useState<
    { jid: string; subject: string; participantsCount: number } | null
  >(null);

  const paired = config.bridgeSessionState === "connected";
  const visible = useMemo(
    () => (groups ?? []).filter((g) => g.removedAt === undefined && g.leftAt === undefined),
    [groups]
  );
  const monitoredCount = visible.filter((g) => g.monitored).length;
  const groupCount = visible.length;
  const joinCount = joinPreview?.participantsCount ?? 0;
  const lastSyncLabel = mine?.lastSyncAt ? relativeTime(mine.lastSyncAt) : "";

  const runSync = async (silent = false) => {
    setSyncing(true);
    try {
      const result = await syncGroups({ channelConfigId: config._id });
      if (!silent) toast.success(result.detail);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível sincronizar os grupos.`));
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleEnabled = async () => {
    if (!enabled && !ackDone) {
      setAckOpen(true);
      return;
    }
    // Desligar desmarca TODOS os grupos acompanhados e arquiva as conversas —
    // religar não restaura nada. Tudo o mais destrutivo neste painel pergunta
    // antes; justo o que destrói mais ia direto no clique.
    if (enabled && monitoredCount > 0) {
      setConfirmDisable(true);
      return;
    }
    await applyToggleEnabled();
  };

  const applyToggleEnabled = async () => {
    setBusy(true);
    try {
      await setGroupsEnabled({ channelConfigId: config._id, enabled: !enabled });
      if (enabled) {
        toast.success(t`Grupos desligados neste número`);
      } else {
        toast.success(t`Grupos ligados — buscando a lista de salas`);
        setExpanded(true);
        void runSync(true);
      }
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível mudar o interruptor.`));
    } finally {
      setBusy(false);
    }
  };

  const handleAccept = async () => {
    setBusy(true);
    try {
      await acceptAck({ channelConfigId: config._id });
      await setGroupsEnabled({ channelConfigId: config._id, enabled: true });
      setAckOpen(false);
      setExpanded(true);
      toast.success(t`Grupos ligados — buscando a lista de salas`);
      void runSync(true);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível registrar o aceite.`));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMonitored = async (group: GroupChatDoc) => {
    setPendingId(group._id);
    try {
      await setMonitored({
        groupChatId: group._id as Id<"groupChats">,
        monitored: !group.monitored,
      });
      /* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */
      toast.success(
        group.monitored
          ? `Parou de acompanhar '${group.subject}'`
          : `Acompanhando '${group.subject}'`
      );
      /* eslint-enable lingui/no-unlocalized-strings */
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível mudar o acompanhamento.`));
    } finally {
      setPendingId(null);
    }
  };

  // Callout "falta um passo": acompanha todo mundo de uma vez quando ninguém
  // ainda escolheu nada. Sequencial (não Promise.all) para parar no primeiro
  // erro sem deixar o resto pela metade sem explicação.
  const handleFollowAll = async () => {
    setFollowAllBusy(true);
    try {
      let count = 0;
      for (const group of visible) {
        if (group.monitored) continue;
        await setMonitored({ groupChatId: group._id as Id<"groupChats">, monitored: true });
        count++;
      }
      toast.success(t`${count} grupo(s) em Conversas`);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível acompanhar os grupos.`));
    } finally {
      setFollowAllBusy(false);
    }
  };

  const handlePreviewJoin = async () => {
    setJoinBusy(true);
    try {
      const result = await joinByInviteLink({ channelConfigId: config._id, link: joinLink.trim() });
      setJoinPreview(result);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível ler esse convite`));
    } finally {
      setJoinBusy(false);
    }
  };

  const handleConfirmJoin = async () => {
    setJoinBusy(true);
    try {
      const result = await joinByInviteLink({
        channelConfigId: config._id,
        link: joinLink.trim(),
        confirm: true,
      });
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      toast.success(`Entrou em '${result.subject}'`);
      setJoinOpen(false);
      setJoinLink("");
      setJoinPreview(null);
      void runSync(true);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível entrar no grupo.`));
    } finally {
      setJoinBusy(false);
    }
  };

  const handleLeave = async (group: GroupChatDoc) => {
    try {
      const result = await leaveGroup({ groupChatId: group._id as Id<"groupChats"> });
      toast.success(result.detail);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível sair do grupo.`));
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
          <Users size={15} className="shrink-0 text-text-muted" />
          <span className="min-w-0">
            <span className="block text-sm text-text-primary"><Trans>Grupos neste número</Trans></span>
            <span
              className={cn(
                "block text-xs mt-0.5",
                enabled && visible.length > 0 && monitoredCount === 0
                  ? "text-semantic-warning"
                  : "text-text-muted"
              )}
            >
              {enabled
                ? visible.length > 0 && monitoredCount === 0
                  ? <Trans>{groupCount} grupo(s) · nenhum acompanhado ainda</Trans>
                  : <Trans>{groupCount} grupo(s) · {monitoredCount} acompanhado(s)</Trans>
                : <Trans>Acompanhar e responder salas de WhatsApp dentro do CRM</Trans>}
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
              {enabled ? <Trans>Ativado</Trans> : <Trans>Desativado</Trans>}
            </Badge>
          }
        >
          <Switch
            checked={enabled}
            onCheckedChange={() => void handleToggleEnabled()}
            label={t`Grupos neste número`}
            hideLabel
            disabled={busy || settings === undefined}
          />
        </PermissionGate>
      </div>

      {expanded && (
        <div className="mt-3 space-y-3 border-t border-border-subtle pt-3">
          {!enabled ? (
            <p className="text-xs text-text-muted leading-relaxed">
              <Trans>Desligado, o CRM não pede nem recebe nada de grupo neste número. Ao
              ligar você aceita o risco de usar grupos numa API não-oficial, e o
              CRM passa a LISTAR as salas — acompanhar cada uma continua sendo
              uma escolha separada.</Trans>
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <PermissionGate organizationId={organizationId} category="settings" level="manage">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={syncing || !paired}
                    onClick={() => void runSync()}
                  >
                    {syncing ? <Spinner size="sm" /> : <RefreshCw size={14} />}
                    <Trans>Atualizar lista</Trans>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setJoinOpen(true)}>
                    <Link2 size={14} />
                    <Trans>Entrar por link</Trans>
                  </Button>
                </PermissionGate>
                {mine?.lastSyncAt ? (
                  <span className="text-xs text-text-muted">
                    <Trans>Atualizado {lastSyncLabel}</Trans>
                  </span>
                ) : null}
                {!paired && (
                  <span className="text-xs text-text-muted"><Trans>Número precisa estar conectado</Trans></span>
                )}
              </div>

              {/* Falta um passo: a lista já chegou, mas ninguém escolheu
                  acompanhar nada — sem isto o admin liga o número, vê os
                  grupos aqui e não entende por que Conversas
                  continua vazia. */}
              {groups !== undefined && visible.length > 0 && monitoredCount === 0 && (
                <div className="flex gap-2.5 rounded-lg border border-brand-500/40 bg-brand-500/5 p-3">
                  <Inbox size={16} className="mt-0.5 shrink-0 text-brand-500" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div>
                      <p className="text-sm font-medium text-text-primary">
                        <Trans>Falta um passo: escolha os grupos</Trans>
                      </p>
                      <p className="mt-0.5 text-xs text-text-secondary leading-relaxed">
                        <Trans>Só os grupos que você acompanha aparecem em Conversas,
                        podem receber publicações programadas e ter a IA ligada. Os
                        demais ficam só listados — nada é lido nem guardado.</Trans>
                      </p>
                    </div>
                    <PermissionGate organizationId={organizationId} category="settings" level="manage">
                      {visible.length <= 10 && (
                        <Button size="sm" disabled={followAllBusy} onClick={() => void handleFollowAll()}>
                          {followAllBusy ? <Spinner size="sm" /> : null}
                          <Trans>Acompanhar todos ({groupCount})</Trans>
                        </Button>
                      )}
                    </PermissionGate>
                  </div>
                </div>
              )}

              <GroupMediaDefaultsSection
                organizationId={organizationId}
                channelConfigId={config._id}
                groupMedia={mine?.groupMedia}
                canManage={can("settings", "manage")}
              />

              {groups === undefined ? (
                <div className="flex justify-center py-4">
                  <Spinner size="md" />
                </div>
              ) : visible.length === 0 ? (
                <p className="text-xs text-text-muted">
                  <Trans>Este número não está em nenhum grupo — ou a lista ainda não foi
                  sincronizada.</Trans>
                </p>
              ) : (
                <ul className="space-y-2">
                  {visible.map((group) => {
                    const participants = group.participantsCount;
                    const lastActive = relativeTime(group.lastMessageAt);
                    const subject = group.subject;
                    return (
                    <li
                      key={group._id}
                      className="rounded-lg border border-border bg-surface-sunken p-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-text-primary">
                              {group.subject}
                            </span>
                            {group.weAreAdmin && (
                              <Badge variant="info">
                                <span className="inline-flex items-center gap-1">
                                  <ShieldCheck size={10} /> <Trans>admin</Trans>
                                </span>
                              </Badge>
                            )}
                            {group.isAnnounce && <Badge variant="warning"><Trans>anúncio</Trans></Badge>}
                            {group.isEphemeral && (
                              <Badge variant="default">
                                <span className="inline-flex items-center gap-1">
                                  <Timer size={10} /> <Trans>temporárias</Trans>
                                </span>
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-text-muted tabular-nums">
                            {participants === 1 ? (
                              <Trans>{participants} membro · ativo {lastActive}</Trans>
                            ) : (
                              <Trans>{participants} membros · ativo {lastActive}</Trans>
                            )}
                          </p>
                          {!group.monitored && (
                            <p className="mt-0.5 text-caption text-text-muted">
                              <Trans>Fora de Conversas</Trans>
                            </p>
                          )}
                        </div>
                        <PermissionGate
                          organizationId={organizationId}
                          category="settings"
                          level="manage"
                          fallback={
                            <Badge variant={group.monitored ? "success" : "default"}>
                              {group.monitored ? <Trans>Acompanhado</Trans> : <Trans>Fora</Trans>}
                            </Badge>
                          }
                        >
                          <div className="flex shrink-0 items-center gap-2">
                            <label
                              htmlFor={`monitor-${group._id}`}
                              className={cn(
                                "cursor-pointer text-xs",
                                group.monitored ? "font-medium text-semantic-success" : "text-text-muted"
                              )}
                            >
                              {group.monitored ? <Trans>Acompanhando</Trans> : <Trans>Acompanhar</Trans>}
                            </label>
                            <Switch
                              id={`monitor-${group._id}`}
                              checked={group.monitored}
                              onCheckedChange={() => void handleToggleMonitored(group)}
                              label={t`Acompanhar ${subject}`}
                              hideLabel
                              disabled={pendingId === group._id}
                            />
                          </div>
                        </PermissionGate>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {group.monitored && group.conversationId && (
                          <button
                            type="button"
                            onClick={() =>
                              navigate(`${TAB_ROUTES.inbox}?conversation=${group.conversationId}`)
                            }
                            className="inline-flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-caption text-text-secondary transition-colors hover:border-brand-500 hover:text-brand-400"
                          >
                            <MessageSquare size={11} />
                            <Trans>Abrir no inbox</Trans>
                          </button>
                        )}
                        <PermissionGate
                          organizationId={organizationId}
                          category="settings"
                          level="manage"
                        >
                          <button
                            type="button"
                            onClick={() => setAiGroup(group)}
                            className="inline-flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-caption text-text-secondary transition-colors hover:border-brand-500 hover:text-brand-400"
                          >
                            <Sparkles size={11} />
                            {group.ai?.mode === "mention" ? <Trans>IA · mencionada</Trans> : <Trans>IA</Trans>}
                          </button>
                          {group.monitored && (
                            <button
                              type="button"
                              onClick={() => setMediaGroup(group)}
                              className="inline-flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-caption text-text-secondary transition-colors hover:border-brand-500 hover:text-brand-400"
                            >
                              <HardDrive size={11} />
                              {hasGroupMediaOverride(normalizeGroupMediaOverrides(group.mediaPolicy))
                                ? <Trans>Mídia · própria</Trans>
                                : <Trans>Mídia</Trans>}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmLeave(group)}
                            className="inline-flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-caption text-text-secondary transition-colors hover:border-semantic-error hover:text-semantic-error"
                          >
                            <LogOut size={11} />
                            <Trans>Sair</Trans>
                          </button>
                        </PermissionGate>
                      </div>
                    </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      {/* Aceite de risco (D12) */}
      <Modal open={ackOpen} onClose={() => setAckOpen(false)} title={t`Ligar grupos neste número`}>
        <div className="space-y-4">
          <div className="flex gap-3 rounded-lg border border-semantic-warning/40 bg-semantic-warning/5 p-3">
            <AlertTriangle size={20} className="mt-0.5 shrink-0 text-semantic-warning" />
            <div className="space-y-2 text-sm text-text-secondary leading-relaxed">
              <p>
                <Trans>Este número fala com o WhatsApp por uma <strong>API não-oficial</strong>.
                Ela já carrega risco de banimento; grupos <strong>aumentam a exposição</strong>,
                porque o volume e a variedade de eventos crescem muito.</Trans>
              </p>
              <p>
                <Trans>Os membros de um grupo são <strong>terceiros</strong> — gente que</Trans>
                nunca falou com a sua empresa. Nomes e telefones deles vão passar
                a aparecer no CRM. Trate isso como dado pessoal (LGPD) e só
                <Trans>acompanhe salas em que a sua empresa tem base legal para estar.</Trans>
              </p>
              <p>
                <Trans>A Meta pode banir a conta a qualquer momento, sem aviso e sem
                recurso. Não use um número que você não pode perder.</Trans>
              </p>
            </div>
          </div>
          <p className="text-xs text-text-muted">
            <Trans>Ligar registra o aceite na auditoria com o seu nome. Depois disso, o
            CRM só LISTA os grupos — acompanhar cada sala continua sendo uma
            escolha separada.</Trans>
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAckOpen(false)} disabled={busy}>
              <Trans>Cancelar</Trans>
            </Button>
            <Button onClick={() => void handleAccept()} disabled={busy}>
              {busy ? <Spinner size="sm" /> : null}
              <Trans>Entendo o risco — ligar grupos</Trans>
            </Button>
          </div>
        </div>
      </Modal>

      {/* Entrar em grupo por link de convite */}
      <Modal
        open={joinOpen}
        onClose={() => {
          setJoinOpen(false);
          setJoinPreview(null);
        }}
        title={t`Entrar em grupo por link`}
      >
        <div className="space-y-3">
          <Input
            label={t`Link de convite`}
            placeholder="https://chat.whatsapp.com/…"
            value={joinLink}
            onChange={(e) => {
              setJoinLink(e.target.value);
              setJoinPreview(null);
            }}
          />
          {joinPreview && (
            <div className="rounded-lg border border-border bg-surface-sunken p-3">
              <p className="text-sm font-medium text-text-primary">{joinPreview.subject}</p>
              <p className="mt-0.5 text-xs text-text-muted tabular-nums">
                {joinCount === 1 ? <Trans>{joinCount} membro</Trans> : <Trans>{joinCount} membros</Trans>}
              </p>
              <p className="mt-2 text-xs text-text-muted">
                <Trans>Entrar coloca o número nesta sala de verdade. O grupo nasce <strong>sem acompanhamento</strong>: nada é ingerido até você
                marcar "Acompanhar".</Trans>
              </p>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setJoinOpen(false);
                setJoinPreview(null);
              }}
              disabled={joinBusy}
            >
              <Trans>Cancelar</Trans>
            </Button>
            {joinPreview ? (
              <Button onClick={() => void handleConfirmJoin()} disabled={joinBusy}>
                {joinBusy ? <Spinner size="sm" /> : null}
                <Trans>Entrar no grupo</Trans>
              </Button>
            ) : (
              <Button
                onClick={() => void handlePreviewJoin()}
                disabled={joinBusy || joinLink.trim().length === 0}
              >
                {joinBusy ? <Spinner size="sm" /> : null}
                <Trans>Ver o grupo</Trans>
              </Button>
            )}
          </div>
        </div>
      </Modal>

      {aiGroup && (
        <GroupAiPolicyModal open group={aiGroup} onClose={() => setAiGroup(null)} />
      )}
      {mediaGroup && (
        <GroupMediaPolicyModal open group={mediaGroup} onClose={() => setMediaGroup(null)} />
      )}

      <ConfirmDialog
        open={confirmDisable}
        onClose={() => setConfirmDisable(false)}
        onConfirm={() => {
          setConfirmDisable(false);
          void applyToggleEnabled();
        }}
        title={t`Desligar os grupos deste número?`}
        description={t`Os ${monitoredCount} grupo(s) acompanhados serão desmarcados e as conversas deles saem da caixa de entrada. Religar o interruptor NÃO restaura as escolhas — você terá de marcar "Acompanhar" grupo a grupo de novo. As mensagens já recebidas continuam guardadas.`}
        confirmLabel={t`Desligar mesmo assim`}
        variant="danger"
      />

      <ConfirmDialog
        open={confirmLeave !== null}
        onClose={() => setConfirmLeave(null)}
        onConfirm={() => {
          const target = confirmLeave;
          setConfirmLeave(null);
          if (target) void handleLeave(target);
        }}
        title={
          // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
          confirmLeave ? `Sair de '${confirmLeave.subject}'?` : "Sair do grupo?"
        }
        description={t`O número sai da sala no WhatsApp — os membros veem a saída. Voltar exige um convite novo. A ação é registrada na auditoria.`}
        confirmLabel={t`Sair do grupo`}
        variant="danger"
      />
    </div>
  );
}
