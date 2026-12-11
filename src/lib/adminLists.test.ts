import { describe, expect, it } from "vitest";
import {
  effectiveSearch,
  normalizeOrgControls,
  normalizePaymentControls,
  normalizeUserControls,
  orgHints,
  orgQueryArgs,
  orgShowAvailability,
  orgSortAvailability,
  paymentMethodAvailability,
  paymentQueryArgs,
  paymentSortAvailability,
  recentlyOnlineArgs,
  searchTooShort,
  trialQueryArgs,
  userHints,
  userQueryArgs,
  userSortAvailability,
  RECENT_WINDOW_MS,
  type OrgControls,
  type PaymentControls,
} from "./adminLists";
import { ONLINE_WINDOW_MS, onlineSince } from "./adminOnline";
import { RECENT_MAX_WINDOW_MS, RECENT_WINDOWS_MS } from "../../convex/lib/platformPresence";

const org = (over: Partial<OrgControls> = {}): OrgControls => ({ show: "todos", sort: "newest", search: "", ...over });
const pay = (over: Partial<PaymentControls> = {}): PaymentControls => ({ status: "todos", method: "todos", sort: "created", ...over });

describe("search", () => {
  it("accepts 2..80 characters after trimming; shorter is 'not yet'", () => {
    expect(effectiveSearch("  a ")).toBeNull();
    expect(effectiveSearch(" ab ")).toBe("ab");
    expect(effectiveSearch("x".repeat(200))).toHaveLength(80);
    expect(effectiveSearch(null)).toBeNull();
    expect(searchTooShort("a")).toBe(true);
    expect(searchTooShort("")).toBe(false);
    expect(searchTooShort("ab")).toBe(false);
  });
});

describe("Empresas: one cut at a time", () => {
  it("maps each cut to its own arg and never combines two", () => {
    expect(orgQueryArgs(org())).toEqual({});
    expect(orgQueryArgs(org({ show: "trial" }))).toEqual({ status: "trial" });
    expect(orgQueryArgs(org({ show: "vip" }))).toEqual({ vip: true });
    expect(orgQueryArgs(org({ show: "ativadas" }))).toEqual({ activated: true });
    expect(orgQueryArgs(org({ show: "nao_ativadas" }))).toEqual({ activated: false });
    expect(orgQueryArgs(org({ show: "vip", sort: "oldest" }))).toEqual({ vip: true, sort: "oldest" });
    expect(orgQueryArgs(org({ sort: "activity" }))).toEqual({ sort: "activity" });
  });

  it("a valid search wins: no status/vip/activated/sort is sent with it", () => {
    expect(orgQueryArgs(org({ search: "clinica", show: "active", sort: "activity" }))).toEqual({ search: "clinica" });
    expect(normalizeOrgControls(org({ search: "clinica", show: "vip", sort: "oldest" }))).toMatchObject({ show: "todos", sort: "newest" });
  });

  it("a too-short search is not a search: the other controls keep working", () => {
    expect(orgQueryArgs(org({ search: "a", show: "active" }))).toEqual({ status: "active" });
  });

  it("'activity' never goes with a cut (stale URL falls back to newest)", () => {
    expect(orgQueryArgs(org({ show: "vip", sort: "activity" }))).toEqual({ vip: true });
    expect(normalizeOrgControls(org({ show: "active", sort: "activity" })).sort).toBe("newest");
  });

  it("disables what cannot be combined", () => {
    expect(orgShowAvailability(org({ search: "ab" })).disabled).toBe(true);
    expect(orgSortAvailability(org({ search: "ab" })).disabled).toBe(true);
    expect(orgShowAvailability(org()).disabled).toBe(false);
    expect(orgSortAvailability(org({ show: "vip" })).disabledOptions).toEqual(["activity"]);
    expect(orgSortAvailability(org()).disabledOptions).toEqual([]);
  });

  it("explains the limits in small hints", () => {
    expect(orgHints(org({ sort: "activity" })).join(" ")).toMatch(/só empresas com atividade/);
    expect(orgHints(org({ search: "ab" })).join(" ")).toMatch(/desliga o filtro e a ordem/);
    expect(orgHints(org({ search: "a" })).join(" ")).toMatch(/pelo menos 2/);
    expect(orgHints(org())).toEqual([]);
  });
});

