import { describe, expect, it } from "vitest";
import { buildKpiTiles, buildPaymentsSummary, formatRate, type AdminKpis } from "./adminKpis";
import type { AdminTotals } from "./adminDays";

const totals = { firstPayments: 3, orgsActivated: 5 } as AdminTotals;
const base = { snapshot: { totalOrgs: 100, payingOrgs: 20, mrrCents: 500_000 }, kpis: undefined, totals, period: 30, measuredSince: null };
const tile = (tiles: ReturnType<typeof buildKpiTiles>, key: string) => tiles.find((t) => t.key === key)!;

const kpis: AdminKpis = {
  from: "2026-11-11",
  to: "2026-12-10",
  days: 30,
  rates: { activation: 0.5, trialToPaid: 0.125, activatedToPaid: 0.6, churn: null },
  snapshot: {
    day: "2026-12-10",
    payingOrgs: 20,
    mrrCents: 500_000,
    arpaCents: 25_000,
    activatedShare: 0.4,
    activeShare7d: 0.3,
    activeShare30d: 0.35,
    orgStickiness: 0.2,
    annualShare: 0.25,
    cardShare: null,
    aiPerActivatedOrg: 12.5,
    trialsExpiringShare: 0.1,
    channelsPerActivatedOrg: 1.5,
  },
};

describe("formatRate", () => {
  it("formats ratios and nulls", () => {
    expect(formatRate(0.425)).toBe("42,5%");
    expect(formatRate(0.5)).toBe("50%");
    expect(formatRate(null)).toBe("—");
    expect(formatRate(undefined)).toBe("—");
    expect(formatRate(Number.NaN)).toBe("—");
  });
});

describe("buildKpiTiles", () => {
  it("absent snapshot fields read as dash, never 0", () => {
    const tiles = buildKpiTiles(base);
    expect(tile(tiles, "trials").value).toBe("—");
    expect(tile(tiles, "activated").value).toBe("—");
    expect(tile(tiles, "channels").value).toBe("—");
    expect(tile(tiles, "active7").value).toBe("—");
    expect(tile(tiles, "active30").value).toBe("—");
    expect(tile(tiles, "ai").value).toBe("—");
    expect(tile(tiles, "trialToPaid").value).toBe("—");
    expect(tile(tiles, "active7").hint).toBe("Ainda sem medição");
  });

  it("says since when usage is measured", () => {
    const tiles = buildKpiTiles({ ...base, measuredSince: "2026-12-08" });
    expect(tile(tiles, "active7").hint).toBe("Contando desde 08/12");
  });

  it("a real zero stays 0", () => {
    const tiles = buildKpiTiles({ ...base, kpis, snapshot: { ...base.snapshot, trialsActive: 0, trialsExpiring7d: 0, activeOrgs7d: 0, activatedOrgs: 10 } });
    expect(tile(tiles, "trials").value).toBe("0");
    expect(tile(tiles, "trials").hint).toBe("Nenhum acabando em 7 dias");
    expect(tile(tiles, "active7").value).toBe("0");
    expect(tile(tiles, "active7").hint).toBe("30% das empresas usaram nos últimos 7 dias"); // backend share of ALL orgs
  });

  it("trials tile links to the expiring bucket when some are ending", () => {
    const tiles = buildKpiTiles({ ...base, snapshot: { ...base.snapshot, trialsActive: 30, trialsExpiring7d: 4 } });
    expect(tile(tiles, "trials")).toMatchObject({ value: "30", hint: "4 acabando em 7 dias", to: "/admin/testes?bucket=expiring" });
  });

  it("uses kpis for rates, hints and null shares", () => {
    const tiles = buildKpiTiles({ ...base, kpis, snapshot: { ...base.snapshot, activeOrgs30d: 20, activatedOrgs: 40 } });
    expect(tile(tiles, "trialToPaid").value).toBe("12,5%");
    expect(tile(tiles, "mrr").hint).toContain("250,00");
    expect(tile(tiles, "activated").hint).toBe("5 novas em 30 dias · 40% das empresas");
    expect(tile(tiles, "channels").hint).toBe("1,5 por empresa ativada");
    expect(tile(tiles, "active30").hint).toBe("Num dia comum, 20% delas usam");
  });

  it("stock tiles carry a flow hint, never a delta badge", () => {
    const tiles = buildKpiTiles(base);
    expect(tile(tiles, "paying").hint).toBe("3 novos em 30 dias");
    expect(tile(tiles, "activated").hint).toBe("5 novas em 30 dias");
    for (const t of tiles) expect(t).not.toHaveProperty("delta");
  });

  it("active orgs use the backend share (never a local ratio that could pass 100%)", () => {
    const tiles = buildKpiTiles({ ...base, kpis, snapshot: { ...base.snapshot, activeOrgs7d: 50, activeOrgs30d: 60, activatedOrgs: 10 } });
    expect(tile(tiles, "active7").hint).toBe("30% das empresas usaram nos últimos 7 dias");
    const noShare = buildKpiTiles({ ...base, kpis: { ...kpis, snapshot: { ...kpis.snapshot!, activeShare7d: null } }, snapshot: { ...base.snapshot, activeOrgs7d: 5 }, measuredSince: "2026-12-08" });
    expect(tile(noShare, "active7").hint).toBe("Contando desde 08/12");
  });
});

describe("buildPaymentsSummary", () => {
  it("is empty without a snapshot", () => {
    expect(buildPaymentsSummary(undefined)).toEqual([]);
    expect(buildPaymentsSummary({ ...kpis, snapshot: null })).toEqual([]);
  });
  it("uses the backend shares and shows a dash for a missing one", () => {
    const s = buildPaymentsSummary(kpis);
    expect(s.find((t) => t.key === "annual")).toMatchObject({ value: "25%", hint: "75% em outros ciclos" });
    expect(s.find((t) => t.key === "card")).toMatchObject({ value: "—", hint: undefined });
    expect(s.find((t) => t.key === "paying")?.value).toBe("20");
  });
});
