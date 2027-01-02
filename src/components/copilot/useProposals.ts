import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { GENERIC_FAILURE_MESSAGE } from "../../../convex/lib/copilotRefusals";
import { proposalTitle } from "@/lib/copilotProposal";
import { mutationErrorMessage } from "@/lib/errors";
import { tServer } from "@/i18n/serverText";

export type Proposal = FunctionReturnType<typeof api.copilot.listPendingActions>[number];
type ProposalId = Id<"pendingActions">;
type ProposalStatus = FunctionReturnType<typeof api.copilotProposalOutcomes.outcomes>[number]["status"];

/** What stays where a card was, until dismissed, a new conversation or a page reload. */
export interface ProposalNoticeData {
  id: ProposalId;
  createdAt: number;
  title: string;
  /**
   * `result`/`refused`: what the server answered to a tap here. `executed`/`canceled`/`expired`: the
   * real status of a proposal that left the list. `unknown`: that status has not arrived.
   */
  kind: "result" | "refused" | Exclude<ProposalStatus, "pending"> | "unknown";
  /** Server text, already translated (`result` and `refused`). */
  message?: string;
}

/** A refusal is read, not glanced at. */
const REFUSAL_TOAST_MS = 8_000;
const MAX_NOTICES = 5;
/** Kept in memory: the ones of the open conversation are hidden, and must not push the others out. */
const MAX_KEPT_NOTICES = 50;

const kindOfStatus = (status: ProposalStatus | undefined): ProposalNoticeData["kind"] =>
  status === undefined || status === "pending" ? "unknown" : status;

/**
 * Open proposals plus the session memory of the ones that left the list. Lives in the panel, which
 * stays mounted while closed, so a card that leaves with the panel closed is still explained when it
 * opens. What happened to a card always comes from the server: guessing "expired, ask again" about
 * an executed one would make the person send twice.
 */
