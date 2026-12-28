import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithRouter } from "@/test/render";
import { MemberReportLink, TeamNumbersLink, type MemberReportLinkProps } from "./MemberReportLink";

type Access = NonNullable<MemberReportLinkProps["access"]>;
const manager = { enabled: true, canSeeTeam: true, memberId: "me" as Access["memberId"] };
const human = { _id: "m1", type: "human" };
const link = (access: MemberReportLinkProps["access"], member = human) => {
  const { unmount } = renderWithRouter(<MemberReportLink access={access} member={member} />);
  const href = screen.queryByRole("link", { name: "Ver atendimento" })?.getAttribute("href") ?? null;
  unmount();
  return href;
};

describe("Ver atendimento", () => {
  it("abre a ficha para a gestão e para a própria pessoa", () => {
    expect(link(manager)).toBe("/app/equipe/m1");
    expect(link({ ...manager, canSeeTeam: false, memberId: "m1" as Access["memberId"] })).toBe("/app/equipe/m1");
  });

  it("some com os relatórios desligados, carregando, na IA e na folha de outra pessoa", () => {
    expect(link({ ...manager, enabled: false })).toBeNull();
    expect(link(undefined)).toBeNull();
    expect(link(manager, { _id: "ia", type: "ai" })).toBeNull();
    expect(link({ ...manager, canSeeTeam: false })).toBeNull();
  });
});

describe("Ver números da equipe", () => {
  it("só para quem vê a equipe, com os relatórios ligados na conta", () => {
    const href = (access: MemberReportLinkProps["access"]) => {
      const { unmount } = renderWithRouter(<TeamNumbersLink access={access} />);
      const found = screen.queryByRole("link", { name: "Ver números da equipe" })?.getAttribute("href") ?? null;
      unmount();
      return found;
    };
    expect(href(manager)).toBe("/app/equipe/agora");
    expect(href({ ...manager, enabled: false })).toBeNull();
    expect(href({ ...manager, canSeeTeam: false })).toBeNull();
    expect(href(null)).toBeNull();
  });
});
