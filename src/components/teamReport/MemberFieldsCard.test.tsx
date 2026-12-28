import { useState } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toCsv } from "@/lib/csv";
import { memberFields, NOW, person } from "@/test/teamFixture";
import { renderWithRouter } from "@/test/render";
import { resolveLabels } from "../../../convex/lib/orgLabels";
import { memberFieldRows } from "./csvRows";
import { MemberFieldsCard, type MemberFieldsCardProps } from "./MemberFieldsCard";

const labels = resolveLabels({});
const ana = person("Ana Lima");
const names = { imovel: "Tipo de imóvel", pagto: "Forma de pagamento" };
const data = memberFields(
  { imovel: { "opt:Casa": 11, "opt:Apartamento": 17, other: 3, empty: 10 }, pagto: { "opt:À vista": 1, empty: 40 } },
  {},
  names
);

function show(over: Partial<MemberFieldsCardProps> = {}) {
  const spies = { onChoose: vi.fn(), onRetry: vi.fn() };
  const view = renderWithRouter(
    <MemberFieldsCard data={data} status="ready" chosen={null} {...spies} {...over} memberKey={ana.key} labels={labels} linkState={{ noFirstReplyMeasured: true }} />
  );
  return { ...view, ...spies };
}
const linksOf = (name: string) => within(screen.getByRole("heading", { name }).parentElement!).getAllByRole("link");

describe("cartão Pelos seus campos", () => {
  it("cada campo com as opções da maior para a menor, o resto no fim, e cada número abre a lista dele", () => {
    show();
    expect(screen.getByRole("heading", { name: "Pelos seus campos" })).toBeInTheDocument();
    expect(screen.getByText("Em atendimento agora, pelos campos mais preenchidos.")).toBeInTheDocument();
    const links = linksOf("Tipo de imóvel");
    expect(links.map((l) => l.textContent)).toEqual(["Apartamento17", "Casa11", "Não preenchido10", "Outros valores3"]);
    const params = (el: HTMLElement) => Object.fromEntries(new URLSearchParams(el.getAttribute("href")!.split("?")[1]));
    expect(links[1].getAttribute("href")).toMatch(`/app/equipe/${ana.key}/lista?`);
    expect(params(links[1])).toEqual({ balde: "field", campo: "imovel", opcao: "opt:Casa", em: String(NOW) });
    expect(params(links[2])).toMatchObject({ opcao: "empty" });
    for (const link of links) expect(link).toHaveClass("min-h-11");
  });

  it("diz quanto falta preencher: porcentagem só com base de 20; com corte, nada", () => {
    const { unmount } = show();
    expect(screen.getByText("24% sem preencher")).toBeInTheDocument();
    unmount();
    const small = show({ data: memberFields({ imovel: { "opt:Casa": 9, empty: 3 } }) });
    expect(screen.getByText("3 de 12 sem preencher")).toBeInTheDocument();
    small.unmount();
    show({ data: { ...data, truncated: true } });
    expect(screen.queryByText(/sem preencher/)).not.toBeInTheDocument();
    expect(screen.getByText(/os números contam só uma parte/)).toBeInTheDocument();
  });

  it("conta sem campo de seleção, ou ainda carregando: sem cartão", () => {
    for (const over of [{ data: memberFields({}) }, { data: undefined, status: "loading" as const }]) {
      const { container, unmount } = show(over);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it("erro não vira zero: diz que não carregou e deixa tentar de novo", () => {
    const { onRetry, container } = show({ data: undefined, status: "error" });
    expect(container.textContent).not.toMatch(/\d|Nada em atendimento/);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("ninguém em atendimento e ninguém preencheu são frases diferentes", () => {
    const { unmount } = show({ data: memberFields({ imovel: {} }) });
    expect(screen.getByText("Nada em atendimento agora.")).toBeInTheDocument();
    unmount();
    show({ data: memberFields({ imovel: { empty: 4 }, pagto: { empty: 4 } }) });
    expect(screen.getByText("Nenhum campo de seleção foi preenchido aqui ainda.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Escolher campos" })).toBeInTheDocument();
  });

  it("mais de 7 opções: as menores ficam atrás do botão e saem na impressão", () => {
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`opt:Bairro ${i + 1}`, 20 - i]));
    show({ data: memberFields({ bairro: { ...many, empty: 1 } }) });
    const last = screen.getByText("Bairro 9").closest("li")!;
    expect(last).toHaveClass("hidden", "print:block");
    expect(screen.getByText("Não preenchido").closest("li")).not.toHaveClass("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Mostrar mais 3 opções" }));
    expect(last).not.toHaveClass("hidden");
  });

  it("escolher: até 4, e desmarcar tudo volta aos mais preenchidos", () => {
    const five = memberFields({ a: { "opt:X": 5 }, b: { "opt:X": 5 }, c: { "opt:X": 5 }, d: { "opt:X": 5 }, e: { empty: 5 } });
    function Page() {
      const [chosen, setChosen] = useState<string[] | null>(null);
      return (
        <MemberFieldsCard data={five} status="ready" chosen={chosen} onChoose={(k) => setChosen(k.length > 0 ? k : null)} onRetry={() => {}}
          memberKey={ana.key} labels={labels} linkState={{ noFirstReplyMeasured: true }} />
      );
    }
    renderWithRouter(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Escolher campos" }));
    const dialog = within(screen.getByRole("dialog", { name: "Escolher campos" }));
    expect(dialog.getByRole("checkbox", { name: "e" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("checkbox", { name: "a" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "e" }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["b", "c", "d", "e"]);
    expect(screen.getByText("Em atendimento agora, pelos campos que você escolheu.")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Voltar aos mais preenchidos" }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["a", "b", "c", "d"]);
  });

  it("um campo só: sem botão de escolher", () => {
    show({ data: memberFields({ imovel: { "opt:Casa": 1 } }) });
    expect(screen.queryByRole("button", { name: "Escolher campos" })).not.toBeInTheDocument();
  });
});

describe("planilha", () => {
  it("leva os campos da tela com todas as opções", () => {
    expect(toCsv(memberFieldRows({ data, chosen: ["imovel"], labels }), "pt-BR").split("\r\n").filter(Boolean)).toEqual([
      expect.stringContaining("Tipo de imóvel;Em atendimento"),
      "Apartamento;17",
      "Casa;11",
      "Não preenchido;10",
      "Outros valores;3",
    ]);
    expect(memberFieldRows({ data: memberFields({}), chosen: null, labels })).toEqual([]);
  });
});
