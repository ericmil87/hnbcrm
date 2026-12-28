import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { OrgModules } from "@/hooks/useOrgModules";
import { ConversationRoutingBar } from "./ConversationRoutingBar";
import { LeadCentralSection } from "./LeadCentralSection";

const state = vi.hoisted(() => ({ hospitalityInbox: undefined as boolean | undefined, modules: {} as Record<string, boolean> }));

vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(ref as never)) {
      case "organizations:getUserOrganizations":
        return [{ _id: "org1", ...(state.hospitalityInbox === undefined ? {} : { hospitalityInbox: state.hospitalityInbox }) }];
      case "orgModules:getOrgModules":
        return state.modules;
      case "conversationRouting:getConversationRouting":
        return { contactKind: "lead", unit: null, department: null, assignee: null, outcome: null, attribution: null };
      default:
        return [];
    }
  },
}));

afterEach(cleanup);

const organizationId = "org1" as Id<"organizations">;
const modules = (extra: Partial<OrgModules> = {}) =>
  ({ central: true, units: false, departments: false, attribution: false, ...extra }) as OrgModules;

function show(hospitalityInbox: boolean | undefined, extra: Partial<OrgModules> = {}) {
  state.hospitalityInbox = hospitalityInbox;
  state.modules = modules(extra) as unknown as Record<string, boolean>;
  return render(
    <>
      <ConversationRoutingBar
        organizationId={organizationId}
        conversationId={"conv1" as Id<"conversations">}
        modules={modules(extra)}
        lead={{ _id: "lead1" as Id<"leads">, boardId: "board1" as Id<"boards"> }}
        canReply
        canEditLead
        teamMembers={[]}
      />
      <LeadCentralSection
        organizationId={organizationId}
        lead={{ customFields: { checkin: "2026-10-12", checkout: "2026-10-15" } }}
      />
    </>,
  );
}

describe("textos de hotel na conversa", () => {
  test("conta ligada pela op: sem selo, sem barra e sem modal", () => {
    const { container } = show(false);
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.queryByText("Check-in")).toBeNull();
  });

  test.each(["departments", "attribution"] as const)("%s ligado antes da op: tipo e desfecho continuam", (key) => {
    // Mesmo com o campo do servidor em falso: o módulo já basta.
    show(false, { [key]: true });
    expect(screen.getByLabelText("Tipo de contato")).toBeTruthy();
    fireEvent.click(screen.getByText("Convertido"));
    expect(screen.getByLabelText("Check-in")).toBeTruthy();
  });

  test.each([
    ["quem já usava", true],
    ["campo ausente (como hoje)", undefined],
  ])("%s: selo, barra e modal", (_, value) => {
    show(value);
    expect(screen.getByLabelText("Tipo de contato")).toBeTruthy();
    expect(screen.getAllByText("Lead de reserva").length).toBeGreaterThan(0);
    expect(screen.getByText(/Estadia/)).toBeTruthy();
    fireEvent.click(screen.getByText("Convertido"));
    expect(screen.getByLabelText("Check-in")).toBeTruthy();
    expect(screen.getByLabelText("Hóspedes")).toBeTruthy();
  });
});
