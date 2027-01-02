/**
 * How the Copilot conversation reads on screen: one answer per turn (the server stores one row per
 * model round), the live SSE turn in the same place as the persisted one, and the resolved proposals
 * where they happened. Pure, no copy.
 */

export interface TurnMessage {
  _id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: { name: string }[];
  status?: "streaming" | "done" | "error";
  createdAt: number;
  turnId?: string;
  /** The image itself is not kept; only the fact that there was one. */
  attachment?: { kind: "image" };
}

export interface AssistantGroup<M extends TurnMessage = TurnMessage> {
  kind: "assistant";
  steps: M[];
  turnId?: string;
  /** Tool names of all steps, in order, without repetition. */
  tools: string[];
  /** Non-empty step texts, one paragraph apart. */
  text: string;
  status?: "streaming" | "error";
}

export type MessageGroup<M extends TurnMessage = TurnMessage> =
  | { kind: "user"; message: M }
  | AssistantGroup<M>;

const unique = (names: string[]) => [...new Set(names)];

function summarize<M extends TurnMessage>(steps: M[], turnId: string | undefined): AssistantGroup<M> {
  return {
    kind: "assistant",
    steps,
    turnId,
    tools: unique(steps.flatMap((s) => (s.toolCalls ?? []).map((c) => c.name))),
    text: steps
      .map((s) => s.content.trim())
      .filter(Boolean)
      .join("\n\n"),
    status: steps.some((s) => s.status === "error")
      ? "error"
      : steps.some((s) => s.status === "streaming")
        ? "streaming"
        : undefined,
  };
}

/**
 * A turn is the assistant rows between two user rows; `turnId`, when present, wins over adjacency.
 * A turn with no text, no tool and no status does not exist on screen.
 */
export function groupTurns<M extends TurnMessage>(messages: readonly M[]): MessageGroup<M>[] {
  const groups: ({ kind: "user"; message: M } | { kind: "assistant"; steps: M[]; turnId?: string })[] = [];
  for (const m of messages) {
    if (m.role === "tool") continue;
    if (m.role === "user") {
      groups.push({ kind: "user", message: m });
      continue;
    }
    const last = groups[groups.length - 1];
    let target = m.turnId
      ? groups.find((g) => g.kind === "assistant" && g.turnId === m.turnId)
      : undefined;
    if (!target && last?.kind === "assistant" && (!m.turnId || !last.turnId)) target = last;
    if (target?.kind === "assistant") {
      target.steps.push(m);
      target.turnId ??= m.turnId;
    } else {
      groups.push({ kind: "assistant", steps: [m], turnId: m.turnId });
    }
  }
  return groups.flatMap((g): MessageGroup<M>[] => {
    if (g.kind === "user") return [g];
    const turn = summarize(g.steps, g.turnId);
    return turn.text || turn.tools.length > 0 || turn.status ? [turn] : [];
  });
}

// ── Live stream ──

export interface LiveTool {
  name: string;
  done: boolean;
}

export interface StreamState {
  /** Text of all rounds, a blank line between them. */
  text: string;
  tools: LiveTool[];
  /** A tool ran since the last delta: the next text opens a new paragraph. */
  afterTool: boolean;
  /** The server is reading the attached image. */
  readingImage?: boolean;
}

export const EMPTY_STREAM: StreamState = { text: "", tools: [], afterTool: false };

const finished = (tools: LiveTool[]) =>
  tools.every((tool) => tool.done) ? tools : tools.map((tool) => ({ ...tool, done: true }));

/** One SSE event applied to the live turn. Unknown events change nothing. */
export function applyStreamEvent(
  state: StreamState,
  event: { type: string; text?: string; name?: string; stage?: string }
): StreamState {
  if (event.type === "attachment") {
    return event.stage === "reading_image" ? { ...state, readingImage: true } : state;
  }
  // The thread is announced once the image was read: from here on the model is thinking.
  if (event.type === "thread") return state.readingImage ? { ...state, readingImage: false } : state;
  const next = applyTurnEvent(state, event);
  // Anything that happens to the turn means the reading is over. Explicit `false`: callers merge.
  return state.readingImage && next !== state ? { ...next, readingImage: false } : next;
}

