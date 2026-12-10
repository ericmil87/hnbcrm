import { Bell } from "lucide-react";
import { formatDateTime } from "@/lib/format";

/** Linha de `schedulingReminders.listForAppointment`. Campo ausente (leitor com menos acesso) não quebra. */
export interface ReminderRowView {
  kind: "day_before" | "hours_before";
  status: "sent" | "skipped";
  reason?: string;
  reasonLabel?: string;
  channel?: string;
  createdAt: number;
}

/** Espelho de `REMINDER_KIND_LABEL` (`convex/lib/schedReminder.ts`; não importado para não puxar código do servidor). */
const KIND_PT = { day_before: "lembrete da véspera", hours_before: "lembrete antes do horário" } as const;

export function reminderHistoryText(r: ReminderRowView, when: string): string {
  const what = KIND_PT[r.kind];
  if (r.status === "sent") return `Cliente lembrado pelo ${r.channel ?? "WhatsApp"} (${what}) em ${when}`;
  return r.reasonLabel ? `Cliente não lembrado (${what}): ${r.reasonLabel}` : `Cliente não lembrado (${what})`;
}

/** Lembretes do agendamento na linha do tempo, como os avisos ao cliente. Some sem linhas. */
export function ReminderHistory({ rows, tz }: { rows: ReminderRowView[] | undefined; tz: string }) {
  if (!rows || rows.length === 0) return null;
  return (
    <ul className="space-y-1 border-t border-border pt-3" aria-label="Lembretes ao cliente">
      {rows.map((r) => (
        <li key={`reminder:${r.createdAt}:${r.kind}`} className="flex items-start gap-2 text-xs text-text-muted">
          <Bell size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>{reminderHistoryText(r, formatDateTime(r.createdAt, { timeZone: tz }))}</span>
        </li>
      ))}
    </ul>
  );
}