describe("Usuários", () => {
  it("search returns a single page and replaces the sort; last_seen is only a sort", () => {
    expect(userQueryArgs({ sort: "newest", search: "" })).toEqual({});
    expect(userQueryArgs({ sort: "last_seen", search: "" })).toEqual({ sort: "last_seen" });
    expect(userQueryArgs({ sort: "last_seen", search: "ana" })).toEqual({ search: "ana" });
    expect(normalizeUserControls({ sort: "last_seen", search: "ana" }).sort).toBe("newest");
    expect(userSortAvailability({ sort: "newest", search: "ana" }).disabled).toBe(true);
    expect(userSortAvailability({ sort: "newest", search: "" }).disabled).toBe(false);
  });

  it("hints about the single page and about presence-only ordering", () => {
    expect(userHints({ sort: "newest", search: "ana" }).join(" ")).toMatch(/sem "Carregar mais"/);
    expect(userHints({ sort: "last_seen", search: "" }).join(" ")).toMatch(/presença registrada/);
  });
});

describe("Pagamentos", () => {
  it("allows status, method, status+method and sort=paid with a status only", () => {
    expect(paymentQueryArgs(pay())).toEqual({});
    expect(paymentQueryArgs(pay({ status: "paid" }))).toEqual({ status: "paid" });
    expect(paymentQueryArgs(pay({ method: "pix" }))).toEqual({ method: "pix" });
    expect(paymentQueryArgs(pay({ status: "paid", method: "card" }))).toEqual({ status: "paid", method: "card" });
    expect(paymentQueryArgs(pay({ status: "paid", sort: "paid" }))).toEqual({ status: "paid", sort: "paid" });
  });

  it("sort=paid without a status, or with a method, is never sent", () => {
    expect(paymentQueryArgs(pay({ sort: "paid" }))).toEqual({});
    expect(paymentQueryArgs(pay({ status: "paid", method: "pix", sort: "paid" }))).toEqual({ status: "paid", method: "pix" });
    expect(normalizePaymentControls(pay({ sort: "paid" })).sort).toBe("created");
  });

  it("disables the impossible options", () => {
    expect(paymentSortAvailability(pay()).disabledOptions).toEqual(["paid"]);
    expect(paymentSortAvailability(pay({ status: "paid", method: "pix" })).disabledOptions).toEqual(["paid"]);
    expect(paymentSortAvailability(pay({ status: "paid" })).disabledOptions).toEqual([]);
    expect(paymentMethodAvailability(pay({ status: "paid", sort: "paid" })).disabled).toBe(true);
    expect(paymentMethodAvailability(pay({ status: "paid" })).disabled).toBe(false);
  });
});

describe("Testes", () => {
  it("omits sort when it is the default", () => {
    expect(trialQueryArgs("active", "default", 5)).toEqual({ now: 5, bucket: "active" });
    expect(trialQueryArgs("expired", "end_desc", 5)).toEqual({ now: 5, bucket: "expired", sort: "end_desc" });
  });
});

describe("Estiveram online: the window is cut at the 'online agora' cutoff", () => {
  const now = Date.UTC(2026, 11, 10, 15, 0, 20);
  const rounded = Math.floor(now / 60_000) * 60_000;
  it("before equals the cutoff of useOnlineNow, so nobody is in both lists or in neither", () => {
    const cutoff = rounded - ONLINE_WINDOW_MS; // what useOnlineNow passes as `since`
    expect(onlineSince(rounded)).toBe(cutoff);
    for (const w of ["24h", "7d", "30d"] as const) {
      const args = recentlyOnlineArgs(w, onlineSince(rounded));
      expect(args.before).toBe(cutoff); // recent: lastSeenAt < before; online: lastSeenAt >= since
      expect(args.before - args.since).toBe(RECENT_WINDOW_MS[w]);
    }
  });
  it("windows match the backend's own limits", () => {
    expect(Object.values(RECENT_WINDOW_MS)).toEqual([...RECENT_WINDOWS_MS]);
    expect(Math.max(...Object.values(RECENT_WINDOW_MS))).toBeLessThanOrEqual(RECENT_MAX_WINDOW_MS);
  });
});
