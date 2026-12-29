import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AlertTriangle, CheckCircle2, ClipboardCheck, Clock, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/format";
import { proposalActOf, proposalTitle } from "@/lib/copilotProposal";
import { ConfigPreview } from "./ConfigPreview";
import { noticeText, type Proposal, type ProposalNoticeData, type useProposals } from "./useProposals";

/** Open proposals and, in the place of the ones that left, what happened to them. */
export function ProposalCards({ proposals }: { proposals: ReturnType<typeof useProposals> }) {
  const { pending, notices, busy, announcement, confirm, cancel, dismiss } = proposals;
  const open = new Set<string>(pending.map((p) => p._id));
  const items = [
    ...pending.map((proposal) => ({ createdAt: proposal.createdAt, proposal, notice: null })),
    // The result can arrive a moment before the card leaves the list.
    ...notices.filter((n) => !open.has(n.id)).map((notice) => ({ createdAt: notice.createdAt, proposal: null, notice })),
  ].sort((a, b) => a.createdAt - b.createdAt);

  return (
    <>
      {/* Always mounted: a live region that arrives with its text is not announced. */}
      <div role="status" aria-live="polite" className="sr-only">
        <span key={announcement.seq}>{announcement.text}</span>
      </div>
      {items.length > 0 && (
        <div className="space-y-2">
          {items.map(({ proposal, notice }) =>
            proposal ? (
              <ProposalCard
                key={`card:${proposal._id}`}
                proposal={proposal}
                busy={busy[proposal._id]}
                onConfirm={() => void confirm(proposal)}
                onCancel={() => void cancel(proposal)}
              />
            ) : notice ? (
              <ProposalNotice key={`notice:${notice.id}`} notice={notice} onDismiss={() => dismiss(notice.id)} />
            ) : null
          )}
        </div>
      )}
    </>
  );
}

function ProposalCard({
  proposal,
  busy,
  onConfirm,
  onCancel,
}: {
  proposal: Proposal;
  busy: "confirm" | "cancel" | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const act = proposalActOf(proposal.tool, proposal.preview);
  const time = formatTime(proposal.expiresAt);
  return (
    <div
      role="group"
      aria-label={proposalTitle(proposal.preview)}
      data-copilot-card=""
      className={cn(
        "rounded-xl border p-4",
        act.danger ? "border-semantic-error/40 bg-semantic-error/5" : "border-brand-500/40 bg-brand-500/5"
      )}
    >
      <div className="flex items-start gap-2">
        {act.danger ? (
          <AlertTriangle size={18} className="text-semantic-error shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <ClipboardCheck size={18} className="text-brand-400 shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <ConfigPreview tool={proposal.tool} preview={proposal.preview} className="min-w-0 flex-1" />
      </div>
      <p className="mt-2 mb-3 flex items-center gap-1.5 text-caption tabular-nums text-text-secondary">
        <Clock size={14} className="shrink-0" aria-hidden="true" />
        <Trans>Vale até {time}</Trans>
      </p>
      {/* Wraps instead of squeezing: some acts have long names, more so in other languages. */}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={act.danger ? "danger" : "primary"}
          loading={busy === "confirm"}
          disabled={busy !== undefined}
          onClick={onConfirm}
          className="min-h-11 flex-1 whitespace-nowrap"
        >
          {act.confirm}
        </Button>
        <Button
          variant="secondary"
          loading={busy === "cancel"}
          disabled={busy !== undefined}
          onClick={onCancel}
          className="min-h-11 flex-1 whitespace-nowrap"
        >
          {act.dismiss}
        </Button>
      </div>
    </div>
  );
}

const NOTICE_ICON = { result: CheckCircle2, refused: AlertTriangle, expired: Clock, closed: Clock } as const;

function ProposalNotice({ notice, onDismiss }: { notice: ProposalNoticeData; onDismiss: () => void }) {
  const Icon = NOTICE_ICON[notice.kind];
  return (
    <div
      role="group"
      aria-label={notice.title}
      data-testid="proposal-notice"
      data-kind={notice.kind}
      className={cn(
        "flex items-start gap-2 rounded-xl border py-2 pl-4 pr-2",
        notice.kind === "result" ? "border-semantic-success/40 bg-semantic-success/5" : "border-border bg-surface-overlay"
      )}
    >
      <Icon
        size={18}
        className={cn(
          "mt-3 shrink-0",
          notice.kind === "result" ? "text-semantic-success" : notice.kind === "refused" ? "text-semantic-error" : "text-text-secondary"
        )}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 py-3 text-sm leading-5 break-words">
        {notice.kind !== "result" && <p className="line-clamp-2 text-[13px] text-text-secondary">{notice.title}</p>}
        <p className="whitespace-pre-wrap text-text-primary">{noticeText(notice)}</p>
      </div>
      <Button variant="ghost" iconOnly aria-label={t`Dispensar aviso`} onClick={onDismiss} className="h-11 w-11 shrink-0 text-text-secondary">
        <X size={18} aria-hidden="true" />
      </Button>
    </div>
  );
}
