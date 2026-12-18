import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { Bell, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { formatDateTime } from "@/lib/format";
import { deliveryState, type HistoryTone } from "@/lib/customerNoticeUi";

/** Linha de `schedulingReminders.listForAppointment`. Campo ausente (leitor com menos acesso) não quebra. */
export interface ReminderRowView {
  kind: "day_before" | "hours_before";
  status: "sent" | "skipped";
  /** Entrega real (só em `sent`): `failed` = o canal recusou ("não entregue"). */
  delivery?: "sent" | "failed" | "pending";
  reason?: string;
  reasonLabel?: string;
  channel?: string;
  createdAt: number;
}

/** Espelho de `REMINDER_KIND_LABEL` (`convex/lib/schedReminder.ts`; não importado para não puxar código do servidor). */
const KIND_PT = defineCopy(() => ({ day_before: t`lembrete da véspera`, hours_before: t`lembrete antes do horário` }) as const);

export function reminderHistoryText(r: ReminderRowView, when: string): string {
  const what = KIND_PT[r.kind];
  if (r.status === "sent") {
    const canal = r.channel ?? "WhatsApp";
    return t`Cliente lembrado pelo ${canal} (${what}) em ${when}`;
  }
  const motivo = r.reasonLabel;
  return motivo ? t`Cliente não lembrado (${what}): ${motivo}` : t`Cliente não lembrado (${what})`;
}

/** Linha com o tom: não entregue (erro) e enviando (discreto) vêm de `delivery`; o resto é como sempre. */
export function reminderHistoryView(r: ReminderRowView, when: string): { text: string; tone: HistoryTone; failed: boolean } {
  const d = deliveryState(r.status, r.delivery);
  const tipo = KIND_PT[r.kind];
  if (d === "failed") return { text: t`Lembrete não entregue ao cliente (${tipo}) em ${when}`, tone: "error", failed: true };
  if (d === "pending") return { text: t`Enviando lembrete ao cliente (${tipo})…`, tone: "muted", failed: false };
  return { text: reminderHistoryText(r, when), tone: "muted", failed: false };
}

/** Lembretes do agendamento na linha do tempo, como os avisos ao cliente. Some sem linhas. `onOpenConversation` só aparece em "não entregue". */
export function ReminderHistory({ rows, tz, onOpenConversation }: { rows: ReminderRowView[] | undefined; tz: string; onOpenConversation?: () => void }) {
  if (!rows || rows.length === 0) return null;
  return (
    <ul className="space-y-1 border-t border-border pt-3" aria-label={t`Lembretes ao cliente`}>
      {rows.map((r) => {
        const v = reminderHistoryView(r, formatDateTime(r.createdAt, { timeZone: tz }));
        return (
          <li key={`reminder:${r.createdAt}:${r.kind}`} className={v.tone === "error" ? "flex flex-wrap items-start gap-2 text-xs text-semantic-error" : "flex items-start gap-2 text-xs text-text-muted"}>
            {v.failed ? <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden /> : <Bell size={14} className="mt-0.5 shrink-0" aria-hidden />}
            <span>{v.text}</span>
            {v.failed && onOpenConversation && (
              <Button type="button" size="sm" variant="ghost" onClick={onOpenConversation}>
                <Trans>Abrir conversa</Trans>
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
