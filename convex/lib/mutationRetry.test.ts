// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import { ConvexError } from "convex/values";
import { MAX_ATTEMPTS, isRetryableError, runWithRetry } from "./mutationRetry";

afterEach(() => vi.unstubAllEnvs());

const occ = () => new Error("Documents read from or written to the table changed while this mutation was being run");

describe("runWithRetry", () => {
  test("sucesso na 1ª tentativa: sem espera", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const sleep = vi.fn();
    await expect(runWithRetry(fn, { sleep })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("falha 2x e sucesso na 3ª: esperas dentro das faixas", async () => {
    const fn = vi.fn().mockRejectedValueOnce(occ()).mockRejectedValueOnce(occ()).mockResolvedValue("ok");
    const sleeps: number[] = [];
    const onRetry = vi.fn();
    const out = await runWithRetry(fn, { sleep: async (ms) => void sleeps.push(ms), random: () => 0.5, onRetry });
    expect(out).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([200, 425]);
    expect(onRetry.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });

  test("faixas extremas: soma das esperas <= ~2 s", async () => {
    const run = async (random: number) => {
      const sleeps: number[] = [];
      await runWithRetry(() => Promise.reject(occ()), { sleep: async (ms) => void sleeps.push(ms), random: () => random }).catch(
        () => {}
      );
      return sleeps;
    };
    expect(await run(0)).toEqual([100, 250, 500]);
    const high = await run(0.999999);
    expect(high).toEqual([300, 600, 1000]);
    expect(high.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2000);
  });

  test("ConvexError não repete", async () => {
    const err = new ConvexError("regra de negócio");
    const fn = vi.fn().mockRejectedValue(err);
    const sleep = vi.fn();
    await expect(runWithRetry(fn, { sleep })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("detecta ConvexError também por nome/símbolo (outra cópia do pacote)", () => {
    expect(isRetryableError({ name: "ConvexError" })).toBe(false);
    expect(isRetryableError({ [Symbol.for("ConvexError")]: true })).toBe(false);
    expect(isRetryableError(new Error("x"))).toBe(true);
    expect(isRetryableError("string")).toBe(true);
  });

  test("esgota 4 tentativas e relança o ÚLTIMO erro", async () => {
    const errors = [1, 2, 3, 4].map((n) => new Error(`falha ${n}`));
    const fn = vi.fn();
    errors.forEach((e) => fn.mockRejectedValueOnce(e));
    await expect(runWithRetry(fn, { sleep: async () => {}, random: () => 0 })).rejects.toBe(errors[3]);
    expect(fn).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(MAX_ATTEMPTS).toBe(4);
  });

  test("INGEST_RETRY=off: uma tentativa só", async () => {
    vi.stubEnv("INGEST_RETRY", "off");
    const err = occ();
    const fn = vi.fn().mockRejectedValue(err);
    await expect(runWithRetry(fn, { sleep: async () => {} })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("INGEST_RETRY com outro valor mantém o retry ligado", async () => {
    vi.stubEnv("INGEST_RETRY", "on");
    const fn = vi.fn().mockRejectedValueOnce(occ()).mockResolvedValue(1);
    await expect(runWithRetry(fn, { sleep: async () => {} })).resolves.toBe(1);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
