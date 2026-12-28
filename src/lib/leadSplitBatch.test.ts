import { getFunctionName, type FunctionArgs, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import type { CardQueryClient } from "@/components/cards/CardDataProvider";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { loadLeadSplit, SPLIT_BATCH_MAX } from "./leadSplitBatch";

type SplitArgs = FunctionArgs<typeof api.reports.getLeadSplit>;
type Call = { name: string; args: Record<string, unknown> };

const ORG = "org1" as Id<"organizations">;
const base = { organizationId: ORG, fromDay: "2026-12-09", toDay: "2026-12-15", now: 1000 };
const split = (extra: Partial<SplitArgs> & Pick<SplitArgs, "metric" | "splitBy">): SplitArgs => ({ ...base, ...extra });
/** O que o servidor de mentira devolve em cada recorte: o próprio pedido, para conferir quem recebeu o quê. */
const echo = (args: Record<string, unknown>) => ({ echo: `${args.metric}/${args.splitBy}/${args.fromDay}/${args.asOf ?? "-"}` });

function fakeClient(batch: (args: { requests: Record<string, unknown>[] } & Record<string, unknown>) => unknown = ({ requests }) => requests.map((r) => ({ ok: true, data: echo(r) }))) {
  const calls: Call[] = [];
  const client = {
    query: async (ref: FunctionReference<"query">, args: Record<string, unknown>) => {
      const name = getFunctionName(ref);
      calls.push({ name, args });
      if (name === "reports:getLeadSplit") return echo(args);
      const answer = batch(args as never);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as CardQueryClient;
  return { client, calls };
}

describe("loadLeadSplit", () => {
  it("os recortes da mesma leitura pedidos juntos viajam num lote só, e cada um recebe o seu", async () => {
    const { client, calls } = fakeClient();
    const results = await Promise.all([
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day" })),
      loadLeadSplit(client, split({ metric: "sales_conversion", splitBy: "total" })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "total", asOf: 500 })),
    ]);
    expect(results).toEqual([{ echo: "new_leads/day/2026-12-09/-" }, { echo: "sales_conversion/total/2026-12-09/-" }, { echo: "new_leads/total/2026-12-09/500" }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      name: "reports:getLeadSplits",
      args: {
        organizationId: ORG,
        now: 1000,
        requests: [
          { fromDay: "2026-12-09", toDay: "2026-12-15", metric: "new_leads", splitBy: "day" },
          { fromDay: "2026-12-09", toDay: "2026-12-15", metric: "sales_conversion", splitBy: "total" },
          { fromDay: "2026-12-09", toDay: "2026-12-15", metric: "new_leads", splitBy: "total", asOf: 500 },
        ],
      },
    });
  });

  it("um lote = uma leitura de leads: criados, fechados, contadores e cada período vão em lotes separados", async () => {
    const { client, calls } = fakeClient();
    const before = { fromDay: "2026-12-02", toDay: "2026-12-08", asOf: 500 };
    await Promise.all([
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day" })),
      loadLeadSplit(client, split({ metric: "sales", splitBy: "day" })),
      loadLeadSplit(client, split({ metric: "sales_conversion", splitBy: "total" })),
      loadLeadSplit(client, split({ metric: "sales_value", splitBy: "member" })),
      loadLeadSplit(client, split({ metric: "lost_leads", splitBy: "total" })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "total", ...before })),
      loadLeadSplit(client, split({ metric: "sales_conversion", splitBy: "total", ...before })),
      loadLeadSplit(client, split({ metric: "inbound_messages", splitBy: "day" })),
      loadLeadSplit(client, split({ metric: "response_time", splitBy: "total" })),
    ]);
    const batches = calls.map((c) => [c.name, (c.args.requests as { metric: string; fromDay: string }[]).map((r) => `${r.metric}@${r.fromDay.slice(8)}`)]);
    expect(batches).toEqual([
      ["reports:getLeadSplits", ["new_leads@09", "sales_conversion@09"]],
      ["reports:getLeadSplits", ["sales@09", "sales_value@09", "lost_leads@09"]],
      ["reports:getLeadSplits", ["new_leads@02", "sales_conversion@02"]],
      ["reports:getLeadSplits", ["inbound_messages@09", "response_time@09"]],
    ]);
  });

  it("filtros, conta ou instante diferentes não se misturam", async () => {
    const { client, calls } = fakeClient();
    const board = "b1" as Id<"boards">;
    await Promise.all([
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day" })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "member" })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day", boardId: board })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "total", boardId: board })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day", now: 2000 })),
    ]);
    const batches = calls.filter((c) => c.name === "reports:getLeadSplits").map((c) => [c.args.boardId, (c.args.requests as { splitBy: string }[]).map((r) => r.splitBy)]);
    expect(batches).toEqual([
      [undefined, ["day", "member"]],
      [board, ["day", "total"]],
    ]);
    // O pedido sozinho no grupo dele vai pela consulta de sempre.
    expect(calls.filter((c) => c.name === "reports:getLeadSplit").map((c) => c.args.now)).toEqual([2000]);
  });

  it("pedidos de instantes diferentes saem em lotes diferentes", async () => {
    const { client, calls } = fakeClient();
    const first = Promise.all([loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day" })), loadLeadSplit(client, split({ metric: "sales", splitBy: "day" }))]);
    await first;
    await Promise.all([loadLeadSplit(client, split({ metric: "lost_leads", splitBy: "day" })), loadLeadSplit(client, split({ metric: "sales_value", splitBy: "day" }))]);
    expect(calls.map((c) => (c.args.requests as unknown[]).length)).toEqual([2, 2]);
  });

  it("a recusa de um recorte chega só a ele, como a da consulta individual", async () => {
    const { client } = fakeClient(({ requests }) =>
      requests.map((r) => (r.splitBy === "member" ? { ok: false, error: "Você só pode ver a sua própria ficha." } : { ok: true, data: echo(r) })),
    );
    const [day, member] = await Promise.allSettled([
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day" })),
      loadLeadSplit(client, split({ metric: "new_leads", splitBy: "member" })),
    ]);
    expect(day).toMatchObject({ status: "fulfilled" });
    expect(member.status).toBe("rejected");
    const reason = (member as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(ConvexError);
    expect((reason as ConvexError<string>).data).toBe("Você só pode ver a sua própria ficha.");
  });

  it("a recusa do lote inteiro chega a todos; servidor sem o lote cai na consulta de sempre", async () => {
    const refused = fakeClient(() => new ConvexError("Você não tem acesso aos relatórios."));
    const both = await Promise.allSettled([
      loadLeadSplit(refused.client, split({ metric: "new_leads", splitBy: "day" })),
      loadLeadSplit(refused.client, split({ metric: "sales", splitBy: "day" })),
    ]);
    expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(refused.calls).toHaveLength(1);

    const old = fakeClient(() => new Error("[CONVEX Q(reports:getLeadSplits)] Could not find public function for 'reports:getLeadSplits'."));
    const results = await Promise.all([
      loadLeadSplit(old.client, split({ metric: "new_leads", splitBy: "day" })),
      loadLeadSplit(old.client, split({ metric: "sales", splitBy: "day" })),
    ]);
    expect(results).toEqual([{ echo: "new_leads/day/2026-12-09/-" }, { echo: "sales/day/2026-12-09/-" }]);
    expect(old.calls.map((c) => c.name)).toEqual(["reports:getLeadSplits", "reports:getLeadSplit", "reports:getLeadSplit"]);
  });

  it("mais recortes que o teto do servidor: mais de um lote", async () => {
    const { client, calls } = fakeClient();
    const days = Array.from({ length: SPLIT_BATCH_MAX + 3 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
    const results = await Promise.all(days.map((toDay) => loadLeadSplit(client, split({ metric: "new_leads", splitBy: "day", fromDay: "2026-11-01", toDay }))));
    expect(results).toHaveLength(SPLIT_BATCH_MAX + 3);
    expect(calls.map((c) => (c.args.requests as unknown[]).length)).toEqual([SPLIT_BATCH_MAX, 3]);
  });
});
