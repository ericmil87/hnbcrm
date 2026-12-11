import { describe, expect, it } from "vitest";
import { FEATURES, FEATURE_KEYS, FEATURE_GROUPS } from "../../convex/lib/platformFeatureCatalog";
import {
  FEATURE_TEXT,
  GROUP_LABELS,
  RANKING_SIZE,
  adoptionText,
  buildFleetGroups,
  buildOrgGroups,
  buildRanking,
  failedOrgsLine,
  featureLabel,
  fleetVolumeText,
  isUsageStale,
  staleLine,
  formatShare,
  lastUsedText,
  measuredLine,
  orgVolumeText,
  shareOf,
  type FleetFeatureRow,
} from "./adminUsage";

const fleet = (over: Record<string, number>): FleetFeatureRow[] =>
  FEATURE_KEYS.map((key) => ({ key, orgs: over[key] ?? 0, volume: null, volumeUnit: null }));

describe("catalogue build guard", () => {
  it("every catalogue key has a PT-BR label and definition", () => {
    for (const key of FEATURE_KEYS) {
      expect(FEATURE_TEXT[key], key).toBeDefined();
      expect(FEATURE_TEXT[key].label.trim(), key).not.toBe("");
      expect(FEATURE_TEXT[key].definition.trim(), key).not.toBe("");
    }
  });
  it("has no label for a key that left the catalogue, and unique labels", () => {
    expect(Object.keys(FEATURE_TEXT).filter((k) => !FEATURE_KEYS.includes(k))).toEqual([]);
    const labels = Object.values(FEATURE_TEXT).map((t) => t.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
  it("every group has a title; a volume noun exists exactly for the items-volume features", () => {
    for (const g of FEATURE_GROUPS) expect(GROUP_LABELS[g]).toBeTruthy();
    for (const f of FEATURES) expect(FEATURE_TEXT[f.key].noun !== undefined, f.key).toBe(f.volumeUnit === "items");
  });
});

describe("share and percent", () => {
  it("is null (dash) without a total, never 0%", () => {
    expect(shareOf(0, 0)).toBeNull();
    expect(formatShare(shareOf(3, 0))).toBe("—");
  });
  it("formats percent, <1% and 0%", () => {
    expect(formatShare(shareOf(12, 38))).toBe("32%");
    expect(formatShare(shareOf(1, 1000))).toBe("<1%");
    expect(formatShare(shareOf(0, 38))).toBe("0%");
    expect(formatShare(shareOf(38, 38))).toBe("100%");
  });
  it("clamps an inconsistent count", () => {
    expect(shareOf(50, 38)).toBe(1);
  });
  it("adoption text", () => {
    expect(adoptionText(12, 38)).toBe("12 de 38");
  });
});

describe("volume text", () => {
  it("fleet volume with unit", () => {
    expect(fleetVolumeText({ volume: 1240, volumeUnit: "attendances_month" })).toBe("1.240 atendimentos no mês");
    expect(fleetVolumeText({ volume: 3, volumeUnit: "campaign_sends_month" })).toBe("3 envios no mês");
    expect(fleetVolumeText({ volume: null, volumeUnit: null })).toBeNull();
    expect(fleetVolumeText({ volume: 0, volumeUnit: "attendances_month" })).toBe("0 atendimentos no mês");
  });
  it("org volume: n+, singular/plural, none without volume", () => {
    expect(orgVolumeText("api_keys", 25, true)).toBe("25+ chaves");
    expect(orgVolumeText("api_keys", 1, false)).toBe("1 chave");
    expect(orgVolumeText("api_keys", 3, false)).toBe("3 chaves");
    expect(orgVolumeText("api_keys", 1, true)).toBe("1+ chaves");
    expect(orgVolumeText("ai_attendances_month", 40, false)).toBe("40 atendimentos no mês");
    expect(orgVolumeText("api_keys", null, false)).toBeNull();
    expect(orgVolumeText("tasks", 5, false)).toBeNull(); // no per-org volume any more
    expect(orgVolumeText("ai_vision", 5, false)).toBeNull();
  });
});

describe("last use and measured line", () => {
  const now = Date.UTC(2026, 11, 11, 18);
  it("relative within a week, dated after", () => {
    expect(lastUsedText(now - 3 * 86_400_000, now)).toBe("último uso há 3 dias");
    expect(lastUsedText(now - 30 * 86_400_000, now)).toMatch(/^último uso em /);
    expect(lastUsedText(null, now)).toBeNull();
  });
  it("stale after 36 h, with the short date line and the failed-orgs line", () => {
    const at = Date.UTC(2026, 11, 10, 10, 10);
    expect(isUsageStale(at, at + 36 * 3_600_000)).toBe(false);
    expect(isUsageStale(at, at + 36 * 3_600_000 + 1)).toBe(true);
    expect(staleLine(at, "America/Sao_Paulo")).toBe("Medição desatualizada: a última rodada foi em 10/12 07:10");
    expect(failedOrgsLine(0)).toBeNull();
    expect(failedOrgsLine(undefined)).toBeNull();
    expect(failedOrgsLine(1)).toBe("1 empresa não pôde ser medida nesta rodada");
    expect(failedOrgsLine(3)).toBe("3 empresas não puderam ser medidas nesta rodada");
  });
  it("measured line in Brasília time with plural", () => {
    expect(measuredLine(Date.UTC(2026, 11, 11, 18, 5), 38, "America/Sao_Paulo")).toBe("Medido em 11/12/2026 15:05 · 38 empresas (sem contas de demonstração)");
    expect(measuredLine(Date.UTC(2026, 11, 11, 18, 5), 1, "America/Sao_Paulo")).toContain("1 empresa (");
  });
});

describe("fleet groups and sort", () => {
  it("keeps catalogue order by default, one group per catalogue group", () => {
    const groups = buildFleetGroups(fleet({}), 10, "catalogo");
    expect(groups.map((g) => g.group)).toEqual([...FEATURE_GROUPS]);
    expect(groups.flatMap((g) => g.features.map((f) => f.key))).toEqual(FEATURES.map((f) => f.key));
  });
  it("sorts by adoption inside each group, ties keep catalogue order", () => {
    const groups = buildFleetGroups(fleet({ instagram_connected: 9, messenger_connected: 4 }), 10, "adocao");
    const channels = groups.find((g) => g.group === "channels")!;
    expect(channels.features.map((f) => f.key)).toEqual(["instagram_connected", "messenger_connected", "whatsapp_connected", "whatsapp_bridge", "whatsapp_official_api"]);
    expect(groups.map((g) => g.group)).toEqual([...FEATURE_GROUPS]);
  });
  it("a zero-adoption feature stays, flagged unused, with share 0", () => {
    const f = buildFleetGroups(fleet({}), 10, "catalogo")[0].features[0];
    expect(f.unused).toBe(true);
    expect(f.share).toBe(0);
  });
  it("a key missing from the payload becomes a zero row (old backend)", () => {
    const groups = buildFleetGroups([], 10, "catalogo");
    expect(groups.flatMap((g) => g.features)).toHaveLength(FEATURES.length);
  });
});

describe("ranking", () => {
  it("top lists only used features, excludes variants, no overlap with bottom", () => {
    const r = buildRanking(fleet({ whatsapp_connected: 30, whatsapp_bridge: 29, tasks: 20, ai_attendant: 10, ai_mode_autopilot: 9, forms_published: 2, units: 1, central: 5 }), 38);
    expect(r.top.map((f) => f.key)).toEqual(["whatsapp_connected", "tasks", "ai_attendant", "central", "forms_published"]);
    expect(r.top).toHaveLength(RANKING_SIZE);
    expect(r.bottom).toHaveLength(RANKING_SIZE);
    const top = new Set(r.top.map((f) => f.key));
    expect(r.bottom.some((f) => top.has(f.key))).toBe(false);
    expect([...r.top, ...r.bottom].some((f) => f.key === "ai_mode_autopilot" || f.key === "whatsapp_bridge")).toBe(false);
  });
  it("counts unused ranked features and shows an empty top when nothing is used", () => {
    const r = buildRanking(fleet({}), 38);
    expect(r.top).toEqual([]);
    expect(r.unusedCount).toBe(FEATURES.length - 5);
    expect(r.bottom.every((f) => f.orgs === 0)).toBe(true);
  });
});

describe("org groups", () => {
  const now = Date.UTC(2026, 11, 11, 18);
  it("is empty before the first run", () => {
    expect(buildOrgGroups([], now)).toEqual([]);
  });
  it("volume and last use only for features in use", () => {
    const rows = FEATURE_KEYS.map((key) => ({ key, inUse: key === "api_keys", volume: key === "api_keys" || key === "api_used" ? 25 : null, capped: key === "api_keys", lastUsedAt: key === "api_keys" ? now - 3 * 86_400_000 : null }));
    const groups = buildOrgGroups(rows, now);
    const integ = groups.find((g) => g.group === "integrations")!;
    const keys = integ.features.find((f) => f.key === "api_keys")!;
    expect(keys.volumeText).toBe("25+ chaves");
    expect(keys.lastUsed).toBe("último uso há 3 dias");
    expect(integ.features.find((f) => f.key === "api_used")!.volumeText).toBeNull();
    expect(integ.inUseCount).toBe(1);
    expect(featureLabel("tasks")).toBe("Tarefas e lembretes");
  });
});
