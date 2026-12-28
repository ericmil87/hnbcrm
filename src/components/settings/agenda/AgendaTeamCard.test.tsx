import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { AgendaTeamView, type AgendaTeamMember } from "./AgendaTeamCard";

const members: AgendaTeamMember[] = [
  { _id: "m1", name: "Ana", level: "manage", canApprove: true, seesInbox: true },
  { _id: "m2", name: "Davi", level: "edit", canApprove: true, seesInbox: false },
  { _id: "m3", name: "Lia", level: "none", canApprove: false, seesInbox: true },
];
const setup = (chosen: string[] | null, dirty = true) => {
  const h = { onChange: vi.fn(), onSave: vi.fn() };
  renderWithRouter(<AgendaTeamView members={members} chosen={chosen} dirty={dirty} saving={false} {...h} />);
  return h;
};

describe("AgendaTeamView", () => {
  it("mostra o nível de cada pessoa e quem também vê conversas (só entre quem usa a Agenda)", () => {
    setup(null, false);
    expect(screen.getByText("Marca e aprova horários")).toBeInTheDocument();
    expect(screen.getByText("Sem acesso à Agenda")).toBeInTheDocument();
    expect(screen.getAllByText("Também vê as conversas dos clientes")).toHaveLength(1);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salvar quem recebe" })).toBeNull();
  });
  it("desligar 'todos' começa com quem pode aprovar; dá para tirar alguém", () => {
    const h = setup(null);
    fireEvent.click(screen.getByRole("switch"));
    expect(h.onChange).toHaveBeenCalledWith(["m1", "m2"]);
  });
  it("só quem aprova aparece na escolha; ninguém escolhido não salva", () => {
    const h = setup(["m2"]);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByRole("checkbox", { name: "Davi" }));
    expect(h.onChange).toHaveBeenCalledWith([]);
  });
  it("lista vazia avisa e trava o Salvar", () => {
    setup([]);
    expect(screen.getByRole("alert")).toHaveTextContent("Escolha ao menos uma pessoa.");
    expect(screen.getByRole("button", { name: "Salvar quem recebe" })).toBeDisabled();
  });
});
