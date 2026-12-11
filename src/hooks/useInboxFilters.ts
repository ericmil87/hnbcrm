import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { useChannelOwnerNames } from "@/hooks/useChannelOwnerNames";
import { useInboxChannelAccounts } from "@/hooks/useInboxChannelAccounts";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePermissions } from "@/hooks/usePermissions";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import {
  INBOX_FILTER_STORAGE_KEY,
  accountChipOptions,
  accountFullLabel,
  type InboxChannelAccount,
  parseStoredInboxFilter,
  sanitizeInboxFilter,
  showChannelChip,
  type InboxFilterState,
} from "@/lib/channelAccounts";
import {
  isPlausibleConvexId,
  KIND_FILTER_KEY,
  readKindFilter,
  type ConversationKindFilter,
  type InboxAiFilter,
  type InboxChipState,
} from "@/lib/inboxState";
import { booleanParam, enumParam, stringParam } from "@/lib/searchParamState";
import {
  RELATION_PARAM_VALUES,
  relationArgs as toRelationArgs,
  relationFilterFromParam,
  relationParamFromFilter,
  type RelationFilter,
} from "@/lib/contactRelationList";
import {
  accountOptionWithOwners,
  seesWholeOrgRole,
  showNoOwnedNumberEmpty,
} from "@/lib/memberScopeUi";
import {
  EMPTY_QUEUE_FILTER,
  queueFilterArgs,
  type InboxQueueFilter,
} from "@/components/inbox/central/InboxQueueBar";
import { track } from "@/lib/analytics";

/**
 * Filtros da lista de Conversas.
 * - Estado de tela, na URL (replace, não polui o histórico): `?archived=1`,
 *   `?label=<id>`, `?unread=1` (chip "Não lidas"), `?mine=1` ("Minhas", celular e desktop),
 *   `?stage=<stageId>` (etapa do funil), `?ai=on|off` (IA atendendo / desligada) e
 *   `?tipo=leads|pessoais|equipe|fornecedores|parceiros|robos|semtipo` (tipo de contato);
 *   os quatro últimos são filtros de servidor.
 * - Preferência pessoal, em `localStorage`: Diretas/Grupos e Canal/Conta.
 * - Fila (Central, opcional por org): estado local.
 */
