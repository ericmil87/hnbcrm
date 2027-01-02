import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { track } from "@/lib/analytics";
import { sizeBucket } from "@/lib/analytics/buckets";
import type { BulkAction } from "@/lib/analytics/events";
import { bulkMoveNotice, type BulkNotice } from "@/lib/bulkMoveNotice";
import { t } from "@lingui/core/macro";
import type { LostReasonKey } from "../../../convex/lib/lostReasons";

export interface PendingBulk {
  run: () => Promise<unknown>;
  title: string;
  description: string;
}

/** Lote rumo a uma etapa de perda, à espera do motivo (um só para todos). */
export interface BulkLoss {
  count: number;
  submit: (reason: { closedReason: string | undefined; lossReasonKey?: LostReasonKey }) => Promise<boolean>;
  cancel: () => void;
}

/**
 * Seleção da lista e ações em lote (mover, atribuir, etiquetar, arquivar).
 * Acima de 5 leads pede confirmação, como o padrão da Caixa de Entrada.
 */
export function useFunnelBulkActions(organizationId: Id<"organizations">, showArchived: boolean) {
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(() => new Set());
  const [pendingBulk, setPendingBulk] = useState<PendingBulk | null>(null);
  const [lossStageId, setLossStageId] = useState<Id<"stages"> | null>(null);
  const selectedCount = selectedLeadIds.size;

  const bulkMoveLeads = useMutation(api.leads.bulkMoveLeads);
  const bulkAssignLeads = useMutation(api.leads.bulkAssignLeads);
  const bulkAddTags = useMutation(api.leads.bulkAddTags);
  const bulkArchiveLeads = useMutation(api.leads.bulkArchiveLeads);

  const toggleSelectLead = (id: string) => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const clearSelection = () => setSelectedLeadIds(new Set());
  const toggleSelectAll = (allIds: string[]) => {
    const allSelected = allIds.length > 0 && selectedLeadIds.size === allIds.length;
    setSelectedLeadIds(allSelected ? new Set() : new Set(allIds));
  };

  const runBulk = async <R,>(
    action: BulkAction,
    fn: (ids: Id<"leads">[]) => Promise<R>,
    successMsg: (n: number, result: R) => string | BulkNotice
  ) => {
    const ids = Array.from(selectedLeadIds) as Id<"leads">[];
    if (ids.length === 0) return false;
    try {
      const result = await fn(ids);
      const size_bucket = sizeBucket(ids.length);
      if (size_bucket) track("leads_bulk_action", { action, size_bucket });
      const message = successMsg(ids.length, result);
      if (typeof message === "string") toast.success(message);
      else toast[message.tone](message.text);
      clearSelection();
      return true;
    } catch {
      toast.error(t`Não foi possível concluir a ação em lote.`);
      return false;
    }
  };
  const guardBulk = (run: () => Promise<unknown>, title: string, description: string) => {
    if (selectedLeadIds.size > 5) setPendingBulk({ run, title, description });
    else void run();
  };

  const runMove = (stageId: Id<"stages">, reason?: Parameters<BulkLoss["submit"]>[0]) =>
    runBulk(
      "move",
      (ids) => bulkMoveLeads({ organizationId, leadIds: ids, stageId, ...reason }),
      (_, result) => bulkMoveNotice(result)
    );
  // Etapa de perda pede o motivo, e esse diálogo já é a confirmação do lote.
  const handleBulkMove = (stageId: string, isLost: boolean) => {
    if (isLost) {
      setLossStageId(stageId as Id<"stages">);
      return;
    }
    guardBulk(
      () => runMove(stageId as Id<"stages">),
      t`Mover leads`,
      t`Mover ${selectedCount} leads para outra etapa?`
    );
  };
  const bulkLoss: BulkLoss | null = lossStageId
    ? { count: selectedCount, submit: (reason) => runMove(lossStageId, reason), cancel: () => setLossStageId(null) }
    : null;
  const handleBulkAssign = (memberId: string | null) =>
    guardBulk(
      () =>
        runBulk(
          "assign",
          (ids) =>
            bulkAssignLeads({
              organizationId,
              leadIds: ids,
              assignedTo: memberId ? (memberId as Id<"teamMembers">) : undefined,
            }),
          (n) => (n === 1 ? t`${n} lead atualizado` : t`${n} leads atualizados`)
        ),
      t`Atribuir leads`,
      t`Alterar o responsável de ${selectedCount} leads?`
    );
  const handleBulkAddTag = (tag: string) =>
    guardBulk(
      () =>
        runBulk(
          "tag",
          (ids) => bulkAddTags({ organizationId, leadIds: ids, tags: [tag] }),
          (n) => (n === 1 ? t`Etiqueta aplicada a ${n} lead` : t`Etiqueta aplicada a ${n} leads`)
        ),
      t`Etiquetar leads`,
      t`Aplicar a etiqueta "${tag}" a ${selectedCount} leads?`
    );
  const handleBulkArchive = () =>
    guardBulk(
      () =>
        runBulk(
          showArchived ? "restore" : "archive",
          (ids) => bulkArchiveLeads({ organizationId, leadIds: ids, archived: !showArchived }),
          (n) =>
            showArchived
              ? (n === 1 ? t`${n} lead restaurado` : t`${n} leads restaurados`)
              : (n === 1 ? t`${n} lead arquivado` : t`${n} leads arquivados`)
        ),
      showArchived ? t`Restaurar leads` : t`Arquivar leads`,
      showArchived ? t`Restaurar ${selectedCount} leads?` : t`Arquivar ${selectedCount} leads?`
    );

  return {
    selectedLeadIds,
    toggleSelectLead,
    toggleSelectAll,
    clearSelection,
    pendingBulk,
    setPendingBulk,
    bulkLoss,
    handleBulkMove,
    handleBulkAssign,
    handleBulkAddTag,
    handleBulkArchive,
  };
}
