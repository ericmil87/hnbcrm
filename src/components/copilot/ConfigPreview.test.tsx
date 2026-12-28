import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConfigPreview } from "./ConfigPreview";

const CONFIG = "updateAttendantKnowledge";
const lines = (n: number) => Array.from({ length: n }, (_, i) => `+ linha ${i + 1}`).join("\n");

describe("ConfigPreview: cartão de configuração", () => {
  it("destaca Antes/Depois em negrito", () => {
    render(<ConfigPreview tool="setAttendantMode" preview={"Modo\nAntes: rascunho\nDepois: autopilot"} />);
    expect(screen.getByText("Antes: rascunho")).toHaveClass("font-semibold", "text-text-primary");
    expect(screen.getByText("Depois: autopilot")).toHaveClass("font-semibold", "text-text-primary");
  });

  it("colore linhas de diff por prefixo", () => {
    render(<ConfigPreview tool={CONFIG} preview={"- velho\n+ novo"} />);
    expect(screen.getByText("- velho")).toHaveClass("text-semantic-error");
    expect(screen.getByText("+ novo")).toHaveClass("text-semantic-success");
  });

  it("troca total: contexto e contagem apagados, recuo preservado", () => {
    const preview = [
      'Atendente "Sofia": o que a IA sabe (conhecimento)',
      "Troca o texto inteiro.",
      "  Cancelamento:",
      "- multa de 10%",
      "(1 linha igual)",
      "(12 linhas iguais)",
      "  em 7 dias",
      "+ multa de 20%",
      "(também mudam espaços ou linhas em branco)",
    ].join("\n");
    const { container } = render(<ConfigPreview tool={CONFIG} preview={preview} />);
    const rows = Array.from(container.querySelectorAll("[data-kind]"));
    expect(rows.map((row) => [row.textContent, row.getAttribute("data-kind")])).toEqual([
      ['Atendente "Sofia": o que a IA sabe (conhecimento)', "plain"],
      ["Troca o texto inteiro.", "plain"],
      ["  Cancelamento:", "context"],
      ["- multa de 10%", "remove"],
      ["(1 linha igual)", "context"],
      ["(12 linhas iguais)", "context"],
      ["  em 7 dias", "context"],
      ["+ multa de 20%", "add"],
      ["(também mudam espaços ou linhas em branco)", "plain"],
    ]);
    // Dimmed with alpha: `text-muted` falls below 4.5:1 on the card in the dark theme.
    expect(rows[2]).toHaveClass("text-text-secondary/85");
    expect(rows[2].closest(".whitespace-pre-wrap")).not.toBeNull();
  });

  it("texto comum fica secundário e preserva quebras", () => {
    const { container } = render(<ConfigPreview tool={CONFIG} preview={"Alterar persona\n\nfim"} />);
    expect(screen.getByText("Alterar persona")).toHaveClass("text-text-secondary");
    expect(container.querySelectorAll("[data-kind]")).toHaveLength(3);
  });
});

describe("ConfigPreview: mensagem e texto simples", () => {
  const body = "Oi, Bia!\n\n- roupa leve\n+ água\nAntes: aqueça";

  it("o corpo da mensagem é literal, sem cor de diff", () => {
    const { container } = render(
      <ConfigPreview tool="sendCustomerReply" preview={`Enviar para Bia (whatsapp)\n\n${body}`} />
    );
    expect(container.querySelector("[data-kind]")).toBeNull();
    const block = screen.getByTestId("preview-body");
    expect(block.textContent).toBe(body);
    expect(block.querySelector(".whitespace-pre-wrap")).not.toBeNull();
    expect(screen.getByText("Enviar para Bia (whatsapp)")).toHaveClass("font-semibold");
  });

  it("sem linha em branco não há bloco de corpo", () => {
    render(<ConfigPreview tool="instructAttendant" preview={"Instruir a IA\n- resumo"} />);
    expect(screen.queryByTestId("preview-body")).not.toBeInTheDocument();
    expect(screen.getByText(/resumo/)).not.toHaveAttribute("data-kind");
  });

  it("ferramenta desconhecida é texto simples", () => {
    const { container } = render(<ConfigPreview tool="ferramentaNova" preview={"- algo"} />);
    expect(container.querySelector("[data-kind]")).toBeNull();
  });

  it("não interpreta HTML", () => {
    render(<ConfigPreview tool="deleteLead" preview={"<b>x</b>"} />);
    expect(screen.getByText("<b>x</b>")).toBeInTheDocument();
  });
});

