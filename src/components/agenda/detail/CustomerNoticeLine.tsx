import { MessageSquareText } from "lucide-react";
import { Checkbox } from "@/components/ui/Checkbox";
import { formatDate } from "@/lib/format";
import { noticeHistoryText, noticePlanState, type CustomerNoticePlanView, type CustomerNoticeRowView } from "@/lib/customerNoticeUi";

export type { CustomerNoticePlanView, CustomerNoticeRowView };

/**
 * Item 8: linha da folha (cancelar/recusar) dizendo se o cliente será avisado, com "Não avisar desta vez".
 * Org sem o aviso ligado (`org_disabled`) ou evento desligado: nenhuma linha (nada muda para quem não ligou).
 */
export function CustomerNoticeLine({ notice, skip, onSkipChange }: { notice?: CustomerNoticePlanView | null; skip: boolean; onSkipChange: (skip: boolean) => void }) {
  // `undefined` = plano ainda carregando (quem usa desabilita o confirmar); `null`/desligado = nada aparece.
  const state = noticePlanState(notice);
  if (!notice || state === "loading" || state === "hidden") return null;
  if (state === "unavailable") {
    return (
      <p className="flex items-start gap-2 text-sm text-text-muted">
        <MessageSquareText size={16} className="mt-0.5 shrink-0" aria-hidden />
        <span>O cliente não será avisado: {notice.reasonLabel ?? "não há como enviar agora"}.</span>
      </p>
    );
  }
  return (
    <div className="space-y-1 rounded-card border border-border bg-surface-sunken p-3">
      <p className="flex items-start gap-2 text-sm text-text-primary">
        <MessageSquareText size={16} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          {skip ? "O cliente não será avisado desta vez." : `O cliente será avisado pelo ${notice.channel ?? "WhatsApp"} com uma mensagem automática.`}
        </span>
      </p>
      <Checkbox id="customer-notice-skip" label="Não avisar desta vez" checked={skip} onChange={(e) => onSkipChange(e.target.checked)} containerClassName="flex min-h-11 w-full items-center" />
    </div>
  );
}

/** "Cliente avisado pelo WhatsApp (cancelamento) em 12/06 10:00" / "Cliente não avisado: …". Some sem linhas. */
export function CustomerNoticeHistory({ rows, tz }: { rows: CustomerNoticeRowView[] | undefined; tz: string }) {
  if (!rows || rows.length === 0) return null;
  return (
    <ul className="space-y-1 border-t border-border pt-3" aria-label="Avisos ao cliente">
      {rows.map((r) => {
        const when = formatDate(r.decidedAt ?? r.createdAt, { timeZone: tz });
        const text = noticeHistoryText(r, when);
        return (
          <li key={`notice:${r.createdAt}:${r.event}`} className="flex items-start gap-2 text-xs text-text-muted">
            <MessageSquareText size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>{text}</span>
          </li>
        );
      })}
    </ul>
  );
}
