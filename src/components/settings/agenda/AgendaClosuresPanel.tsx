import { useMemo, useState } from "react";
import { CalendarOff, Plus } from "lucide-react";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionCard } from "@/components/ui/SectionCard";
import { Spinner } from "@/components/ui/Spinner";
import { useAgendaConfig } from "@/hooks/useAgendaConfig";
import { usePermissions } from "@/hooks/usePermissions";
import { agendaAccess } from "@/lib/agendaAccess";
import { closureRows, groupClosureRows, upcomingClosures, type ClosureRow } from "@/lib/agendaClosures";
import { EXCEPTIONS_COPY } from "@/lib/agendaExceptionsCopy";
import { PENDING_HREF } from "@/lib/agendaToday";
import type { ResourceKind } from "@/lib/agendaTypes";
import { VOCAB } from "@/lib/vocab";
import type { SettingsPanelProps } from "../registry";
import { ExceptionsListView } from "./exceptions/ExceptionsListView";
import { NewExceptionSheet, RemoveExceptionSheet } from "./exceptions/ExceptionSheets";

const t = EXCEPTIONS_COPY;

/**
 * Painel "Feriados e fechamentos": lista as exceções de hoje em diante (agrupadas por data) e cria/remove
 * fechamento, horário especial, dia extra e bloqueio, SEMPRE com prévia do que muda. `agenda:edit` age sobre
 * um recurso; a agenda inteira e o tipo de recurso exigem `agenda:manage` (o servidor é a barreira).
 */
export function AgendaClosuresPanel({ organizationId }: SettingsPanelProps) {
  const { config, timezone, today } = useAgendaConfig(organizationId);
  const { can } = usePermissions(organizationId);
  const access = agendaAccess(can);
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<ClosureRow | null>(null);

  const resources = useMemo(() => (config?.resources ?? []).filter((r) => r.active).map((r) => ({ _id: r._id as string, name: r.name, kind: r.kind as ResourceKind })), [config?.resources]);
  // Linha de "hoje" que já virou ontem sai assim que o relógio passa a meia-noite (o servidor recusaria remover).
  const rows = useMemo(() => (config ? closureRows(upcomingClosures(config.closures, today), config.resources) : []), [config, today]);
  const groups = useMemo(() => groupClosureRows(rows, today), [rows, today]);

  if (config === undefined) return <div className="flex justify-center py-12"><Spinner size="lg" /></div>;
  if (config === null || !config.enabled) {
    return <EmptyState icon={CalendarOff} title={t.noAccess.title} description={t.noAccess.hint} />;
  }
  const exceptionAccess = { canEdit: access.canEdit, canManage: access.canManage };
  const openPending = () => navigate(PENDING_HREF);

  return (
    <>
      <SectionCard
        title={VOCAB.scheduling.settings.closures.label}
        description={VOCAB.scheduling.settings.closures.description}
        actions={
          access.canEdit ? (
            <Button size="md" onClick={() => setCreating(true)}>
              <Plus size={16} aria-hidden="true" />
              {t.newButton}
            </Button>
          ) : undefined
        }
      >
        <p className="mb-4 text-sm text-text-secondary">{t.intro}</p>
        <ExceptionsListView
          groups={groups}
          access={exceptionAccess}
          onRemove={setRemoving}
          capped={config.closuresCapped}
          cappedCount={config.closures.length}
        />
      </SectionCard>
      {creating && (
        <NewExceptionSheet
          organizationId={organizationId}
          tz={timezone}
          today={today}
          resources={resources}
          access={exceptionAccess}
          rows={rows}
          onClose={() => setCreating(false)}
          onOpenPending={openPending}
        />
      )}
      {removing && (
        <RemoveExceptionSheet
          organizationId={organizationId}
          tz={timezone}
          row={removing}
          rows={rows}
          listCapped={config.closuresCapped}
          resourceKind={resources.find((r) => r._id === removing.resourceId)?.kind ?? null}
          onClose={() => setRemoving(null)}
          onOpenPending={openPending}
        />
      )}
    </>
  );
}
