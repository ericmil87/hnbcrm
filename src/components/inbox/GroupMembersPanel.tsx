import { Tooltip } from "@/components/ui/Tooltip";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Crown, Search, Send, ShieldCheck, UserPlus, UserRound, Users } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { SlideOver } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { usePermissions } from "@/hooks/usePermissions";
import { useInfiniteSentinel } from "@/hooks/useInfiniteSentinel";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";
import {
  formatGroupPhone,
  groupSenderColor,
  initialsOf,
  maskPhone,
  participantDisplayName,
  participantKeyOf,
} from "@/lib/groupDisplay";
import type { GroupChatDoc, GroupParticipant } from "./types";

interface GroupMembersPanelProps {
  open: boolean;
  groupChatId: Id<"groupChats">;
  organizationId: Id<"organizations">;
  onClose: () => void;
  /** Abre o contato de um membro já conhecido, sobreposto a este painel. */
  onOpenContact?: (contactId: Id<"contacts">) => void;
  /**
   * Disparo 1 a 1 para os membros selecionados (F5). Ausente = sem permissão de
   * campanhas, e o botão fica desabilitado. Recebe os telefones já filtrados
   * (só quem expõe número) e o grupo de origem, que a campanha guarda como
   * `sourceGroupChatId` para o relatório por grupo.
   */
  onDispatchSelected?: (phones: string[], groupChatId: Id<"groupChats">) => void;
}

/** Página do painel (a query corta em 50 no servidor). */
const MEMBERS_PAGE_SIZE = 50;

/**
 * Slide-over com os membros de um grupo.
 *
 * Duas regras do plano moldam esta tela:
 *  - **D3:** membro NÃO é contato. O chip "Contato" só aparece quando o
 *    telefone já era conhecido, e virar lead é um clique explícito.
 *  - **LGPD:** são terceiros. O telefone aparece mascarado; inteiro só para
 *    quem tem `inbox:view_all`.
 *
 * Perf (Convex I/O, onda 2): os membros vêm PAGINADOS de
 * `groupChats.listGroupMembers` (50 por vez, scroll infinito + "Carregar
 * mais"), e a busca é no servidor (nome sem acento/caixa, ou começo do
 * telefone com e sem 55 e com e sem o 9º dígito — `convex/lib/groupMemberSearch.ts`).
 * Busca pelo FIM do número (os 4 dígitos que aparecem mascarados, ••••5729)
 * NÃO existe: o índice de telefone só serve prefixo. O `getGroup` aqui só traz
 * o cabeçalho (assunto e contagem), sem a lista.
 */
