import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useId } from "react";
import { MessageSquareText, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Spinner } from "@/components/ui/Spinner";
import { formatDateTime } from "@/lib/format";
import { noticeHistoryView, noticePlanState, type CustomerNoticePlanView, type CustomerNoticeRowView } from "@/lib/customerNoticeUi";

export type { CustomerNoticePlanView, CustomerNoticeRowView };

/**
 * Item 8: linha da folha (cancelar/recusar) dizendo se o cliente será avisado, com "Não avisar desta vez".
 * Org sem o aviso ligado (`org_disabled`) ou evento desligado: nenhuma linha (nada muda para quem não ligou).
 */
export function CustomerNoticeLine({
  notice,
  skip,
  onSkipChange,
  unverified = false,
}: {
  notice: CustomerNoticePlanView | null | undefined;
  skip: boolean;
  onSkipChange: (skip: boolean) => void;
  /** A consulta do plano falhou: não dá para dizer se o cliente será avisado, mas a caixa continua valendo. */
  unverified?: boolean;
}) {
  const checkboxId = useId();
  if (unverified) {
    return (
      <div className="space-y-1 rounded-card border border-border bg-surface-sunken p-3">
        <p className="flex items-start gap-2 text-sm text-text-primary">
          <MessageSquareText size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>{skip ? <Trans>O cliente não será avisado desta vez.</Trans> : <Trans>Não foi possível verificar se o cliente será avisado.</Trans>}</span>
        </p>
        <Checkbox id={checkboxId} label={t`Não avisar desta vez`} checked={skip} onChange={(e) => onSkipChange(e.target.checked)} containerClassName="flex min-h-11 w-full items-center" />
      </div>
    );
  }
  // `undefined` = plano ainda carregando (quem usa desabilita o confirmar); `null`/desligado = nada aparece.
  const state = noticePlanState(notice);
  if (state === "loading") {
    // O confirmar fica desabilitado enquanto isto carrega: diga por quê. O Spinner já é `role="status"`; aqui fica só o texto lido.
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-text-muted">
        <span aria-hidden="true"><Spinner size="sm" /></span>
        <Trans>Verificando se o cliente será avisado…</Trans>
      </div>
    );
  }
  if (!notice || state === "hidden") return null;
  if (state === "unavailable") {
    const motivo = notice.reasonLabel ?? t`não há como enviar agora`;
    return (
      <p className="flex items-start gap-2 text-sm text-text-muted">
        <MessageSquareText size={16} className="mt-0.5 shrink-0" aria-hidden />
        <span><Trans>O cliente não será avisado: {motivo}.</Trans></span>
      </p>
    );
  }
  const canal = notice.channel ?? "WhatsApp";
  return (
    <div className="space-y-1 rounded-card border border-border bg-surface-sunken p-3">
      <p className="flex items-start gap-2 text-sm text-text-primary">
        <MessageSquareText size={16} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          {skip ? <Trans>O cliente não será avisado desta vez.</Trans> : <Trans>O cliente será avisado pelo {canal} com uma mensagem automática.</Trans>}
        </span>
      </p>
      <Checkbox id={checkboxId} label={t`Não avisar desta vez`} checked={skip} onChange={(e) => onSkipChange(e.target.checked)} containerClassName="flex min-h-11 w-full items-center" />
    </div>
  );
}

/**
 * "Cliente avisado pelo WhatsApp (cancelamento) em 12/06 10:00" / "Cliente não avisado: …" / "Aviso não entregue" (o canal
 * recusou: tom de erro e "Abrir conversa" se a pessoa pode) / "Enviando…". Some sem linhas.
 */
export function CustomerNoticeHistory({ rows, tz, onOpenConversation }: { rows: CustomerNoticeRowView[] | undefined; tz: string; onOpenConversation?: () => void }) {
  if (!rows || rows.length === 0) return null;
  return (
    <ul className="space-y-1 border-t border-border pt-3" aria-label={t`Avisos ao cliente`}>
      {rows.map((r) => {
        const v = noticeHistoryView(r, formatDateTime(r.decidedAt ?? r.createdAt, { timeZone: tz }));
        return (
          <li key={`notice:${r.createdAt}:${r.event}`} className={v.tone === "error" ? "flex flex-wrap items-start gap-2 text-xs text-semantic-error" : "flex items-start gap-2 text-xs text-text-muted"}>
            {v.failed ? <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden /> : <MessageSquareText size={14} className="mt-0.5 shrink-0" aria-hidden />}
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