export function useInboxFilters(organizationId: Id<"organizations">) {
  const archivedParam = useSearchParamState("archived", booleanParam);
  const labelParam = useSearchParamState("label", stringParam);
  const unreadParam = useSearchParamState("unread", booleanParam);
  // "Minhas": valem no celular (chip) e no desktop (botão); filtro de servidor (`mine`).
  const mineParam = useSearchParamState("mine", booleanParam);
  const mine = mineParam.value;
  const mineArgs = mine ? { mine: true as const } : {};
  const setMine = (next: boolean) => {
    mineParam.set(next);
    if (next) track("conversation_filter_used", { filter: "mine" });
  };
  // Etapa do funil e IA: filtros de servidor (`stageId`, `ai`), celular e desktop.
  const stageParam = useSearchParamState("stage", stringParam);
  const aiParam = useSearchParamState("ai", enumParam<"" | InboxAiFilter>(["", "on", "off"], ""));
  // Id colado/corrompido na URL nunca vira arg (o validator do servidor recusaria a query inteira).
  const stageId = isPlausibleConvexId(stageParam.value) ? stageParam.value : null;
  const stageArgs = stageId ? { stageId: stageId as Id<"stages"> } : {};
  const aiFilter: InboxAiFilter | null = aiParam.value || null;
  const aiArgs = aiFilter ? { ai: aiFilter } : {};
  const setStageId = (next: string | null) => {
    stageParam.set(next);
    if (next) track("conversation_filter_used", { filter: "stage" });
  };
  const setAiFilter = (next: InboxAiFilter | null) => {
    aiParam.set(next ?? "");
    if (next) track("conversation_filter_used", { filter: "ai" });
  };
  // Tipo de contato (`relation` no servidor): Leads, Pessoais e os de "Mais filtros".
  const relationParam = useSearchParamState("tipo", enumParam<string>(RELATION_PARAM_VALUES, ""));
  const relationFilter: RelationFilter | null = relationFilterFromParam(relationParam.value);
  const relationArgs = toRelationArgs(relationFilter);
  const setRelationFilter = (next: RelationFilter | null) => {
    relationParam.set(relationParamFromFilter(next) ?? "");
    if (next) track("conversation_filter_used", { filter: "relation" });
  };
  const showArchived = archivedParam.value;
  // "Não lidas" é chip nos dois layouts (celular e desktop).
  const unreadOnly = unreadParam.value;
  const unreadArgs = unreadOnly ? { unreadOnly: true as const } : {};
  const setShowArchived = archivedParam.set;
  /** Celular: abrir Arquivadas desliga "Não lidas" na mesma escrita da URL. */
  const openArchived = () => archivedParam.set(true, { also: { unread: null, mine: null, stage: null, ai: null, tipo: null } });

  const conversationLabels = useQuery(api.conversations.listLabels, { organizationId });
  // Etiqueta apagada (ou colada de outra org) na URL não pode deixar a lista
  // vazia sem controle para sair: id que não existe mais vale como "sem filtro".
  const filterLabelId =
    labelParam.value && (conversationLabels === undefined || conversationLabels.some((l) => l._id === labelParam.value))
      ? labelParam.value
      : null;
  const setFilterLabelId = (next: string | null) => {
    labelParam.set(next);
    if (next) track("conversation_filter_used", { filter: "label" });
  };

  // Diretas x grupos (v0.57). Persistido porque quem acompanha 30 grupos quase
  // sempre quer a mesma aba de novo; leitura e escrita protegidas porque o
  // localStorage lança em janela anônima e com dados de site bloqueados.
  const [kindFilter, setKindFilter] = useState<ConversationKindFilter>(() => readKindFilter());
  useEffect(() => {
    try {
      window.localStorage.setItem(KIND_FILTER_KEY, kindFilter);
    } catch {
      /* sem persistência é só perder a preferência, não quebrar a tela */
    }
  }, [kindFilter]);

  // Chips Canal e Conta (D11; valem para WhatsApp com 2+ números, sem módulo
  // Meta). Persistidos com try/catch, como o filtro acima. O valor salvo é
  // validado contra as contas atuais antes de virar arg da query.
  const {
    accounts: channelAccounts,
    byId: accountById,
    isLoading: channelAccountsLoading,
  } = useInboxChannelAccounts(organizationId);
  const [storedChannelFilter, setStoredChannelFilter] = useState<InboxFilterState>(() => {
    try {
      return parseStoredInboxFilter(window.localStorage.getItem(INBOX_FILTER_STORAGE_KEY));
    } catch {
      return { channel: null, configId: null };
    }
  });
  const sanitizedFilter = sanitizeInboxFilter(channelAccounts, storedChannelFilter);
  const channelChipVisible = showChannelChip(channelAccounts);
  const accountChoices = accountChipOptions(channelAccounts, sanitizedFilter.channel);
  // Filtro escondido (chip invisível) nunca fica ativo às cegas.
  const channelFilter: InboxFilterState = {
    channel: channelChipVisible ? sanitizedFilter.channel : null,
    configId: accountChoices.length > 0 ? sanitizedFilter.configId : null,
  };
  const updateChannelFilter = (next: InboxFilterState) => {
    setStoredChannelFilter(next);
    if (next.channel || next.configId) track("conversation_filter_used", { filter: "channel" });
    try {
      window.localStorage.setItem(INBOX_FILTER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* sem persistência é só perder a preferência */
    }
  };
  const channelOptions = Array.from(new Set(channelAccounts.map((a) => a.channel)));
  const channelArgs = {
    ...(channelFilter.channel
      ? { channel: channelFilter.channel as "whatsapp" | "instagram" | "messenger" }
      : {}),
    ...(channelFilter.configId
      ? { channelConfigId: channelFilter.configId as Id<"channelConfigs"> }
      : {}),
  };

  // MVP "Central" (opcional por org): filas por setor/unidade, chips e o
  // roteamento no header. Com os módulos desligados nada disto aparece e
  // `getConversations` recebe exatamente os args de antes.
  const { modules: centralModules, anyEnabled: centralEnabled } = useOrgModules(organizationId);
  const queuesEnabled = centralModules.departments || centralModules.units;
  const [queueFilter, setQueueFilter] = useState<InboxQueueFilter>(EMPTY_QUEUE_FILTER);
  const inboxQueues = useQuery(
    api.conversationRouting.getInboxQueues,
    queuesEnabled ? { organizationId } : "skip"
  );
  const queueArgs = queueFilterArgs(queueFilter, centralModules);
  const queueFilterActive = Object.keys(queueArgs).length > 0;
  // Carteira por responsável: quem vê tudo lê os responsáveis no filtro de conta ("Vendas · Ana");
  // o atendente restrito sem número algum ganha um estado vazio próprio. Módulo desligado = nada muda.
  const { role, can } = usePermissions(organizationId);
  const memberScopeOn = centralModules.memberScope;
  const showOwnersInFilter =
    memberScopeOn && seesWholeOrgRole(role) && can("settings", "view") && accountChoices.length > 0;
  const ownerNames = useChannelOwnerNames(organizationId, showOwnersInFilter, showOwnersInFilter);
  const accountLabelFor = (a: InboxChannelAccount) =>
    accountOptionWithOwners(accountFullLabel(a), ownerNames.get(a._id as string) ?? []);
  const noOwnedNumber = showNoOwnedNumberEmpty({
    moduleOn: memberScopeOn,
    role,
    visibleChannelCount: channelAccountsLoading ? undefined : channelAccounts.length,
  });
  const unitById = new Map((inboxQueues?.units ?? []).map((u) => [u._id as string, u]));
  const departmentById = new Map((inboxQueues?.departments ?? []).map((d) => [d._id as string, d]));

  /** Chips do celular: etiqueta e "Não lidas" numa escrita só da URL; tipo no localStorage. */
  const applyChipState = (next: InboxChipState) => {
    if (next.unreadOnly && !unreadOnly) track("conversation_filter_used", { filter: "unread" });
    if (next.kind !== kindFilter) setKindFilter(next.kind);
    if (next.channel !== channelFilter.channel || next.configId !== channelFilter.configId) {
      updateChannelFilter({ channel: next.channel, configId: next.configId });
    }
    if (
      next.unreadOnly !== unreadOnly ||
      next.labelId !== filterLabelId ||
      next.mine !== mine ||
      next.stageId !== stageId ||
      next.ai !== aiFilter ||
      (next.relation ?? null) !== relationFilter
    ) {
      if (next.labelId && next.labelId !== filterLabelId) track("conversation_filter_used", { filter: "label" });
      unreadParam.set(next.unreadOnly, {
        also: {
          label: next.labelId,
          mine: next.mine ? "1" : null,
          stage: next.stageId,
          ai: next.ai,
          tipo: relationParamFromFilter(next.relation ?? null),
        },
      });
    }
  };

  return {
    // URL
    showArchived,
    unreadOnly,
    unreadArgs,
    mine,
    mineArgs,
    setMine,
    stageId,
    stageArgs,
    setStageId,
    aiFilter,
    aiArgs,
    setAiFilter,
    relationFilter,
    relationArgs,
    setRelationFilter,
    openArchived,
    applyChipState,
    setShowArchived,
    filterLabelId,
    setFilterLabelId,
    conversationLabels,
    // localStorage
    kindFilter,
    setKindFilter,
    channelAccounts,
    accountById,
    channelFilter,
    updateChannelFilter,
    channelChipVisible,
    accountChoices,
    accountLabelFor,
    noOwnedNumber,
    channelOptions,
    channelArgs,
    // Central
    centralModules,
    centralEnabled,
    queuesEnabled,
    queueFilter,
    setQueueFilter,
    inboxQueues,
    queueArgs,
    queueFilterActive,
    unitById,
    departmentById,
  };
}
