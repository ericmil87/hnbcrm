import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useMarkTicketRead } from "./useMarkTicketRead";

describe("useMarkTicketRead", () => {
  it("marca como lido o chamado do autor com resposta não lida", () => {
    const mark = vi.fn().mockResolvedValue(null);
    renderHook(() => useMarkTicketRead({ _id: "t1", unreadByCustomer: 1, isMine: true }, mark));
    expect(mark).toHaveBeenCalledExactlyOnceWith("t1");
  });
  it("não chama sem não lidas, sem ser o autor ou sem chamado", () => {
    const mark = vi.fn().mockResolvedValue(null);
    renderHook(() => useMarkTicketRead({ _id: "t1", unreadByCustomer: 0, isMine: true }, mark));
    renderHook(() => useMarkTicketRead({ _id: "t2", unreadByCustomer: 3, isMine: false }, mark));
    renderHook(() => useMarkTicketRead(null, mark));
    expect(mark).not.toHaveBeenCalled();
  });
  it("não repete a chamada enquanto nada muda e marca de novo com resposta nova", () => {
    const mark = vi.fn().mockResolvedValue(null);
    const { rerender } = renderHook(({ n }) => useMarkTicketRead({ _id: "t1", unreadByCustomer: n, isMine: true }, mark), { initialProps: { n: 1 } });
    rerender({ n: 1 });
    expect(mark).toHaveBeenCalledTimes(1);
    rerender({ n: 0 });
    rerender({ n: 1 });
    expect(mark).toHaveBeenCalledTimes(1);
    rerender({ n: 2 });
    expect(mark).toHaveBeenCalledTimes(2);
  });
});
