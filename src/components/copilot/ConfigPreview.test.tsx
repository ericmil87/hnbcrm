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
    expect(screen.getByText("- velho")).toHaveClass("text-danger-hover");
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
    expect(screen.getByText("fim")).toHaveClass("text-text-secondary");
    expect(container.querySelectorAll("[data-kind]")).toHaveLength(3);
  });
});

describe("ConfigPreview: mensagem e texto simples", () => {
  const body = "Oi, Bia!\n\n- roupa leve\n+ água\nAntes: aqueça";

  it("o corpo da mensagem é literal, sem cor de diff", () => {
    const { container } = render(
      <ConfigPreview tool="sendCustomerReply" preview={`Enviar para Bia (WhatsApp)\n\n${body}`} />
    );
    expect(container.querySelector("[data-kind]")).toBeNull();
    const block = screen.getByTestId("preview-body");
    expect(block.textContent).toBe(body);
    expect(block.querySelector(".whitespace-pre-wrap")).not.toBeNull();
    expect(screen.getByText("Enviar para Bia (WhatsApp)")).toHaveClass("font-semibold");
  });

  it.each([
    ["deleteLead", 'Excluir permanentemente o lead "Luz"'],
    ["cancelCampaign", "Cancelar a campanha «Volta às aulas»"],
    ["bookAppointment", "Marcar Marta: Ensaio em sex, 01/01/2027 às 10:00"],
    [CONFIG, 'Atendente "Aurora": o que a IA sabe (conhecimento)'],
  ])("%s: a primeira linha é o título em negrito, o resto não", (tool, title) => {
    render(<ConfigPreview tool={tool} preview={`${title}\nUm detalhe.`} />);
    expect(screen.getByText(title)).toHaveClass("font-semibold", "text-text-primary");
    expect(screen.getByText("Um detalhe.")).not.toHaveClass("font-semibold");
  });

  it("só a primeira linha do cabeçalho fica em negrito", () => {
    render(
      <ConfigPreview tool="moveLeadsBatch" preview={"Mover 2 leads para «Ganho»\nFecha 2 leads como ganhos.\nMotivo: x\n\n1. Marta\n2. Luz"} />
    );
    expect(screen.getByText("Mover 2 leads para «Ganho»")).toHaveClass("font-semibold");
    const details = screen.getByText(/Fecha 2 leads como ganhos/);
    expect(details).toHaveTextContent("Motivo: x");
    expect(details.closest(".font-semibold")).toBeNull();
    expect(details).toHaveClass("text-text-secondary");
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
    const toggle = screen.getByRole("button", { name: "Ver tudo (40 linhas)" });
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
    expect(screen.getByRole("button", { name: "Ver tudo (16 linhas)" })).toBeInTheDocument();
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
    const dates = screen.getByTestId("preview-attention");
    expect(dates.textContent).toContain("02/01/2026 cai numa sexta");
    const region = screen.getByRole("region");
    expect(region.contains(dates)).toBe(false);
    expect(region.textContent).not.toContain("Atenção:");
  });

  it("cartão de mensagem não é dividido", () => {
    render(<ConfigPreview tool="sendCustomerReply" preview={"Responder\n\nOi\n\nAtenção:\nx"} />);
    expect(screen.queryByTestId("preview-attention")).toBeNull();
  });
});

describe("ConfigPreview: aviso de quem pediu para não receber", () => {
  // Same text as `OPT_OUT_WARNING` (the real constant is checked in `copilotPreview.test.ts`).
  const WARNING = "Atenção: este contato pediu para não receber mensagens. Só confirme se quiser falar com ele mesmo assim.";

  it.each(["sendCustomerReply", "instructAttendant"])("%s: bloco de atenção, fora do recolhimento", (tool) => {
    render(<ConfigPreview tool={tool} preview={`Enviar para Marta (WhatsApp)\n${WARNING}\n\n${"x".repeat(3000)}`} />);
    const block = screen.getByTestId("preview-attention");
    expect(block).toHaveTextContent(WARNING);
    expect(screen.getAllByText(WARNING)).toHaveLength(1);
    expect(screen.getByRole("region")).not.toContainElement(block);
    // Read before the message itself.
    expect(block.compareDocumentPosition(screen.getByTestId("preview-body"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("a mesma frase dentro da mensagem continua sendo só mensagem", () => {
    render(<ConfigPreview tool="sendCustomerReply" preview={`Enviar para Marta\n\n${WARNING}`} />);
    expect(screen.queryByTestId("preview-attention")).toBeNull();
    expect(screen.getByTestId("preview-body")).toHaveTextContent(WARNING);
  });

  it("cabeçalho sem corpo e longo: o aviso não entra no trecho recolhido", () => {
    render(<ConfigPreview tool="instructAttendant" preview={`Instruir\n${"y\n".repeat(30)}${WARNING}`} />);
    expect(screen.getByRole("region")).not.toContainElement(screen.getByTestId("preview-attention"));
  });
});

describe("ConfigPreview: sinais visuais", () => {
  const card = (section: string) => `Atendente "Aurora": o que a IA sabe (conhecimento)\n+ novo\n\n${section}`;

  it("ícone de alerta só quando há problema, não na simples lista de datas", () => {
    const dates = "Datas no texto:\n01/01/2027 · sexta-feira · daqui a 3 dias";
    const { rerender } = render(<ConfigPreview tool="updateAttendantKnowledge" preview={card(dates)} />);
    expect(screen.getByTestId("preview-attention").querySelector("svg")).toBeNull();
    rerender(
      <ConfigPreview tool="updateAttendantKnowledge" preview={card(`${dates}\nAtenção:\n"30/02/2027" não existe no calendário.`)} />
    );
    expect(screen.getByTestId("preview-attention").querySelector("svg")).not.toBeNull();
  });

  it("texto aberto esmaece embaixo até a rolagem chegar ao fim", () => {
    render(<ConfigPreview tool="moveLeadsBatch" preview={`Mover 50 leads\n\n${"lead\n".repeat(50)}`} />);
    fireEvent.click(screen.getByRole("button", { name: /Ver tudo/ }));
    const region = screen.getByRole("region");
    Object.defineProperty(region, "scrollHeight", { value: 1000 });
    Object.defineProperty(region, "clientHeight", { value: 400 });
    fireEvent.scroll(region);
    expect(region.className).toContain("mask-image");
    region.scrollTop = 600;
    fireEvent.scroll(region);
    expect(region.className).not.toContain("mask-image");
  });
});
