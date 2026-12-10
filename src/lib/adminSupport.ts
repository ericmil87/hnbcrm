// Pure rules of the /admin support inbox (support-side wording and payloads).
// Labels, limits and validators come from convex/lib/supportTickets.ts (single source).
import {
  SUPPORT_LIMITS,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  type SupportPriority,
  type SupportStatus,
  type SupportTicketContext,
} from "../../convex/lib/supportTickets";
import type { SupportMessageView } from "@/components/support/types";
import { roundNow } from "./roundedNow";

/** Support-side wording ("Aguardando você" is written for the customer). */
export const ADMIN_SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = {
  open: "Aguardando resposta nossa",
  waiting_customer: "Aguardando cliente",
  resolved: "Resolvido",
  closed: "Encerrado",
};

export type InboxFilter = SupportStatus | "todos";
export const INBOX_FILTERS: readonly InboxFilter[] = [...SUPPORT_STATUSES, "todos"];
export const DEFAULT_INBOX_FILTER: InboxFilter = "open";

export function filterLabel(f: InboxFilter): string {
  return f === "todos" ? "Todos" : ADMIN_SUPPORT_STATUS_LABELS[f];
}

export const PRIORITY_TONE: Record<SupportPriority, "default" | "info" | "warning" | "error"> = {
  baixa: "default",
  normal: "info",
  alta: "warning",
  urgente: "error",
};

export const PRIORITY_VALUES: readonly SupportPriority[] = SUPPORT_PRIORITIES;

/** "Sem resposta há mais de 24 h": `since` is a minute boundary (query argument, see lib/adminOnline.ts). */
export const UNANSWERED_AFTER_MS = 24 * 60 * 60 * 1000;
export function unansweredSince(now: number): number {
  return roundNow(now, 60_000) - UNANSWERED_AFTER_MS;
}

// ── Composer ────────────────────────────────────────────────────────────────

export type ComposerMode = "reply" | "note";

export interface ReplyArgs<TicketId extends string, FileId extends string> {
  ticketId: TicketId;
  body: string;
  internal: boolean;
  fileIds?: FileId[];
  setStatus?: SupportStatus;
}

/**
 * Payload of `supportAdmin.reply`. A note is ALWAYS `internal: true` and never carries a status change
 * (sending a note as a reply by mistake is the costly error, so the mode alone decides). A reply is
 * `internal: false`; `resolve` adds `setStatus: "resolved"`.
 */
export function buildReplyArgs<TicketId extends string, FileId extends string>(input: {
  ticketId: TicketId;
  body: string;
  mode: ComposerMode;
  fileIds: readonly FileId[];
  resolve?: boolean;
}): ReplyArgs<TicketId, FileId> {
  const base = {
    ticketId: input.ticketId,
    body: input.body.trim(),
    ...(input.fileIds.length > 0 ? { fileIds: [...input.fileIds] } : {}),
  };
  if (input.mode === "note") return { ...base, internal: true };
  return { ...base, internal: false, ...(input.resolve ? { setStatus: "resolved" as const } : {}) };
}

export function sendLabel(mode: ComposerMode): string {
  return mode === "note" ? "Salvar nota interna" : "Enviar ao cliente";
}

/** Inserts a canned reply: into an empty field as is, otherwise after a blank line; capped to the body limit. */
export function insertCanned(current: string, canned: string): string {
  const next = current.trim() === "" ? canned : `${current.replace(/\s+$/, "")}\n\n${canned}`;
  return next.slice(0, SUPPORT_LIMITS.bodyMax);
}

// ── Detail ──────────────────────────────────────────────────────────────────

export interface AdminMessage {
  _id: string;
  authorType: "user" | "support" | "system";
  authorName: string;
  body: string;
  internal: boolean;
  createdAt: number;
  files: SupportMessageView["files"];
}

/** Support is "me" in this view (right side); the customer stays on the left. */
export function toThreadMessages(messages: ReadonlyArray<AdminMessage>): SupportMessageView[] {
  return messages.map((m) => ({
    _id: m._id,
    authorType: m.authorType,
    authorName: m.authorName,
    body: m.body,
    createdAt: m.createdAt,
    isMine: m.authorType === "support",
    files: m.files,
    internal: m.internal,
  }));
}

/** Technical context rows worth showing (empty fields are left out). */
export function contextRows(ctx: SupportTicketContext): Array<{ label: string; value: string }> {
  const rows: Array<[string, string | undefined]> = [
    ["Tela", ctx.area],
    ["Versão do app", ctx.appVersion],
    ["Navegador", ctx.userAgent],
    ["Tamanho da tela", ctx.viewport],
    ["Tema", ctx.theme],
  ];
  return rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

/** Total shown on the nav badge: tickets waiting for us ("99+" past the backend cap is handled by the caller). */
export function supportNavCount(counts: { open: number } | undefined): number {
  return counts?.open ?? 0;
}
