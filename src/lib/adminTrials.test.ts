import { describe, expect, it } from "vitest";
import { TRIAL_EXTENSION_DAYS, TRIAL_EXTENSION_MAX_TOTAL_DAYS, TRIAL_EXTENSION_REASON_MAX } from "../../convex/lib/trialExtension";
import {
  EXTEND_DAYS_OPTIONS,
  EXTENSION_CAP_DAYS,
  REASON_MAX,
  allowedExtendDays,
  extensionsText,
  lastActiveLabel,
  previewNewEnd,
  reasonError,
  trialDaysLabel,
  trialEndSummary,
  TRIAL_BUCKETS,
  TRIAL_BUCKET_EMPTY,
  TRIAL_BUCKET_LABELS,
} from "./adminTrials";

const DAY = 86_400_000;

// São Paulo is UTC-3 (no DST): 12:00 SP = 15:00 UTC.
const sp = (month: number, day: number, hour = 12) => Date.UTC(2026, month - 1, day, hour + 3);

describe("trialDaysLabel (São Paulo calendar days)", () => {
  const now = sp(12, 10, 10); // 10/12 10:00 SP
  it("no date stays null", () => {
    expect(trialDaysLabel(null, now)).toBeNull();
    expect(trialDaysLabel(Number.NaN, now)).toBeNull();
  });
  it("later today is 'Vence hoje' even in the evening and even under 24 h", () => {
    expect(trialDaysLabel(sp(12, 10, 18), now)).toMatchObject({ text: "Vence hoje", tone: "warning", urgent: true, expired: false });
    expect(trialDaysLabel(sp(12, 10, 23), now)?.text).toBe("Vence hoje");
  });
  it("tomorrow at 23:00 is 'Vence amanhã' (not 2 days), and so is tomorrow at 00:30", () => {
    expect(trialDaysLabel(sp(12, 11, 23), now)?.text).toBe("Vence amanhã");
    expect(trialDaysLabel(sp(12, 11, 0), now)?.text).toBe("Vence amanhã");
  });
  it("several days: neutral beyond the urgent threshold, warning at 3 days or less", () => {
    expect(trialDaysLabel(sp(12, 13, 12), now)).toMatchObject({ text: "Faltam 3 dias", tone: "warning", urgent: true, icon: "alert" });
    expect(trialDaysLabel(sp(12, 14, 12), now)).toMatchObject({ text: "Faltam 4 dias", tone: "neutral", urgent: false, icon: "clock" });
  });
  it("around SP midnight: 23:01 SP and 00:00 SP are different days", () => {
    const lateNow = sp(12, 10, 23);
    expect(trialDaysLabel(lateNow + 3_600_000, lateNow)?.text).toBe("Vence amanhã"); // 00:00 SP next day
    expect(trialDaysLabel(lateNow + 60_000, lateNow)?.text).toBe("Vence hoje"); // 23:01 SP
  });
  it("already ended: 'Venceu hoje' within the same SP day, then 'Venceu há N dias'", () => {
    expect(trialDaysLabel(sp(12, 10, 8), now)).toMatchObject({ text: "Venceu hoje", tone: "error", expired: true });
    expect(trialDaysLabel(sp(12, 9, 14), now)?.text).toBe("Venceu há 1 dia"); // 20 h ago, but yesterday
    expect(trialDaysLabel(sp(12, 5, 12), now)?.text).toBe("Venceu há 5 dias");
  });
  it("ended exactly now counts as ended", () => {
    expect(trialDaysLabel(now, now)?.expired).toBe(true);
  });
});

describe("dates", () => {
  const now = Date.UTC(2026, 11, 10, 12);
  it("previewNewEnd = max(now, end) + days", () => {
    expect(previewNewEnd(now + 2 * DAY, now, 7)).toBe(now + 9 * DAY);
    expect(previewNewEnd(now - 5 * DAY, now, 7)).toBe(now + 7 * DAY);
    expect(previewNewEnd(null, now, 3)).toBe(now + 3 * DAY);
  });
  it("lastActiveLabel", () => {
    expect(lastActiveLabel(null, "2026-12-10")).toBeNull();
    expect(lastActiveLabel("2026-12-10", "2026-12-10")).toBe("hoje");
    expect(lastActiveLabel("2026-12-09", "2026-12-10")).toBe("ontem");
    expect(lastActiveLabel("2026-12-03", "2026-12-10")).toBe("há 7 dias");
  });
});

describe("extension rules", () => {
  it("options that exceed the remaining cap are not offered", () => {
    expect(allowedExtendDays(60)).toEqual([3, 7, 14, 30]);
    expect(allowedExtendDays(10)).toEqual([3, 7]);
    expect(allowedExtendDays(2)).toEqual([]);
  });
  it("reason needs 3 useful characters", () => {
    expect(reasonError("  ab ")).not.toBeNull();
    expect(reasonError("   ")).not.toBeNull();
    expect(reasonError("pediu")).toBeNull();
  });
  it("extensionsText", () => {
    expect(extensionsText(null)).toBe("Nenhuma");
    expect(extensionsText({ count: 0, totalDays: 0 })).toBe("Nenhuma");
    expect(extensionsText({ count: 2, totalDays: 10 })).toBe("2 (10 dias)");
  });
});

describe("backend constants", () => {
  it("come from convex/lib/trialExtension (single source)", () => {
    expect(EXTEND_DAYS_OPTIONS).toBe(TRIAL_EXTENSION_DAYS);
    expect(EXTENSION_CAP_DAYS).toBe(TRIAL_EXTENSION_MAX_TOTAL_DAYS);
    expect(REASON_MAX).toBe(TRIAL_EXTENSION_REASON_MAX);
  });
});

describe("buckets", () => {
  it("every bucket has a label and an empty state", () => {
    for (const b of TRIAL_BUCKETS) {
      expect(TRIAL_BUCKET_LABELS[b]).toBeTruthy();
      expect(TRIAL_BUCKET_EMPTY[b].title).toBeTruthy();
    }
    expect(TRIAL_BUCKET_EMPTY.expiring.title).toBe("Nenhum teste acabando nos próximos 7 dias");
  });
});

describe("trialEndSummary", () => {
  const now = sp(12, 10, 10);
  const tz = "America/Sao_Paulo";
  it("future end: short 'até DD/MM · N dias' with the urgency tone", () => {
    expect(trialEndSummary(sp(12, 21), now, tz)).toEqual({ text: "até 21/12 · 11 dias", full: "Faltam 11 dias", tone: "neutral", icon: "clock" });
    expect(trialEndSummary(sp(12, 12), now, tz)).toMatchObject({ text: "até 12/12 · 2 dias", tone: "warning", icon: "alert" });
    expect(trialEndSummary(sp(12, 11), now, tz)).toMatchObject({ text: "até 11/12 · amanhã" });
    expect(trialEndSummary(sp(12, 10, 18), now, tz)).toMatchObject({ text: "até 10/12 · hoje" });
  });
  it("past end reads 'venceu DD/MM · há N dias'", () => {
    expect(trialEndSummary(sp(12, 7), now, tz)).toEqual({ text: "venceu 07/12 · há 3 dias", full: "Venceu há 3 dias", tone: "error", icon: "alert" });
  });
  it("no date is null", () => {
    expect(trialEndSummary(null, now)).toBeNull();
  });
});
