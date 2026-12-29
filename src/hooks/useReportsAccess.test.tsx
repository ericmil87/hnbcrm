// Backend sem `reports.getAccess`: Funil e painel do lead continuam de pé (Configurações: Settings.access.test).
import { describe, expect, it, vi } from "vitest";
import { renderHook, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "../../convex/_generated/dataModel";
import { LeadOwnerStageBlock } from "@/components/leads/detail/LeadOwnerStageBlock";
import { FunnelDialogs } from "@/components/funnel/FunnelDialogs";
import { renderWithRouter } from "@/test/render";
import { useReportsAccess } from "./useReportsAccess";

const convex = vi.hoisted(() => ({ result: undefined as unknown, asked: [] as string[] }));
vi.mock("convex/react", () => ({
  useQueries: (queries: Record<string, unknown>) => {
    if (!("access" in queries)) return {};
    convex.asked.push("access");
    return { access: convex.result };
  },
  // Como o cliente real: `useQuery` de uma função que não existe lança no render.
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    if (getFunctionName(ref) === "reports:getAccess") throw new Error("Could not find public function");
    return undefined;
  },
  useMutation: () => async () => null,
}));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true }) }));

const org = "org1" as Id<"organizations">;
const failure = new Error("Could not find public function");

describe("useReportsAccess", () => {
  it("erro = null (desligado), carregando = undefined, sem conta não assina", () => {
    const read = (result: unknown, organizationId: Id<"organizations"> | null = org) => {
      convex.result = result;
      return renderHook(() => useReportsAccess(organizationId)).result.current;
    };
    expect(read(failure)).toBeNull();
    expect(read(undefined)).toBeUndefined();
    expect(read({ enabled: true })).toEqual({ enabled: true });
    expect(read({ enabled: true }, null)).toBeUndefined();
  });

  it("o painel do lead e os diálogos do Funil renderizam com a consulta em erro", () => {
    convex.result = failure;
    convex.asked = [];
    renderWithRouter(
      <>
        <LeadOwnerStageBlock
          leadId={"lead1" as Id<"leads">}
          organizationId={org}
          lead={{ value: 0 } as never}
        />
        <FunnelDialogs
          organizationId={org}
          selectedBoardId={null}
          selectedBoard={undefined}
          dialog={null}
          onCloseDialog={() => {}}
          onBoardArchived={() => {}}
          onBoardDeleted={() => {}}
          selectedLeadIds={new Set()}
          onBulkDeleted={() => {}}
          pendingBulk={null}
          onClearPendingBulk={() => {}}
          bulkLoss={null}
          pendingClose={null}
          onClearPendingClose={() => {}}
        />
      </>
    );
    expect(screen.getByText("Funil e etapa")).toBeInTheDocument();
    expect(convex.asked.length).toBeGreaterThanOrEqual(2);
  });
});
