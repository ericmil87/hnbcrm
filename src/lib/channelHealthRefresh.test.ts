import { describe, expect, it } from "vitest";
import {
  canRefresh,
  deriveHealth,
  MIN_REFRESH_INTERVAL_MS,
  statsWindowStart,
} from "./channelHealthRefresh";

describe("statsWindowStart", () => {
  it("é agora menos 7 dias", () => {
    const now = 1_800_000_000_000;
    expect(statsWindowStart(now)).toBe(now - 7 * 24 * 60 * 60 * 1000);
  });
});

describe("canRefresh", () => {
  it("libera quando nunca buscou", () => {
    expect(canRefresh(null, 1000)).toBe(true);
  });
  it("bloqueia dentro do piso de 60 s", () => {
    expect(canRefresh(1000, 1000 + MIN_REFRESH_INTERVAL_MS - 1)).toBe(false);
  });
  it("libera exatamente no piso e depois", () => {
    expect(canRefresh(1000, 1000 + MIN_REFRESH_INTERVAL_MS)).toBe(true);
    expect(canRefresh(1000, 1000 + 5 * MIN_REFRESH_INTERVAL_MS)).toBe(true);
  });
});

describe("deriveHealth", () => {
  it("sem envios: taxas zero e sem alerta", () => {
    expect(deriveHealth({ sent: 0, delivered: 0, failed: 0 })).toEqual({
      failureRate: 0,
      deliveredRate: 0,
      highFailure: false,
    });
  });
  it("alerta com 10+ envios e falha acima de 10%", () => {
    expect(deriveHealth({ sent: 10, delivered: 8, failed: 2 }).highFailure).toBe(true);
  });
  it("sem alerta com menos de 10 envios, mesmo com 100% de falha", () => {
    expect(deriveHealth({ sent: 9, delivered: 0, failed: 9 }).highFailure).toBe(false);
  });
  it("sem alerta exatamente em 10% de falha", () => {
    expect(deriveHealth({ sent: 10, delivered: 9, failed: 1 }).highFailure).toBe(false);
  });
});
