import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const track = vi.hoisted(() => vi.fn());
vi.mock("./index", () => ({ track }));

import { useTrackOnce } from "./after";

beforeEach(() => track.mockClear());

describe("useTrackOnce", () => {
  it("fires once while active, again only after a key change or after deactivating", () => {
    const { rerender } = renderHook(({ active, key }) => useTrackOnce(active, key, "upgrade_wall_shown", { feature: "channels" }), {
      initialProps: { active: false, key: "a" },
    });
    expect(track).not.toHaveBeenCalled();
    rerender({ active: true, key: "a" });
    rerender({ active: true, key: "a" });
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("upgrade_wall_shown", { feature: "channels" });
    rerender({ active: true, key: "b" });
    expect(track).toHaveBeenCalledTimes(2);
    rerender({ active: false, key: "b" });
    rerender({ active: true, key: "b" });
    expect(track).toHaveBeenCalledTimes(3);
  });
});
