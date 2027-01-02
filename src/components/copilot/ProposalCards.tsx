import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLayoutEffect, useRef } from "react";
import { AlertTriangle, Ban, CheckCircle2, CircleAlert, ClipboardCheck, Clock, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/format";
import { useNow } from "@/hooks/useNow";
import { proposalActOf, proposalTitle } from "@/lib/copilotProposal";
import { ConfigPreview } from "./ConfigPreview";
import { noticeText, type Proposal, type ProposalNoticeData, type useProposals } from "./useProposals";

/** Open proposals and, in the place of the ones that left, what happened to them. */
export function ProposalCards({
  proposals,
  onFocusLost,
}: {
  proposals: ReturnType<typeof useProposals>;
  /** The item that had the focus left, and there is no other to take it. */
  onFocusLost: (leftId: string) => void;
}) {
  const { open, notices, busyOf, refusalOf, confirm, cancel, dismiss } = proposals;
  const items = [
    ...open.map((proposal) => ({ id: proposal._id, createdAt: proposal.createdAt, proposal, notice: null })),
    ...notices.map((notice) => ({ id: notice.id, createdAt: notice.createdAt, proposal: null, notice })),
  ].sort((a, b) => a.createdAt - b.createdAt);

  const listRef = useRef<HTMLDivElement>(null);
  /** Item last used: a disabled or removed button drops the focus to the body. */
  const lastUsed = useRef<string | null>(null);
  const previous = useRef<{ id: string; isCard: boolean; refusal?: string }[]>([]);
  useLayoutEffect(() => {
    const before = previous.current;
    const now = items.map((item) => ({ id: item.id as string, isCard: item.proposal !== null, refusal: refusalOf(item.id) }));
    previous.current = now;
    const at = before.findIndex((item) => item.id === lastUsed.current);
    if (at === -1) return;
    const same = now.find((item) => item.id === lastUsed.current);
    // A new refusal also counts: the button that was tapped got disabled and lost the focus.
    const refused = same?.refusal !== undefined && same.refusal !== before[at].refusal;
    if (same && same.isCard === before[at].isCard && !refused) return;
    const leftId = before[at].id;
    const target = same ?? before.slice(at + 1).find((item) => now.some((n) => n.id === item.id));
    lastUsed.current = target?.id ?? null;
    // The person already moved on (typing, another control): leave the focus alone.
    if (document.activeElement && document.activeElement !== document.body) return;
    const element = target && listRef.current?.querySelector<HTMLElement>(`[data-proposal-id="${target.id}"]`);
    if (element) element.focus();
    else onFocusLost(leftId);
  });

  if (items.length === 0) return null;
  return (
    <div ref={listRef} className="space-y-2">
      {items.map(({ id, proposal, notice }) => {
        const markUsed = () => {
          lastUsed.current = id;
        };
        return (
          <div key={id} onFocusCapture={markUsed} onClickCapture={markUsed}>
            {proposal ? (
              <ProposalCard
                proposal={proposal}
                busy={busyOf(id)}
                refusal={refusalOf(id)}
                onConfirm={() => void confirm(proposal)}
                onCancel={() => void cancel(proposal)}
              />
            ) : notice ? (
              <ProposalNotice notice={notice} onDismiss={() => dismiss(id)} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const FOCUSABLE_CLASS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

function ProposalCard({
  proposal,
  busy,
  refusal,
  onConfirm,
  onCancel,
}: {
  proposal: Proposal;
  busy: "confirm" | "cancel" | undefined;
  /** Why the server refused the last tap. */
  refusal: string | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const act = proposalActOf(proposal.tool, proposal.preview);
  const time = formatTime(proposal.expiresAt);
  const msLeft = proposal.expiresAt - useNow(true, 30_000);
  const minutes = Math.ceil(msLeft / 60_000);
  return (
    <div
      role="group"
      aria-label={proposalTitle(proposal.preview)}
      tabIndex={-1}
      data-proposal-id={proposal._id}
      data-copilot-card=""
      className={cn(
        "rounded-xl border p-4",
        FOCUSABLE_CLASS,
        // Shape, not only hue: in Claro the brand color is reddish too, so the ordinary card has no tint.
        // Its brand border sets it apart from the AI reply, which has the same background.
        act.danger
          ? "border-l-4 border-semantic-error/40 border-l-semantic-error bg-semantic-error/5"
          : "border-brand-500 bg-surface-overlay"
      )}
    >
      <div className="flex items-start gap-2">
        {act.danger ? (
          <span
            data-testid="danger-mark"
            className="-mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-semantic-error text-on-danger"
            aria-hidden="true"
          >
            <AlertTriangle size={14} />
          </span>
        ) : (
          <ClipboardCheck size={18} className="text-brand-400 shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <ConfigPreview tool={proposal.tool} preview={proposal.preview} className="min-w-0 flex-1" />
      </div>
      {refusal !== undefined && (
        // Announced by the live region of the panel.
        <div
          data-testid="proposal-refusal"
          className="mt-2 flex items-start gap-2 rounded-field border border-semantic-error/40 bg-semantic-error/10 px-3 py-2 text-sm leading-5 text-text-primary"
        >
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-semantic-error" aria-hidden="true" />
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{refusal}</p>
        </div>
      )}
      <p className="mt-2 mb-3 flex items-center gap-1.5 text-caption tabular-nums text-text-secondary">
        <Clock size={14} className="shrink-0" aria-hidden="true" />
        <span>
          <Trans>Vale até {time}</Trans>
        </span>
        {msLeft > 0 && (
          <span>
            {" · "}
            <Trans>vale por mais {minutes} min</Trans>
          </span>
        )}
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

const NOTICE_ICON = {
  result: CheckCircle2,
  executed: CheckCircle2,
  refused: AlertTriangle,
  canceled: Ban,
  expired: Clock,
  unknown: Clock,
} as const;

function ProposalNotice({ notice, onDismiss }: { notice: ProposalNoticeData; onDismiss: () => void }) {
  const Icon = NOTICE_ICON[notice.kind];
  return (
    <div
      role="group"
      aria-label={notice.title}
      tabIndex={-1}
      data-proposal-id={notice.id}
      data-testid="proposal-notice"
      data-kind={notice.kind}
      className={cn(
        "flex items-start gap-2 rounded-xl border py-2 pl-4 pr-2",
        FOCUSABLE_CLASS,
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
