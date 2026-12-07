import { CalendarX, Lock } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { Spinner } from "@/components/ui/Spinner";
import { BOOKING_COPY } from "@/lib/bookingCopy";
import type { BookingSheetGate } from "@/lib/bookingSheetGate";

const t = BOOKING_COPY.service;

export interface BookingGateNoticeProps {
  gate: Exclude<BookingSheetGate, "ready">;
  /** `agenda:manage`: só quem pode vê o atalho para os serviços. */
  canManage: boolean;
  /** `settings:manage`: ligar o módulo exige isso (`orgModules`), não `agenda:manage`. */
  canEnable?: boolean;
}

/** Os três estados da folha antes do fluxo: carregando, sem permissão e sem serviços (atalho só para quem administra). */
export function BookingGateNotice({ gate, canManage, canEnable = false }: BookingGateNoticeProps) {
  if (gate === "loading") {
    return (
      <div className="flex justify-center py-10">
        <Spinner size="md" />
      </div>
    );
  }
  if (gate === "no_permission") return <EmptyState icon={Lock} size="sm" title={t.noPermission.title} description={t.noPermission.hint} />;
  if (gate === "disabled") {
    return canEnable ? (
      <EmptyState icon={CalendarX} size="sm" title={t.disabled.title} description={t.disabled.hint} action={{ label: t.enable, href: "/app/configuracoes?secao=agenda" }} />
    ) : (
      <EmptyState icon={CalendarX} size="sm" title={t.disabled.title} description={t.disabled.hint} />
    );
  }
  return canManage ? (
    <EmptyState icon={CalendarX} size="sm" title={t.none.title} description={t.none.hint} action={{ label: t.configure, href: "/app/configuracoes?secao=agenda-services" }} />
  ) : (
    <EmptyState icon={CalendarX} size="sm" title={t.noneNoManage.title} description={t.noneNoManage.hint} />
  );
}
