import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ContactRelationBadge, ContactRelationSheet, NeedsRelationDialog, OffBusinessLeadWarning } from "./ContactRelationSheet";
import { ContactRelationField } from "./detail/ContactRelationField";

describe("ContactRelationSheet", () => {
  it("sem tipo via Não é cliente…: título, explicação e nenhum Lead", async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <ContactRelationSheet open onClose={onClose} name="Marina" current={undefined} mode="notCustomer" onSelect={onSelect} />
    );
    expect(screen.getByRole("dialog", { name: "Marina não é cliente?" })).toBeInTheDocument();
    expect(screen.getByText("A IA para de responder e o contato sai do funil. Dá para desfazer.")).toBeInTheDocument();
    expect(screen.queryByText(/lead/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Cliente ou lead")).not.toBeInTheDocument();
    for (const label of ["Pessoal", "Equipe", "Fornecedor", "Parceiro", "Robô"]) {
      expect(screen.getByRole("button", { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(screen.getByText("Família e amigos")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Fornecedor/ }));
    expect(onSelect).toHaveBeenCalledWith("supplier");
    expect(onClose).toHaveBeenCalled();
  });

  it("já marcado: Virar lead como ação própria e o tipo atual inerte", async () => {
    const onSelect = vi.fn();
    render(<ContactRelationSheet open onClose={() => {}} name="Marina" current="personal" mode="change" onSelect={onSelect} />);
    expect(screen.getByRole("dialog", { name: "Quem é Marina?" })).toBeInTheDocument();
    expect(screen.getByText("A IA volta a atender e o contato volta ao funil.")).toBeInTheDocument();
    expect(screen.getByText("ou trocar o tipo")).toBeInTheDocument();
    expect(screen.queryByText("Cliente ou lead")).not.toBeInTheDocument();
    const current = screen.getByText("Pessoal").closest("[aria-current]");
    expect(current).not.toBeNull();
    expect(current?.tagName).not.toBe("BUTTON");
    expect(current).toHaveTextContent("atual");
    expect(screen.queryByRole("button", { name: /Pessoal/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Virar lead" }));
    expect(onSelect).toHaveBeenCalledWith("customer");
  });

  it("Trocar tipo… num lead: Cliente ou lead é a linha atual, sem botão", () => {
    render(<ContactRelationSheet open onClose={() => {}} name="Marina" current="customer" mode="change" onSelect={() => {}} />);
    const current = screen.getByText("Cliente ou lead").closest("[aria-current]");
    expect(current).not.toBeNull();
    expect(current?.tagName).not.toBe("BUTTON");
    expect(screen.queryByRole("button", { name: /Cliente ou lead/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Virar lead" })).not.toBeInTheDocument();
  });

  it("Não é cliente… num contato já marcado: Virar lead, título Quem é e sem subtítulo", () => {
    render(<ContactRelationSheet open onClose={() => {}} name="Marina" current="team" mode="notCustomer" onSelect={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Quem é Marina?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Virar lead" })).toBeInTheDocument();
    expect(screen.queryByText(/A IA para de responder/)).not.toBeInTheDocument();
  });

  it("Trocar tipo… sem tipo: Cliente ou lead na primeira linha", async () => {
    const onSelect = vi.fn();
    render(<ContactRelationSheet open onClose={() => {}} name="Marina" current={undefined} mode="change" onSelect={onSelect} />);
    const rows = within(screen.getByRole("group", { name: "Tipo de contato" })).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Cliente ou lead");
    expect(screen.queryByRole("button", { name: "Virar lead" })).not.toBeInTheDocument();
    await userEvent.click(rows[0]);
    expect(onSelect).toHaveBeenCalledWith("customer");
  });

  it("lote: título do chamador, Cliente ou lead e Sem tipo; nunca Virar lead", async () => {
    const onClear = vi.fn();
    render(
      <ContactRelationSheet
        open
        onClose={() => {}}
        name={null}
        title="Definir tipo de 3 contatos"
        current="personal"
        mode="change"
        bulk
        onSelect={() => {}}
        onClear={onClear}
      />
    );
    expect(screen.getByRole("dialog", { name: "Definir tipo de 3 contatos" })).toBeInTheDocument();
    expect(screen.getByText("Cliente ou lead")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Virar lead" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Sem tipo/ }));
    expect(onClear).toHaveBeenCalled();
  });

  it("lote por Não é cliente…: sem Lead em lugar nenhum", () => {
    render(
      <ContactRelationSheet open onClose={() => {}} name={null} title="Definir tipo de 2 contatos" current={undefined} mode="notCustomer" bulk onSelect={() => {}} />
    );
    expect(screen.queryByText(/lead/i)).not.toBeInTheDocument();
  });

  it("extraRow vem por último, depois de um divisor", () => {
    render(
      <ContactRelationSheet
        open
        onClose={() => {}}
        name="Marina"
        current={undefined}
        mode="change"
        onSelect={() => {}}
        extraRow={<button type="button">Linha extra</button>}
      />
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons[buttons.length - 1]).toHaveTextContent("Linha extra");
  });
});

describe("NeedsRelationDialog", () => {
  it("explica o tipo e confirma virando lead", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <NeedsRelationDialog
        open
        onClose={onClose}
        name="Mieko"
        relation="personal"
        confirmLabel="Virar lead e devolver à IA"
        onConfirm={onConfirm}
        canEdit
      />
    );
    expect(screen.getByText("Mieko está como Pessoal. A IA não responde contatos que não são clientes.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Virar lead e devolver à IA" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("NeedsRelationDialog sem contacts:edit", () => {
  it("só explica e mostra Cancelar, sem Virar lead", () => {
    render(
      <NeedsRelationDialog
        open
        onClose={() => {}}
        name=""
        relation="team"
        confirmLabel="Virar lead e devolver à IA"
        onConfirm={() => {}}
        canEdit={false}
      />
    );
    expect(screen.getByText("Este contato está como Equipe. Peça a um admin para mudar o tipo.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Virar lead/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
  });
});

describe("ContactRelationBadge", () => {
  it("só aparece para quem não é cliente", () => {
    const { container, rerender } = render(<ContactRelationBadge relation="customer" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ContactRelationBadge relation={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ContactRelationBadge relation="supplier" />);
    expect(screen.getByText("Fornecedor")).toBeInTheDocument();
  });
});

describe("ContactRelationField", () => {
  it("contato marcado: tipo, quem marcou e Virar lead", async () => {
    const onTurnLead = vi.fn();
    const onChangeType = vi.fn();
    render(
      <ContactRelationField
        relation="personal"
        metaLine="Marcado por Kenji em 18/11/2026 (pelo Telegram)"
        canEdit
        onChangeType={onChangeType}
        onTurnLead={onTurnLead}
      />
    );
    expect(screen.getByText("Marcado por Kenji em 18/11/2026 (pelo Telegram)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Virar lead" }));
    expect(onTurnLead).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /Tipo de contato: Pessoal/ }));
    expect(onChangeType).toHaveBeenCalledTimes(1);
  });

  it("Lead não mostra Virar lead; sem contacts:edit só informa", () => {
    const { rerender } = render(
      <ContactRelationField relation="customer" metaLine={null} canEdit onChangeType={() => {}} onTurnLead={() => {}} />
    );
    expect(screen.queryByRole("button", { name: "Virar lead" })).not.toBeInTheDocument();
    rerender(
      <ContactRelationField relation="personal" metaLine={null} canEdit={false} onChangeType={() => {}} onTurnLead={() => {}} />
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("Pessoal")).toBeInTheDocument();
  });
});

describe("OffBusinessLeadWarning", () => {
  it("avisa sem bloquear e oferece Virar lead", async () => {
    const onTurnLead = vi.fn();
    render(<OffBusinessLeadWarning relation="personal" canEdit onTurnLead={onTurnLead} />);
    expect(
      screen.getByText("Este contato está como Pessoal. Ao criar o lead ele continua sem IA. Virar lead?")
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Virar lead" }));
    expect(onTurnLead).toHaveBeenCalledTimes(1);
  });

  it("some para Lead e sem tipo; sem contacts:edit não tem botão", () => {
    const { container, rerender } = render(<OffBusinessLeadWarning relation="customer" canEdit onTurnLead={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<OffBusinessLeadWarning relation={undefined} canEdit onTurnLead={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<OffBusinessLeadWarning relation="team" canEdit={false} onTurnLead={() => {}} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
