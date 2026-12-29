import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { goneReason, keepsResult, proposalTitle } from "@/lib/copilotProposal";
import { mutationErrorMessage } from "@/lib/errors";
import { tServer } from "@/i18n/serverText";

export type Proposal = FunctionReturnType<typeof api.copilot.listPendingActions>[number];

/** What stays where a card was, until dismissed or until the page is reloaded. */
export interface ProposalNoticeData {
  id: Id<"pendingActions">;
  createdAt: number;
  title: string;
  /** `refused`: the server answered that the proposal was no longer valid. */
  kind: "result" | "refused" | "expired" | "closed";
  /** Server text, already translated (`result` and `refused`). */
  message?: string;
}

/** A refusal is read, not glanced at. */
const REFUSAL_TOAST_MS = 8_000;

/**
 * Open proposals plus the session memory of the ones that left the list. Lives in the panel, which
 * stays mounted while closed: the subscription goes on, so a card that expires with the panel closed
 * is still explained when it opens (the list only changes when a proposal does).
 */
export function useProposals(organizationId: Id<"organizations">, panelOpen: boolean) {
  const pending = useQuery(api.copilot.listPendingActions, { organizationId });
  const confirmMutation = useMutation(api.copilot.confirmPendingAction);
  const cancelMutation = useMutation(api.copilot.cancelPendingAction);

  const [notices, setNotices] = useState<(ProposalNoticeData & { organizationId: Id<"organizations"> })[]>([]);
  const [busy, setBusy] = useState<Readonly<Record<string, "confirm" | "cancel">>>({});
  const [announcement, setAnnouncement] = useState({ text: "", seq: 0 });
  /** Acted on here (in flight or done): blocks a second tap before the re-render. */
  const acted = useRef<Set<string> | null>(null);
  acted.current ??= new Set();
  const seen = useRef<{ organizationId: Id<"organizations">; items: Proposal[] } | null>(null);
  const panelOpenRef = useRef(panelOpen);
  useEffect(() => {
    panelOpenRef.current = panelOpen;
  }, [panelOpen]);

  const announce = (text: string) => setAnnouncement((last) => ({ text, seq: last.seq + 1 }));

  useEffect(() => {
    if (!pending) return;
    const before = seen.current;
    seen.current = { organizationId, items: pending };
    if (before?.organizationId !== organizationId) return;

    const now = Date.now();
    const gone: ProposalNoticeData[] = [];
    for (const p of before.items) {
      if (acted.current?.has(p._id) || pending.some((q) => q._id === p._id)) continue;
      const kind = goneReason(p.expiresAt, now);
      if (kind) gone.push({ id: p._id, createdAt: p.createdAt, title: proposalTitle(p.preview), kind });
    }
    const arrived = pending.filter((p) => !before.items.some((q) => q._id === p._id));
    if (gone.length > 0) setNotices((all) => [...all, ...gone.map((n) => ({ ...n, organizationId }))]);

    const spoken = [
      ...gone.map((n) => `${n.title}. ${noticeText(n)}`),
      ...arrived.map((p) => {
        const title = proposalTitle(p.preview);
        return t`Nova proposta para confirmar: ${title}`;
      }),
    ];
    if (spoken.length > 0) announce(spoken.join(" "));
  }, [pending, organizationId]);

  const start = (id: Id<"pendingActions">, what: "confirm" | "cancel"): boolean => {
    if (acted.current?.has(id)) return false;
    acted.current?.add(id);
    setBusy((all) => ({ ...all, [id]: what }));
    return true;
  };
  /** Only on failure: after a success the card is on its way out and must not be tapped again. */
  const release = (id: Id<"pendingActions">) => {
    acted.current?.delete(id);
    setBusy(({ [id]: _done, ...rest }) => rest);
  };

  const confirm = async (p: Proposal) => {
    if (!start(p._id, "confirm")) return;
    try {
      const outcome = await confirmMutation({ pendingActionId: p._id, acceptsExpired: true });
      // The server says what really happened (e.g. "nothing was changed").
      const message = tServer(outcome.message) || t`Ação executada`;
      const keep = !outcome.ok || keepsResult(p.tool, message);
      if (keep) {
        const kind = outcome.ok ? "result" : "refused";
        const notice = { id: p._id, createdAt: p.createdAt, title: proposalTitle(p.preview), kind, message } as const;
        setNotices((all) => [...all, { ...notice, organizationId }]);
        announce(message);
      }
      // With the panel closed nobody sees the notice yet.
      if (!keep || !panelOpenRef.current) {
        if (outcome.ok) toast.success(message);
        else toast.error(message, { duration: REFUSAL_TOAST_MS });
      }
    } catch (e) {
      release(p._id);
      toast.error(mutationErrorMessage(e, t`Não foi possível executar a ação.`), { duration: REFUSAL_TOAST_MS });
    }
  };

  const cancel = async (p: Proposal) => {
    if (!start(p._id, "cancel")) return;
    try {
      await cancelMutation({ pendingActionId: p._id });
      toast.success(t`Proposta cancelada`);
    } catch (e) {
      release(p._id);
      toast.error(mutationErrorMessage(e, t`Não foi possível cancelar a ação.`), { duration: REFUSAL_TOAST_MS });
    }
  };

  return {
    pending: pending ?? [],
    notices: notices.filter((n) => n.organizationId === organizationId),
    busy,
    announcement,
    confirm,
    cancel,
    dismiss: (id: Id<"pendingActions">) => setNotices((all) => all.filter((n) => n.id !== id)),
  };
}

export function noticeText({ kind, message }: Pick<ProposalNoticeData, "kind" | "message">): string {
  if (message !== undefined) return message;
  return kind === "expired"
    ? t`Esta proposta venceu. Peça de novo se ainda precisar.`
    : t`Esta proposta não está mais aberta: venceu ou já foi resolvida em outro lugar.`;
}
