import { useState } from "react";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { useClosureApi, useClosureRun } from "@/components/agenda/views/useResourceClosure";
import { Modal } from "@/components/ui/Modal";
import type { ClosureRow } from "@/lib/agendaClosures";
import type { ExceptionAccess } from "@/lib/agendaExceptions";
import { EXCEPTIONS_COPY } from "@/lib/agendaExceptionsCopy";
import type { ResourceKind } from "@/lib/agendaTypes";
import { ExceptionFlow } from "./ExceptionFlow";
import type { ExceptionResourceOption } from "./ExceptionFormView";
import { RemoveExceptionFlow } from "./RemoveExceptionFlow";

interface SheetCommon {
  organizationId: Id<"organizations">;
  tz: string;
  onClose: () => void;
  onOpenPending: () => void;
}

/** Folha "Nova exceção": liga o fluxo às mutations de `schedulingExceptions` e ao andamento do lote. Monta só aberta. */
export function NewExceptionSheet({
  organizationId,
  tz,
  today,
  resources,
  access,
  rows,
  onClose,
  onOpenPending,
}: SheetCommon & { today: string; resources: readonly ExceptionResourceOption[]; access: ExceptionAccess; rows: readonly ClosureRow[] }) {
  const api = useClosureApi(organizationId);
  const [runId, setRunId] = useState<string | null>(null);
  const run = useClosureRun(organizationId, runId);
  return (
    <Modal open onClose={onClose} title={EXCEPTIONS_COPY.sheet.title}>
      <ExceptionFlow
        api={api}
        tz={tz}
        today={today}
        resources={resources}
        access={access}
        rows={rows}
        run={run}
        onRunId={setRunId}
        onClose={onClose}
        onOpenPending={() => {
          onClose();
          onOpenPending();
        }}
      />
    </Modal>
  );
}

/** Folha "Remover exceção" de uma linha da lista. Monta só aberta. */
export function RemoveExceptionSheet({
  organizationId,
  tz,
  row,
  rows,
  resourceKind,
  listCapped,
  onClose,
  onOpenPending,
}: SheetCommon & { row: ClosureRow; rows: readonly ClosureRow[]; resourceKind: ResourceKind | null; listCapped?: boolean }) {
  const api = useClosureApi(organizationId);
  const [runId, setRunId] = useState<string | null>(null);
  const run = useClosureRun(organizationId, runId);
  return (
    <Modal open onClose={onClose} title={EXCEPTIONS_COPY.removal.title}>
      <RemoveExceptionFlow
        api={api}
        row={row}
        rows={rows}
        tz={tz}
        resourceKind={resourceKind}
        listCapped={listCapped}
        run={run}
        onRunId={setRunId}
        onClose={onClose}
        onOpenPending={() => {
          onClose();
          onOpenPending();
        }}
      />
    </Modal>
  );
}
