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
