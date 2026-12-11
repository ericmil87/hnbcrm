import { beforeEach, describe, expect, it, vi } from "vitest";

const track = vi.fn();
vi.mock("./index", () => ({ track: (...a: unknown[]) => track(...a) }));

import { trackAfter } from "./after";

beforeEach(() => track.mockClear());

describe("trackAfter", () => {
  it("fires on success only", async () => {
    trackAfter(Promise.resolve(1), "task_created");
    trackAfter(Promise.reject(new Error("x")), "task_completed");
    await new Promise((r) => setTimeout(r, 0));
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("task_created");
  });
});
