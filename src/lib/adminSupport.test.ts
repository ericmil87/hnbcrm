import { describe, expect, it } from "vitest";
import { SUPPORT_LIMITS, SUPPORT_STATUSES } from "../../convex/lib/supportTickets";
import {
  ADMIN_SUPPORT_STATUS_LABELS,
  buildReplyArgs,
  contextRows,
  DEFAULT_INBOX_FILTER,
  filterLabel,
  insertCanned,
  sendLabel,
  supportNavCount,
  toThreadMessages,
  unansweredSince,
} from "./adminSupport";

describe("adminSupport", () => {
  it("uses support-side wording for every status", () => {
    for (const s of SUPPORT_STATUSES) expect(ADMIN_SUPPORT_STATUS_LABELS[s]).toBeTruthy();
    expect(ADMIN_SUPPORT_STATUS_LABELS.open).not.toMatch(/você/i);
    expect(ADMIN_SUPPORT_STATUS_LABELS.waiting_customer).toBe("Aguardando cliente");
    expect(DEFAULT_INBOX_FILTER).toBe("open");
    expect(filterLabel("todos")).toBe("Todos");
  });

  it("note mode is always internal and never changes status", () => {
    const a = buildReplyArgs({ ticketId: "t1", body: "  ligar para o cliente ", mode: "note", fileIds: ["f1"], resolve: true });
    expect(a).toEqual({ ticketId: "t1", body: "ligar para o cliente", internal: true, fileIds: ["f1"] });
    expect(a.internal).toBe(true);
    expect("setStatus" in a).toBe(false);
  });

  it("reply mode is public; resolve adds setStatus", () => {
    expect(buildReplyArgs({ ticketId: "t1", body: "Oi", mode: "reply", fileIds: [] })).toEqual({ ticketId: "t1", body: "Oi", internal: false });
    expect(buildReplyArgs({ ticketId: "t1", body: "Oi", mode: "reply", fileIds: [], resolve: true })).toEqual({
      ticketId: "t1",
      body: "Oi",
      internal: false,
      setStatus: "resolved",
    });
  });

  it("send button text makes the mode unmistakable", () => {
    expect(sendLabel("reply")).toBe("Enviar ao cliente");
    expect(sendLabel("note")).toBe("Salvar nota interna");
  });

  it("inserts canned replies", () => {
    expect(insertCanned("", "Olá!")).toBe("Olá!");
    expect(insertCanned("Oi  \n", "Olá!")).toBe("Oi\n\nOlá!");
    expect(insertCanned("a", "b".repeat(SUPPORT_LIMITS.bodyMax + 10))).toHaveLength(SUPPORT_LIMITS.bodyMax);
  });

  it("unanswered window is 24 h before the minute", () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 30);
    expect(unansweredSince(now)).toBe(Date.UTC(2026, 11, 9, 12, 0, 0));
  });

  it("maps messages: support is mine, notes keep the flag", () => {
    const out = toThreadMessages([
      { _id: "1", authorType: "user", authorName: "Ana", body: "x", internal: false, createdAt: 1, files: [] },
      { _id: "2", authorType: "support", authorName: "Eu", body: "y", internal: true, createdAt: 2, files: [] },
    ]);
    expect(out.map((m) => m.isMine)).toEqual([false, true]);
    expect(out[1].internal).toBe(true);
  });

  it("lists only the context fields present", () => {
    expect(contextRows({ area: "/app/painel", theme: "dark" })).toEqual([
      { label: "Tela", value: "/app/painel" },
      { label: "Tema", value: "dark" },
    ]);
    expect(contextRows({})).toEqual([]);
    expect(supportNavCount(undefined)).toBe(0);
    expect(supportNavCount({ open: 3 })).toBe(3);
  });
});
