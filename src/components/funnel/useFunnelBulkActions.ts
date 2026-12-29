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

export interface PendingBulk {
  run: () => Promise<void>;
  title: string;
  description: string;
}

/**
 * Seleção da lista e ações em lote (mover, atribuir, etiquetar, arquivar).
 * Acima de 5 leads pede confirmação, como o padrão da Caixa de Entrada.
 */
export function useFunnelBulkActions(organizationId: Id<"organizations">, showArchived: boolean) {
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(() => new Set());
  const [pendingBulk, setPendingBulk] = useState<PendingBulk | null>(null);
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
    if (ids.length === 0) return;
    try {
      const result = await fn(ids);
      const size_bucket = sizeBucket(ids.length);
      if (size_bucket) track("leads_bulk_action", { action, size_bucket });
      const message = successMsg(ids.length, result);
      if (typeof message === "string") toast.success(message);
      else toast[message.tone](message.text);
      clearSelection();
    } catch {
      toast.error(t`Não foi possível concluir a ação em lote.`);
    }
  };
  const guardBulk = (run: () => Promise<void>, title: string, description: string) => {
    if (selectedLeadIds.size > 5) setPendingBulk({ run, title, description });
    else void run();
  };

  const handleBulkMove = (stageId: string) =>
    guardBulk(
      () =>
        runBulk(
          "move",
          (ids) => bulkMoveLeads({ organizationId, leadIds: ids, stageId: stageId as Id<"stages"> }),
          (_, result) => bulkMoveNotice(result)
        ),
      t`Mover leads`,
      t`Mover ${selectedCount} leads para outra etapa?`
    );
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
    handleBulkMove,
    handleBulkAssign,
    handleBulkAddTag,
    handleBulkArchive,
  };
}
