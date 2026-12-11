import { describe, expect, it } from "vitest";
import {
  normalizePresenceArea,
  PRESENCE_AREA_MAX_LEN,
  PRESENCE_AREAS,
  PRESENCE_MIN_WRITE_GAP_MS,
  PRESENCE_WRITE_EVERY_MS,
  shouldWritePresence,
} from "./platformPresence";

describe("normalizePresenceArea", () => {
  it("aceita só a allowlist", () => {
    expect(normalizePresenceArea("entrada")).toBe("entrada");
    expect(normalizePresenceArea("configuracoes")).toBe("configuracoes");
    expect(normalizePresenceArea("/app/entrada?conversation=abc")).toBeNull();
    expect(normalizePresenceArea("Entrada")).toBeNull();
    expect(normalizePresenceArea("")).toBeNull();
    expect(normalizePresenceArea("x".repeat(PRESENCE_AREA_MAX_LEN + 1))).toBeNull();
  });

  it("toda área da lista cabe no teto e é só [a-z-]", () => {
    for (const a of PRESENCE_AREAS) {
      expect(a.length).toBeLessThanOrEqual(PRESENCE_AREA_MAX_LEN);
      expect(a).toMatch(/^[a-z-]+$/);
    }
  });
});

describe("shouldWritePresence", () => {
  const base = { lastSeenAt: 1_000_000, area: "entrada", organizationId: "org1" };
  it("1º sinal grava; dentro de 45 s na mesma área/org não", () => {
    expect(shouldWritePresence(null, { area: "entrada" }, 0)).toBe(true);
    expect(shouldWritePresence(base, { area: "entrada", organizationId: "org1" }, base.lastSeenAt + PRESENCE_WRITE_EVERY_MS - 1)).toBe(false);
    expect(shouldWritePresence(base, { area: "entrada", organizationId: "org1" }, base.lastSeenAt + PRESENCE_WRITE_EVERY_MS)).toBe(true);
  });

  it("mudar de área ou de org grava, mas só depois do piso de 10 s", () => {
    const after = base.lastSeenAt + PRESENCE_MIN_WRITE_GAP_MS;
    expect(shouldWritePresence(base, { area: "pipeline", organizationId: "org1" }, after)).toBe(true);
    expect(shouldWritePresence(base, { area: "entrada", organizationId: "org2" }, after)).toBe(true);
    expect(shouldWritePresence(base, { area: "entrada" }, after)).toBe(true);
    expect(shouldWritePresence(base, { area: "pipeline", organizationId: "org1" }, after - 1)).toBe(false);
    expect(shouldWritePresence(base, { area: "entrada", organizationId: "org2" }, base.lastSeenAt + 1)).toBe(false);
  });

  it("áreas alternando a cada 2 s gravam no máximo 1x a cada 10 s", () => {
    let row = { ...base };
    let writes = 0;
    for (let i = 1; i <= 30; i++) {
      const now = base.lastSeenAt + i * 2_000;
      const next = { area: i % 2 ? "pipeline" : "entrada", organizationId: "org1" };
      if (shouldWritePresence(row, next, now)) {
        writes++;
        row = { ...next, lastSeenAt: now };
      }
    }
    expect(writes).toBe(6); // 60 s / 10 s
  });
});