function applyTurnEvent(state: StreamState, event: { type: string; text?: string; name?: string }): StreamState {
  switch (event.type) {
    case "delta": {
      const delta = event.text ?? "";
      const tools = finished(state.tools);
      if (!state.afterTool || !state.text.trim()) {
        return { text: state.text + delta, tools, afterTool: false };
      }
      // Blank chunks between rounds are dropped, or they would stack on top of the paragraph break.
      if (!delta.trim()) return { ...state, tools };
      return { text: `${state.text.trimEnd()}\n\n${delta.trimStart()}`, tools, afterTool: false };
    }
    case "tool":
      return {
        text: state.text,
        tools: [...finished(state.tools), { name: event.name ?? "", done: false }],
        afterTool: true,
      };
    case "tool_done": {
      const at = state.tools.findIndex((tool) => !tool.done && tool.name === event.name);
      if (at === -1) return state;
      return { ...state, tools: state.tools.map((tool, i) => (i === at ? { ...tool, done: true } : tool)) };
    }
    case "done":
    case "error":
      return { ...state, tools: finished(state.tools) };
    default:
      return state;
  }
}

// ── Proposals ──

export type ProposalRowStatus = "pending" | "executed" | "canceled" | "expired";

export interface ThreadProposal {
  _id: string;
  tool: string;
  title: string;
  status: ProposalRowStatus;
  createdAt: number;
  expiresAt: number;
  executedAt?: number;
  resolvedAt?: number;
  resultMessage?: string;
}

export interface ProposalOutcome {
  id: string;
  title: string;
  status: Exclude<ProposalRowStatus, "pending">;
  /** Where it sits in the conversation. */
  at: number;
  /** `null` = the hour is not known (canceled before `resolvedAt` existed). */
  time: number | null;
  resultMessage?: string;
}

/** The proposals that are no longer open; a pending one past its deadline counts as expired. */
export function proposalOutcomes(rows: readonly ThreadProposal[], now: number): ProposalOutcome[] {
  return rows
    .flatMap((row) => {
      const status = row.status === "pending" ? (row.expiresAt <= now ? "expired" : null) : row.status;
      if (status === null) return [];
      const known = row.resolvedAt ?? row.executedAt;
      const at = known ?? row.expiresAt ?? row.createdAt;
      return [
        {
          id: row._id,
          title: row.title,
          status,
          at,
          time: status === "canceled" && known === undefined ? null : at,
          resultMessage: row.resultMessage,
        },
      ];
    })
    .sort((a, b) => a.at - b.at);
}

// ── Timeline ──

/** A turn runs for at most 8 min on the server: an older "streaming" row was abandoned. */
export const STALE_STREAMING_MS = 10 * 60_000;

export interface LiveTurn extends StreamState {
  /** One per message sent from this panel; keeps the React keys of that exchange. */
  seq: number;
  userText: string;
  /** An image went with it. */
  image?: boolean;
}

export interface TurnView {
  kind: "turn";
  key: string;
  text: string;
  /** Finished tools, without repetition and without the current one. */
  done: string[];
  /** Tool running now. */
  current: string | null;
  thinking: boolean;
  /** Reading the attached image. */
  reading?: boolean;
  /** Being written here, over SSE. */
  streaming: boolean;
  /** Being written, but this panel has no stream for it (reload, other tab). */
  responding: boolean;
  /** `message` only when this panel saw the failure. */
  error: { message?: string } | null;
}

export type TimelineItem =
  | { kind: "user"; key: string; text: string; image?: boolean }
  | TurnView
  | { kind: "outcome"; key: string; outcome: ProposalOutcome };

/**
 * The persisted row of the message just sent: same text and not there when it was sent. With an
 * image, any new row with one (the caption may be empty or stored differently).
 */
export function findLiveUserId(
  messages: readonly TurnMessage[],
  userText: string,
  known: ReadonlySet<string>,
  image = false
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user" || known.has(m._id)) continue;
    if (image ? m.attachment?.kind === "image" : m.content.trim() === userText) return m._id;
  }
  return undefined;
}

const visibleLength = (text: string) => text.replace(/\s+/g, "").length;