describe("ConfigPreview: recolher", () => {
  afterEach(() => vi.restoreAllMocks());

  it("texto curto não mostra o botão", () => {
    render(<ConfigPreview tool={CONFIG} preview={lines(15)} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("texto de 40 linhas começa recolhido, expande e recolhe sem tirar linhas do DOM", () => {
    const { container } = render(<ConfigPreview tool={CONFIG} preview={lines(40)} />);
    const toggle = screen.getByRole("button", { name: "Ver tudo (mais 25 linhas)" });
    const region = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(region).toHaveClass("overflow-hidden");
    expect(container.querySelectorAll("[data-kind]")).toHaveLength(40);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleName("Ver menos");
    expect(region).toHaveClass("overflow-y-auto");
    expect(region).not.toHaveClass("overflow-hidden");
    expect(screen.getByText("+ linha 40")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("mensagem longa recolhe só o corpo; o destinatário fica fora", () => {
    const body = "x".repeat(6000);
    render(<ConfigPreview tool="sendGroupMessage" preview={`Publicar no grupo\n\n${body}`} />);
    const toggle = screen.getByRole("button", { name: /Ver tudo/ });
    const region = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(region.textContent).toBe(body);
    // The button is not part of what will be sent: it stays outside the box.
    expect(screen.getByTestId("preview-body")).toContainElement(region);
    expect(screen.getByTestId("preview-body")).not.toContainElement(toggle);
  });

  it("a região recolhível tem nome acessível", () => {
    render(<ConfigPreview tool={CONFIG} preview={lines(40)} />);
    const region = screen.getByRole("region", { name: "Texto da confirmação" });
    expect(screen.getByRole("button")).toHaveAttribute("aria-controls", region.id);
  });

  it("Ver menos volta o texto ao topo e mantém cartão e botão na tela", () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, options) {
      expect(options).toEqual({ block: "nearest" });
      scrolled.push(this);
    };
    render(
      <div data-copilot-card="">
        <ConfigPreview tool={CONFIG} preview={lines(40)} />
      </div>
    );
    const toggle = screen.getByRole("button");
    const region = screen.getByRole("region");
    fireEvent.click(toggle);
    region.scrollTop = 200;
    expect(scrolled).toEqual([]);

    fireEvent.click(toggle);
    expect(region.scrollTop).toBe(0);
    expect(scrolled).toEqual([region.closest("[data-copilot-card]"), toggle]);
    Element.prototype.scrollIntoView = original;
  });

  it("no navegador vale a altura medida: sem sobra, sem botão", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    render(<ConfigPreview tool={CONFIG} preview={lines(40)} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("no navegador a contagem vem da altura escondida", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(320);
    render(<ConfigPreview tool={CONFIG} preview={lines(16)} />);
    expect(screen.getByRole("button", { name: "Ver tudo (mais 1 linha)" })).toBeInTheDocument();
  });
});

describe("ConfigPreview: conferência de datas", () => {
  it("fica fora do trecho recolhido, mesmo em cartão longo", () => {
    const diff = Array.from({ length: 40 }, (_, i) => `+ linha ${i + 1}`).join("\n");
    render(
      <ConfigPreview
        tool="updateAttendantKnowledge"
        preview={`Conhecimento\n${diff}\n\nDatas no texto:\nsábado, 02/01/2027\nAtenção:\n02/01/2026 cai numa sexta`}
      />,
    );
    const dates = screen.getByTestId("preview-dates");
    expect(dates.textContent).toContain("02/01/2026 cai numa sexta");
    const region = screen.getByRole("region");
    expect(region.contains(dates)).toBe(false);
    expect(region.textContent).not.toContain("Atenção:");
  });

  it("cartão de mensagem não é dividido", () => {
    render(<ConfigPreview tool="sendCustomerReply" preview={"Responder\n\nOi\n\nAtenção:\nx"} />);
    expect(screen.queryByTestId("preview-dates")).toBeNull();
  });
});