export function useProposals(
  organizationId: Id<"organizations">,
  panelOpen: boolean,
  /** Proposals of the open conversation, which has its own permanent row for each resolved one. */
  thread: { ids: ReadonlySet<string>; resolved: ReadonlySet<string> }
) {
  const convex = useConvex();
  const listed = useQuery(api.copilot.listPendingActions, { organizationId });
  const confirmMutation = useMutation(api.copilot.confirmPendingAction);
  const cancelMutation = useMutation(api.copilot.cancelPendingAction);

  const [allNotices, setNotices] = useState<(ProposalNoticeData & { organizationId: Id<"organizations"> })[]>([]);
  /** Tapped and waiting for the answer: the card stays even if the list drops it first. */
  const [inFlight, setInFlight] = useState<
    { proposal: Proposal; what: "confirm" | "cancel"; organizationId: Id<"organizations"> }[]
  >([]);
  /** Answered here: the card never comes back, even while the list still has it. */
  const [settled, setSettled] = useState<readonly string[]>([]);
  /** Why the server refused a proposal that is still open: shown inside its card. */
  const [refusals, setRefusals] = useState<Readonly<Record<string, string>>>({});
  const [announcement, setAnnouncement] = useState({ text: "", seq: 0 });
  /** In flight or settled. A ref, to stop a second tap before the re-render. */
  const acted = useRef<Set<string> | null>(null);
  acted.current ??= new Set();
  const seen = useRef<{ organizationId: Id<"organizations">; items: Proposal[] } | null>(null);

  const panelOpenRef = useRef(panelOpen);
  useEffect(() => {
    panelOpenRef.current = panelOpen;
    // Old news must not be read again when the panel reopens.
    setAnnouncement((last) => (last.text === "" ? last : { text: "", seq: last.seq + 1 }));
  }, [panelOpen]);
  const announce = (text: string) => {
    if (panelOpenRef.current) setAnnouncement((last) => ({ text, seq: last.seq + 1 }));
  };

  const addNotices = (added: ProposalNoticeData[]) =>
    setNotices((all) => {
      const ids = new Set(added.map((n) => n.id));
      return [...all.filter((n) => !ids.has(n.id)), ...added.map((n) => ({ ...n, organizationId }))].slice(-MAX_KEPT_NOTICES);
    });
  const noticeOf = (p: Proposal, kind: ProposalNoticeData["kind"], message?: string): ProposalNoticeData => ({
    id: p._id,
    createdAt: p.createdAt,
    title: proposalTitle(p.preview),
    kind,
    message,
  });

  useEffect(() => {
    if (!listed) return;
    const before = seen.current;
    seen.current = { organizationId, items: listed };
    if (before?.organizationId !== organizationId) return;

    const gone = before.items.filter((p) => !acted.current?.has(p._id) && !listed.some((q) => q._id === p._id));
    if (gone.length > 0) addNotices(gone.map((p) => noticeOf(p, "unknown")));
    const arrived = listed.filter((p) => !before.items.some((q) => q._id === p._id));
    if (arrived.length > 0) {
      announce(
        arrived
          .map((p) => {
            const title = proposalTitle(p.preview);
            return t`Nova proposta para confirmar: ${title}`;
          })
          .join(" ")
      );
    }
  }, [listed, organizationId]);

  const notices = allNotices.filter((n) => n.organizationId === organizationId);
  const unknownIds = notices.filter((n) => n.kind === "unknown").map((n) => n.id);
  const outcomes = useQuery(
    api.copilotProposalOutcomes.outcomes,
    unknownIds.length > 0 ? { organizationId, ids: unknownIds } : "skip"
  );
  useEffect(() => {
    if (!outcomes) return;
    const kinds = new Map(outcomes.map((o) => [o._id, kindOfStatus(o.status)]));
    const known = notices.flatMap((n) => {
      const kind = kinds.get(n.id);
      return n.kind === "unknown" && kind !== undefined && kind !== "unknown" ? [{ ...n, kind }] : [];
    });
    if (known.length === 0) return;
    const byId = new Map(known.map((n) => [n.id, n]));
    setNotices((all) => all.map((n) => byId.get(n.id) ?? n));
    announce(known.map((n) => `${n.title}. ${noticeText(n)}`).join(" "));
  }, [outcomes]);

  /** Real status right now; `unknown` when the answer does not come. */
  const readKind = async (id: ProposalId): Promise<ProposalNoticeData["kind"] | "open"> => {
    try {
      const rows = await convex.query(api.copilotProposalOutcomes.outcomes, { organizationId, ids: [id] });
      const status = rows.find((row) => row._id === id)?.status;
      return status === "pending" ? "open" : kindOfStatus(status);
    } catch {
      return "unknown";
    }
  };

  const start = (proposal: Proposal, what: "confirm" | "cancel"): boolean => {
    if (acted.current?.has(proposal._id)) return false;
    acted.current?.add(proposal._id);
    setInFlight((all) => [...all, { proposal, what, organizationId }]);
    setRefusals(({ [proposal._id]: _old, ...rest }) => rest);
    return true;
  };
  const land = (id: ProposalId) => setInFlight((all) => all.filter((f) => f.proposal._id !== id));
  /** The card gives way to `notice`, or to nothing. */
  const settle = (p: Proposal, notice?: ProposalNoticeData) => {
    land(p._id);
    setSettled((all) => [...all, p._id]);
    if (notice) addNotices([notice]);
  };
  /** The card can be tapped again, unless it left the list meanwhile. Returns whether it is still there. */
  const release = (p: Proposal): boolean => {
    acted.current?.delete(p._id);
    land(p._id);
    const now = seen.current;
    if (now?.organizationId === organizationId && !now.items.some((q) => q._id === p._id)) {
      addNotices([noticeOf(p, "unknown")]);
      return false;
    }
    return true;
  };
  /** Notice in the place of the card; with the panel closed nobody sees it yet, so a toast too. */
  const settleWithNotice = (p: Proposal, notice: ProposalNoticeData) => {
    settle(p, notice);
    const text = noticeText(notice);
    announce(text);
    if (panelOpenRef.current) return;
    if (notice.kind === "result") toast.success(text);
    else toast.error(text, { duration: REFUSAL_TOAST_MS });
  };

  const confirm = async (p: Proposal) => {
    if (!start(p, "confirm")) return;
    try {
      const outcome = await confirmMutation({ pendingActionId: p._id, acceptsExpired: true });
      // The server says what really happened (e.g. "nothing was changed").
      const message = tServer(outcome.message) || t`Ação executada`;
      settleWithNotice(p, noticeOf(p, outcome.ok ? "result" : "refused", message));
    } catch (e) {
      const message = mutationErrorMessage(e, t`Não foi possível executar a ação.`);
      // The generic refusal tells the person to try again: it is a failure, not an answer.
      if (!(e instanceof ConvexError) || e.data === GENERIC_FAILURE_MESSAGE) {
        release(p);
        toast.error(message, { duration: REFUSAL_TOAST_MS });
        return;
      }
      // Refused because it was resolved elsewhere: say what happened, not "ask again".
      const kind = await readKind(p._id);
      if (kind !== "open" && kind !== "unknown") {
        settleWithNotice(p, noticeOf(p, kind));
        return;
      }
      // Still open on the server: the card stays, with the reason, to be canceled or tried again.
      if (!release(p)) return;
      setRefusals((all) => ({ ...all, [p._id]: message }));
      announce(message);
      if (!panelOpenRef.current) toast.error(message, { duration: REFUSAL_TOAST_MS });
    }
  };

  const cancel = async (p: Proposal) => {
    if (!start(p, "cancel")) return;
    try {
      await cancelMutation({ pendingActionId: p._id });
    } catch (e) {
      release(p);
      toast.error(mutationErrorMessage(e, t`Não foi possível cancelar a ação.`), { duration: REFUSAL_TOAST_MS });
      return;
    }
    // The server answers the same when there was nothing left to cancel.
    const kind = await readKind(p._id);
    if (kind === "canceled") {
      settle(p, noticeOf(p, kind));
      announce(t`Proposta cancelada`);
      if (!panelOpenRef.current) toast.success(t`Proposta cancelada`);
      return;
    }
    const notice = noticeOf(p, kind === "open" ? "unknown" : kind);
    settle(p, notice);
    toast.warning(noticeText(notice), { duration: REFUSAL_TOAST_MS });
  };

  const flying = inFlight.filter((f) => f.organizationId === organizationId);
  const open = [
    ...(listed ?? []),
    ...flying.map((f) => f.proposal).filter((p) => !listed?.some((q) => q._id === p._id)),
  ].filter((p) => !settled.includes(p._id) && !thread.resolved.has(p._id));

  return {
    open,
    // A card pushed out of the list by its limit can come back.
    // In the open conversation the outcome row is the record; only a refusal still needs saying.
    notices: notices
      .filter((n) => !open.some((p) => p._id === n.id) && (n.kind === "refused" || !thread.ids.has(n.id)))
      .slice(-MAX_NOTICES),
    busyOf: (id: ProposalId) => flying.find((f) => f.proposal._id === id)?.what,
    refusalOf: (id: ProposalId): string | undefined => refusals[id],
    announcement,
    confirm,
    cancel,
    dismiss: (id: ProposalId) => setNotices((all) => all.filter((n) => n.id !== id)),
    clearNotices: () => setNotices([]),
  };
}

export function noticeText({ kind, message }: Pick<ProposalNoticeData, "kind" | "message">): string {
  if (message !== undefined) return message;
  switch (kind) {
    case "executed":
      return t`Esta proposta já foi confirmada em outro lugar.`;
    case "canceled":
      return t`Esta proposta foi cancelada.`;
    case "expired":
      return t`Esta proposta venceu. Peça de novo se ainda precisar.`;
    default:
      return t`Esta proposta não está mais aberta.`;
  }
}