export function buildTimeline({
  messages,
  live,
  streaming,
  error,
  aliases,
  outcomes,
  now,
}: {
  messages: readonly TurnMessage[];
  live: LiveTurn | null;
  streaming: boolean;
  error: string | null;
  /** User row id -> `seq` of the send that created it. */
  aliases: ReadonlyMap<string, number>;
  outcomes: readonly ProposalOutcome[];
  now: number;
}): TimelineItem[] {
  const groups = groupTurns(messages);
  const items: { at: number; item: TimelineItem }[] = [];
  const liveAt = live
    ? groups.findIndex((g) => g.kind === "user" && aliases.get(g.message._id) === live.seq)
    : -1;

  const liveTurn = (seq: number, turns: AssistantGroup[]) => {
    if (!live) return;
    const persisted = summarize(
      turns.flatMap((turn) => turn.steps),
      undefined
    );
    // The SSE text stays until the saved one catches up, so the answer never shrinks or blinks.
    const text =
      !streaming && visibleLength(persisted.text) >= visibleLength(live.text) ? persisted.text : live.text;
    const streamed = unique(live.tools.map((tool) => tool.name));
    const current = streaming ? ([...live.tools].reverse().find((tool) => !tool.done)?.name ?? null) : null;
    const tools = !streaming && persisted.tools.length >= streamed.length ? persisted.tools : streamed;
    const failure = streaming
      ? null
      : error
        ? { message: error }
        : persisted.status === "error"
          ? {}
          : null;
    if (!streaming && !text && tools.length === 0 && !failure) return;
    items.push({
      at: persisted.steps[0]?.createdAt ?? Number.POSITIVE_INFINITY,
      item: {
        kind: "turn",
        key: `turn-live:${seq}`,
        text,
        done: tools.filter((name) => name !== current),
        current,
        thinking: streaming && current === null && (!text || live.afterTool),
        reading: streaming && live.readingImage === true,
        streaming,
        responding: false,
        error: failure,
      },
    });
  };

  let userId: string | null = null;
  let turnsOfUser = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (group.kind === "user") {
      userId = group.message._id;
      turnsOfUser = 0;
      const seq = aliases.get(userId);
      items.push({
        at: group.message.createdAt,
        item: {
          kind: "user",
          key: seq === undefined ? `user:${userId}` : `user-live:${seq}`,
          text: group.message.content,
          image: group.message.attachment !== undefined,
        },
      });
      if (live && i === liveAt) {
        const turns: AssistantGroup[] = [];
        while (groups[i + 1]?.kind === "assistant") turns.push(groups[++i] as AssistantGroup);
        liveTurn(live.seq, turns);
      }
      continue;
    }
    const seq = userId === null ? undefined : aliases.get(userId);
    const base = seq === undefined ? `turn:${userId ?? group.steps[0]._id}` : `turn-live:${seq}`;
    const isLast = i === groups.length - 1;
    const lastStep = group.steps[group.steps.length - 1];
    const stale = now - lastStep.createdAt > STALE_STREAMING_MS;
    const open = group.status === "streaming" && isLast;
    items.push({
      at: group.steps[0].createdAt,
      item: {
        kind: "turn",
        key: turnsOfUser++ === 0 ? base : `${base}:${turnsOfUser}`,
        text: group.text,
        done: group.tools,
        current: null,
        thinking: false,
        streaming: false,
        responding: open && !stale,
        error: group.status === "error" || (open && stale) ? {} : null,
      },
    });
  }

  // Not saved yet: the message shows at once.
  if (live && liveAt === -1) {
    items.push({
      at: Number.POSITIVE_INFINITY,
      item: { kind: "user", key: `user-live:${live.seq}`, text: live.userText, image: live.image === true },
    });
    liveTurn(live.seq, []);
  }

  for (const outcome of outcomes) {
    const next = items.findIndex((entry) => entry.at > outcome.at);
    items.splice(next === -1 ? items.length : next, 0, {
      at: outcome.at,
      item: { kind: "outcome", key: `outcome:${outcome.id}`, outcome },
    });
  }
  return items.map((entry) => entry.item);
}
