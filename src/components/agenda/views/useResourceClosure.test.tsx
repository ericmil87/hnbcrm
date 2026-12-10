import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";

const { mutations } = vi.hoisted(() => ({ mutations: {} as Record<string, ReturnType<typeof vi.fn>> }));
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: (ref: never) => (mutations[getFunctionName(ref)] ??= vi.fn().mockResolvedValue(null)),
}));

import { useClosureApi } from "./useResourceClosure";

describe("useClosureApi.resolve", () => {
  it("repassa notifyCustomer:false só quando pedido", async () => {
    const { result } = renderHook(() => useClosureApi("org1" as never));
    const mut = mutations["schedulingExceptions:resolveConflict"];
    await result.current.resolve("cf1", { type: "cancel" }, { notifyCustomer: false });
    expect(mut.mock.calls[0][0]).toEqual({ organizationId: "org1", conflictId: "cf1", action: { type: "cancel" }, notifyCustomer: false });
    await result.current.resolve("cf1", { type: "cancel" });
    expect(mut.mock.calls[1][0]).not.toHaveProperty("notifyCustomer");
    await result.current.resolve("cf1", { type: "cancel" }, {});
    expect(mut.mock.calls[2][0]).not.toHaveProperty("notifyCustomer");
  });
});
