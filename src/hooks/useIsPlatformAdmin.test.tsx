import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ calls: [] as unknown[], answer: undefined as unknown }));
vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    h.calls.push(args);
    return args === "skip" ? undefined : h.answer;
  },
}));

import { showAdminEntry, usePlatformAdminAccess, useIsPlatformAdmin } from "./useIsPlatformAdmin";

beforeEach(() => {
  h.calls = [];
  h.answer = undefined;
});

describe("useIsPlatformAdmin", () => {
  it("is undefined while loading", () => {
    expect(renderHook(() => useIsPlatformAdmin()).result.current).toBeUndefined();
  });
  it("reflects platformAdmin.me", () => {
    h.answer = { isAdmin: true };
    expect(renderHook(() => useIsPlatformAdmin()).result.current).toBe(true);
    h.answer = { isAdmin: false };
    expect(renderHook(() => useIsPlatformAdmin()).result.current).toBe(false);
  });
  it("skips the query when disabled", () => {
    h.answer = { isAdmin: true };
    expect(renderHook(() => useIsPlatformAdmin(false)).result.current).toBeUndefined();
    expect(h.calls).toEqual(["skip"]);
  });
  it("treats a missing needsEmailVerification as false", () => {
    h.answer = { isAdmin: false };
    expect(renderHook(() => usePlatformAdminAccess()).result.current).toEqual({ isAdmin: false, needsEmailVerification: false });
  });
  it("shows the Administração entry for admins and for the owner pending confirmation only", () => {
    expect(showAdminEntry(undefined)).toBe(false);
    expect(showAdminEntry({ isAdmin: false, needsEmailVerification: false })).toBe(false);
    expect(showAdminEntry({ isAdmin: true, needsEmailVerification: false })).toBe(true);
    expect(showAdminEntry({ isAdmin: false, needsEmailVerification: true })).toBe(true);
  });
});
