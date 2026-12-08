import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useNow } from "@/hooks/useNow";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useOrgTimezoneOrNull } from "@/hooks/useOrgTimezone";
import { usePermissions } from "@/hooks/usePermissions";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { agendaAccess } from "@/lib/agendaAccess";
import { showAgendaTodayCard, todayModel, todayPendingModel } from "@/lib/agendaToday";
import { DEFAULT_ORG_TIMEZONE, zonedToday } from "@/lib/agendaZone";
import { AgendaTodayCardView } from "./AgendaTodayCardView";

const HOUR_MS = 60 * 60_000;

/**
 * Cartão "Agenda de hoje" do Painel. Só existe com o módulo `scheduling` ligado e `agenda >= view_own`: sem isso
 * não assina nada e não desenha nada. Usa as leituras de sempre da Agenda (`listTodayAppointments` (leitura leve do dia da org) e
 * `listPending`, com `now` arredondado à HORA para a assinatura não refazer a cada minuto); o relógio por
 * minuto só decide o que já passou.
 */
export function AgendaTodayCard({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can } = usePermissions(organizationId);
  const { modules } = useOrgModules(organizationId);
  const zone = useOrgTimezoneOrNull(organizationId);
  const tz = zone ?? DEFAULT_ORG_TIMEZONE;
  const visible = showAgendaTodayCard(modules, can);
  // Sem o fuso da org ainda, o "hoje" seria o do fuso padrão: não assina até ter o fuso real.
  const ready = visible && zone !== null;
  const hourNow = useRoundedNow(HOUR_MS);
  const now = useNow(ready);
  const today = zonedToday(now, tz);
  const day = useQuery(api.scheduling.listTodayAppointments, ready ? { organizationId, localDate: today, fromTime: hourNow } : "skip");
  const pending = useQuery(api.scheduling.listPending, ready ? { organizationId, now: hourNow } : "skip");

  const dayModel = useMemo(() => (day ? todayModel(day.appointments, now, tz, undefined, day.capped) : null), [day, now, tz]);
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
