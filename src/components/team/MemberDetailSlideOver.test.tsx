import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../convex/_generated/dataModel";
import { MemberDetailSlideOver } from "./MemberDetailSlideOver";

vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useQueries: () => ({ access: undefined }),
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));

type Member = NonNullable<Parameters<typeof MemberDetailSlideOver>[0]["member"]>;
/** O que o servidor manda a quem não tem `team:view` (`convex/lib/memberView.ts`). */
const colleague: Member = {
  _id: "m1" as Id<"teamMembers">, name: "Bia Souza", role: "agent", type: "human", status: "active", removed: false, pending: false, avatarUrl: null,
};
const open = (member: Member) =>
  renderWithRouter(
    <MemberDetailSlideOver open onClose={() => {}} member={member} organizationId={"o1" as Id<"organizations">} canManage={false} />,
  );

describe("folha do membro", () => {
  it("sem o cadastro: nome e papel, sem data inválida nem permissões presumidas", () => {
    open(colleague);
    expect(screen.getByText("Bia Souza")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Invalid Date|Criado em|Contatos/);
  });

  it("com o cadastro: e-mail, data e permissões, como antes", () => {
    open({ ...colleague, email: "bia@example.test", createdAt: new Date(2026, 4, 10, 12).getTime() });
    expect(screen.getByText("bia@example.test")).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/Criado em 10 de maio de 2026/);
    expect(document.body.textContent).toMatch(/Contatos/);
  });
});
