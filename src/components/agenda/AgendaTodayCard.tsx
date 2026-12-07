import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useNow } from "@/hooks/useNow";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { usePermissions } from "@/hooks/usePermissions";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { agendaAccess } from "@/lib/agendaAccess";
import { showAgendaTodayCard, todayModel, todayPendingModel } from "@/lib/agendaToday";
import { zonedToday } from "@/lib/agendaZone";
import { AgendaTodayCardView } from "./AgendaTodayCardView";

const HOUR_MS = 60 * 60_000;

/**
 * Cartão "Agenda de hoje" do Painel. Só existe com o módulo `scheduling` ligado e `agenda >= view_own`: sem isso
 * não assina nada e não desenha nada. Usa as leituras de sempre da Agenda (`listAgendaDay` do dia da org e
 * `listPending`, com `now` arredondado à HORA para a assinatura não refazer a cada minuto); o relógio por
 * minuto só decide o que já passou.
 */
export function AgendaTodayCard({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can } = usePermissions(organizationId);
  const { modules } = useOrgModules(organizationId);
  const tz = useOrgTimezone(organizationId);
  const visible = showAgendaTodayCard(modules, can);
  const hourNow = useRoundedNow(HOUR_MS);
  const now = useNow(visible);
  const today = zonedToday(now, tz);
  const day = useQuery(api.scheduling.listAgendaDay, visible ? { organizationId, localDate: today } : "skip");
  const pending = useQuery(api.scheduling.listPending, visible ? { organizationId, now: hourNow } : "skip");

  const dayModel = useMemo(() => (day ? todayModel(day.appointments, now, tz) : null), [day, now, tz]);
  const pendingModel = useMemo(
    () =>
      pending
        ? todayPendingModel(
            { approvals: pending.approvals.length, conflicts: pending.conflicts.length, noOutcome: pending.noOutcome.length },
            pending.capped
          )
        : null,
    [pending]
  );

  if (!visible) return null;
  return <AgendaTodayCardView day={dayModel} pending={pendingModel} canBook={agendaAccess(can).canEdit} />;
}