export function GroupMembersPanel({
  open,
  groupChatId,
  organizationId,
  onClose,
  onOpenContact,
  onDispatchSelected,
}: GroupMembersPanelProps) {
  const navigate = useNavigate();
  const { can } = usePermissions(organizationId);
  const canSeeFullPhone = can("inbox", "view_all");
  const canCreateLead = can("leads", "edit_own") && can("contacts", "edit");

  const group = useQuery(
    api.groupChats.getGroup,
    open ? { groupChatId } : "skip"
  ) as (GroupChatDoc & { selfKey?: string | null }) | null | undefined;

  const createLeadFromMember = useMutation(api.groupChats.createLeadFromMember);

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  // A seleção guarda o PARTICIPANTE, não só a chave: com paginação/busca, quem
  // foi marcado pode não estar mais na página carregada.
  const [selected, setSelected] = useState<Map<string, GroupParticipant>>(() => new Map());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);

  const {
    results: members,
    status: membersStatus,
    loadMore,
  } = usePaginatedQuery(
    api.groupChats.listGroupMembers,
    open
      ? { groupChatId, ...(debouncedSearch ? { search: debouncedSearch } : {}) }
      : "skip",
    { initialNumItems: MEMBERS_PAGE_SIZE }
  );
  const canLoadMore = membersStatus === "CanLoadMore";
  const loadingMore = membersStatus === "LoadingMore";
  const loadingFirstPage = membersStatus === "LoadingFirstPage";

  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useInfiniteSentinel({
    enabled: canLoadMore,
    loading: loadingMore,
    onReach: () => loadMore(MEMBERS_PAGE_SIZE),
    root: scrollRef,
    resetKey: debouncedSearch,
  });

  const filtered = useMemo(
    () =>
      (members as GroupParticipant[]).map((p) => ({
        participant: p,
        key: participantKeyOf(p),
        label: participantDisplayName(p, canSeeFullPhone),
      })),
    [members, canSeeFullPhone]
  );

  const selectedRows = useMemo(() => Array.from(selected.values()), [selected]);
  const selectedPhones = useMemo(
    () => selectedRows.map((p) => p.phone).filter((p): p is string => !!p),
    [selectedRows]
  );
  const selectedWithoutLead = useMemo(
    () => selectedRows.filter((p) => !p.contactId && p.phone),
    [selectedRows]
  );

  const toggle = (key: string, participant: GroupParticipant) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(key)) next.delete(key);
      else next.set(key, participant);
      return next;
    });
  };

  const handleCreateLead = async (participant: GroupParticipant) => {
    const key = participantKeyOf(participant);
    setBusyKey(key);
    try {
      const result = await createLeadFromMember({ groupChatId, participantKey: key });
      const nome = participantDisplayName(participant);
      toast.success(
        result.created
          ? t`Lead criado para ${nome}`
          : t`${nome} já era contato — lead vinculado`
      );
      navigate(`${TAB_ROUTES.board}?lead=${result.leadId}`);
      onClose();
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível criar o lead.`));
    } finally {
      setBusyKey(null);
    }
  };

  const handleBulkCreateLeads = async () => {
    const targets = selectedWithoutLead;
    if (targets.length === 0) return;
    setBulkProgress({ done: 0, total: targets.length });
    let created = 0;
    let failed = 0;
    // Sequencial de propósito: cada chamada faz find-or-create de contato E de
    // lead, e disparar N em paralelo criaria corrida entre duas chamadas para
    // o mesmo telefone (dois membros podem compartilhar número).
    for (const participant of targets) {
      try {
        await createLeadFromMember({
          groupChatId,
          participantKey: participantKeyOf(participant),
        });
        created += 1;
      } catch {
        failed += 1;
      }
      setBulkProgress({ done: created + failed, total: targets.length });
    }
    setBulkProgress(null);
    setSelected(new Map());
    if (failed === 0) toast.success(t`${created} lead(s) criado(s)`);
    else toast.warning(t`${created} lead(s) criado(s), ${failed} falharam`);
  };

  // Quem é "você" na sala é decidido no SERVIDOR (`isSelf` por participante):
  // a chave crua do nosso número não desce mais para o cliente sob o gate de
  // inbox (review de segurança nº 9).
  const totalMembers = group?.participantsCount ?? 0;
  const assunto = group?.subject ?? "";
  const encontrados = filtered.length;
  const semLead = selectedWithoutLead.length;
  const selecionados = selected.size;

  return (
    <SlideOver
      open={open}
      onClose={onClose}
      title={group ? t`Membros · ${assunto}` : t`Membros`}
      titleIcon={<Users size={18} className="text-brand-500 shrink-0" />}
      bodyClassName="flex-1 min-h-0 flex flex-col overflow-hidden"
    >
      {group === undefined ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner size="lg" />
        </div>
      ) : group === null ? (
        <p className="p-6 text-sm text-text-muted"><Trans>Grupo não encontrado.</Trans></p>
      ) : (
        <>
          <div className="shrink-0 border-b border-border px-4 md:px-6 py-3 space-y-2">
            <div className="flex items-center gap-2 text-xs text-text-muted">
              <span className="tabular-nums">
                {totalMembers === 1 ? <Trans>{totalMembers} membro</Trans> : <Trans>{totalMembers} membros</Trans>}
              </span>
              {debouncedSearch && !loadingFirstPage && (
                <span className="tabular-nums">
                  {canLoadMore
                    ? encontrados === 1 ? <Trans>· {encontrados}+ encontrado</Trans> : <Trans>· {encontrados}+ encontrados</Trans>
                    : encontrados === 1 ? <Trans>· {encontrados} encontrado</Trans> : <Trans>· {encontrados} encontrados</Trans>}
                </span>
              )}
            </div>
            <div className="relative">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t`Buscar por nome ou começo do telefone`}
                aria-label={t`Buscar membro`}
                className="h-9 w-full rounded-full border border-border-strong bg-surface-sunken pl-9 pr-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 [&::-webkit-search-cancel-button]:hidden"
              />
            </div>
          </div>

          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto">
            {loadingFirstPage ? (
              <div className="flex items-center justify-center p-6">
                <Spinner size="md" />
              </div>
            ) : filtered.length === 0 ? (
              <p className="p-6 text-center text-sm text-text-muted">
                {debouncedSearch
                  ? <Trans>Nenhum membro com esse nome ou telefone.</Trans>
                  : <Trans>Nenhum participante conhecido ainda — atualize a lista de grupos.</Trans>}
              </p>
            ) : (
              <>
              <ul className="divide-y divide-border">
                {filtered.map(({ participant, key, label }) => {
                  const isSelf = participant.isSelf === true;
                  const color = groupSenderColor(key);
                  const phoneText = participant.phone
                    ? canSeeFullPhone
                      ? formatGroupPhone(participant.phone)
                      : maskPhone(participant.phone)
                    : t`sem telefone visível`;
                  return (
                    <li key={key} className="flex items-start gap-3 px-4 md:px-6 py-3">
                      <input
                        type="checkbox"
                        checked={selected.has(key)}
                        onChange={() => toggle(key, participant)}
                        aria-label={t`Selecionar ${label}`}
                        className="mt-1.5 h-4 w-4 shrink-0 rounded border-border-strong bg-surface-sunken accent-brand-600"
                      />
                      <span
                        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                        style={{ backgroundColor: color }}
                        aria-hidden
                      >
                        {initialsOf(label)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-text-primary">
                            {label}
                          </span>
                          {isSelf && <Badge variant="brand"><Trans>você</Trans></Badge>}
                          {participant.isSuperAdmin ? (
                            <Badge variant="warning">
                              <span className="inline-flex items-center gap-1">
                                <Crown size={10} /> <Trans>Dono</Trans>
                              </span>
                            </Badge>
                          ) : participant.isAdmin ? (
                            <Badge variant="info">
                              <span className="inline-flex items-center gap-1">
                                <ShieldCheck size={10} /> <Trans>Admin</Trans>
                              </span>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-text-muted tabular-nums">
                          {phoneText}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          {participant.contactId ? (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenContact?.(participant.contactId as Id<"contacts">)
                              }
                              disabled={!onOpenContact}
                              className="inline-flex items-center gap-1 rounded-full bg-brand-500/15 px-2 py-0.5 text-caption font-medium text-brand-400 transition-colors hover:bg-brand-500/25 disabled:opacity-60"
                            >
                              <UserRound size={11} />
                              <Trans>Abrir contato</Trans>
                            </button>
                          ) : canCreateLead && participant.phone && !isSelf ? (
                            <button
                              type="button"
                              onClick={() => void handleCreateLead(participant)}
                              disabled={busyKey === key || bulkProgress !== null}
                              className="inline-flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-caption font-medium text-text-secondary transition-colors hover:border-brand-500 hover:text-brand-400 disabled:opacity-50"
                            >
                              {busyKey === key ? <Spinner size="sm" /> : <UserPlus size={11} />}
                              <Trans>Criar lead deste membro</Trans>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {/* Scroll infinito: o sentinela chama o mesmo handler do botão,
                  que fica como fallback (lista menor que a tela não rola). */}
              <div ref={sentinelRef} aria-hidden="true" className="h-px" />
              {(canLoadMore || loadingMore) && (
                <div className="flex justify-center px-4 py-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={loadingMore}
                    onClick={() => loadMore(MEMBERS_PAGE_SIZE)}
                  >
                    {loadingMore ? <Spinner size="sm" /> : null}
                    <Trans>Carregar mais</Trans>
                  </Button>
                </div>
              )}
              </>
            )}
          </div>

          {selected.size > 0 && (
            <div className="shrink-0 border-t border-border bg-surface-raised px-4 md:px-6 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto text-xs text-text-secondary tabular-nums">
                  {selecionados === 1 ? <Trans>{selecionados} selecionado</Trans> : <Trans>{selecionados} selecionados</Trans>}
                  {bulkProgress && ` · ${bulkProgress.done}/${bulkProgress.total}`}
                </span>
                <Button variant="ghost" size="sm" onClick={() => setSelected(new Map())}>
                  <Trans>Limpar</Trans>
                </Button>
                {canCreateLead && (
                  <Tooltip content={selectedWithoutLead.length === 0
                        ? t`Os selecionados já são contatos (ou não expõem telefone)`
                        : undefined} asInfo>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={selectedWithoutLead.length === 0 || bulkProgress !== null}
                      onClick={() => void handleBulkCreateLeads()}
                    >
                      {bulkProgress ? <Spinner size="sm" /> : <UserPlus size={14} />}
                      <Trans>Criar leads dos selecionados ({semLead})</Trans>
                    </Button>
                  </Tooltip>
                )}
                <Tooltip content={onDispatchSelected
                      ? t`Abre uma campanha com os números selecionados`
                      : t`Precisa de permissão para gerenciar campanhas`} asInfo>
                  <Button
                    size="sm"
                    disabled={!onDispatchSelected || selectedPhones.length === 0}
                    onClick={() => onDispatchSelected?.(selectedPhones, groupChatId)}
                  >
                    <Send size={14} />
                    <Trans>Disparar para selecionados</Trans>
                  </Button>
                </Tooltip>
              </div>
              {!onDispatchSelected && (
                <p className="mt-1.5 text-caption text-text-muted">
                  <Trans>Disparar para membros exige permissão de campanhas.</Trans>
                </p>
              )}
            </div>
          )}
        </>
      )}
    </SlideOver>
  );
}

/** Botão compacto "N membros" do header da conversa de grupo. */
export function GroupMembersButton({
  participantsCount,
  onClick,
  className,
}: {
  participantsCount: number;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1 rounded-full text-xs text-text-muted transition-colors hover:text-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500",
        className
      )}
      aria-label={t`Ver membros do grupo`}
    >
      <Users size={13} className="shrink-0" />
      <span className="tabular-nums">
        {participantsCount === 1 ? <Trans>{participantsCount} membro</Trans> : <Trans>{participantsCount} membros</Trans>}
      </span>
    </button>
  );
}
