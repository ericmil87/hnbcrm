import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VocabularyView, type VocabularyViewProps } from "./VocabularyView";

function setup(props: Partial<VocabularyViewProps> = {}) {
  const onSave = vi.fn(async () => true);
  render(<VocabularyView saved={{}} industry="imobiliaria" locale="pt-BR" saving={false} onSave={onSave} {...props} />);
  return { user: userEvent.setup(), onSave };
}

const preview = () => screen.getByTestId("vocabulary-preview").textContent;
const block = (name: RegExp) => within(screen.getByRole("group", { name }));
const deal = () => block(/Quando dá certo/);
const save = () => screen.getByRole("button", { name: "Salvar palavras" });
const reset = () => screen.getAllByRole("button", { name: "Voltar ao padrão do ramo" })[0];

async function typeInto(user: ReturnType<typeof userEvent.setup>, label: string, text: string) {
  const field = deal().getByLabelText(label);
  await user.clear(field);
  if (text) await user.type(field, text);
}

describe("VocabularyView", () => {
  it("começa no padrão do ramo, sem nada para salvar", () => {
    setup();
    expect(deal().getByRole("radio", { name: "Venda" })).toBeChecked();
    expect(block(/Quem atende/).getByRole("radio", { name: "Corretor" })).toBeChecked();
    expect(preview()).toContain("5 de 186 leads já viraram venda");
    expect(save()).toBeDisabled();
    expect(reset()).toBeDisabled();
  });

  it("a prévia muda ao digitar e o plural acompanha", async () => {
    const { user, onSave } = setup();
    await user.click(deal().getByRole("radio", { name: "Outra palavra" }));
    await typeInto(user, "Uma só", "locação");
    expect(deal().getByLabelText("Mais de uma")).toHaveValue("locações");
    expect(preview()).toContain("já viraram locação");
    expect(preview()).toContain("Foram fechadas 11 locações");
    await user.click(deal().getByRole("radio", { name: "novo locação" }));
    expect(preview()).toContain("Foram fechados 11 locações");
    await user.click(save());
    expect(onSave).toHaveBeenCalledWith({ deal: { one: "locação", many: "locações", gender: "m" } });
  });

  it("sugestão preenche singular, plural e gênero", async () => {
    const { user, onSave } = setup();
    await user.click(deal().getByRole("radio", { name: "Contrato" }));
    expect(preview()).toContain("1 contrato fechado hoje");
    await user.click(deal().getByRole("radio", { name: "Outra palavra" }));
    expect(deal().getByLabelText("Uma só")).toHaveValue("contrato");
    expect(deal().getByLabelText("Mais de uma")).toHaveValue("contratos");
    expect(deal().getByRole("radio", { name: "novo contrato" })).toHaveAttribute("aria-checked", "true");
    await user.click(save());
    expect(onSave).toHaveBeenCalledWith({ deal: { one: "contrato", many: "contratos", gender: "m" } });
  });

  it("o grupo de gênero anda pelo teclado", async () => {
    const { user } = setup();
    await user.click(deal().getByRole("radio", { name: "Outra palavra" }));
    deal().getByRole("radio", { name: "nova venda" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(deal().getByRole("radio", { name: "novo venda" })).toHaveAttribute("aria-checked", "true");
    expect(deal().getByRole("radio", { name: "novo venda" })).toHaveFocus();
  });

  it("voltar ao padrão envia vazio só para o que estava gravado", async () => {
    const { user, onSave } = setup({ saved: { deal: { one: "locação", many: "locações", gender: "f" } } });
    expect(deal().getByRole("radio", { name: "Outra palavra" })).toBeChecked();
    await user.click(reset());
    expect(deal().getByRole("radio", { name: "Venda" })).toBeChecked();
    expect(preview()).toContain("já viraram venda");
    await user.click(save());
    expect(onSave).toHaveBeenCalledWith({ deal: { one: "", many: "", gender: "f" } });
  });

  it("31 caracteres bloqueiam o salvar, com o erro ligado ao campo", async () => {
    const { user } = setup();
    await user.click(deal().getByRole("radio", { name: "Outra palavra" }));
    await typeInto(user, "Uma só", "a".repeat(31));
    const field = deal().getByLabelText("Uma só");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("Use até 30 caracteres.");
    expect(save()).toBeDisabled();
  });

  it("só o singular bloqueia o salvar", async () => {
    const { user } = setup();
    await user.click(deal().getByRole("radio", { name: "Outra palavra" }));
    await typeInto(user, "Mais de uma", "");
    expect(deal().getByLabelText("Mais de uma")).toHaveAccessibleDescription("Preencha este campo.");
    expect(save()).toBeDisabled();
  });

  it("prévia em espanhol mantém a palavra digitada e traduz o padrão do ramo", async () => {
    const { user } = setup({ industry: "saude" });
    await user.click(deal().getByRole("radio", { name: "Outra palavra" }));
    await typeInto(user, "Uma só", "locação");
    await user.click(screen.getByRole("radio", { name: "Español" }));
    expect(preview()).toContain("5 de 186 pacientes ya terminaron en locação");
    expect(preview()).toContain("Se cerraron 11 locações, 2 más que antes");
    expect(preview()).toContain("por terapeuta");
    await user.click(reset());
    expect(preview()).toContain("ya terminaron en tratamiento");
    await user.click(screen.getByRole("radio", { name: "English" }));
    expect(preview()).toContain("5 of 186 patients turned into treatments");
  });

  it("mantém a edição quando o servidor recusa", async () => {
    const { user } = setup({ onSave: vi.fn(async () => false) });
    await user.click(deal().getByRole("radio", { name: "Reserva" }));
    await user.click(save());
    expect(deal().getByRole("radio", { name: "Reserva" })).toBeChecked();
    expect(save()).toBeEnabled();
  });
});
