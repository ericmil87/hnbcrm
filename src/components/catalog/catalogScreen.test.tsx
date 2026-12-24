import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { CatalogRowItem } from "./CatalogRowItem";
import { CatalogBulkBar } from "./CatalogBulkBar";
import { OrderRow, type OrderRowData } from "./orders/OrderRow";
import { ProfileChips } from "./profile/ProfileChips";
import type { CatalogListRow } from "@/lib/catalogList";
import type { Trait } from "../../../convex/lib/catalogProfile";

const ROW: CatalogListRow = {
  _id: "p1" as CatalogListRow["_id"],
  code: "P1",
  name: "Perfume Noite",
  brand: "Marca A",
  category: "Perfumes",
  priceCents: 15000,
  compareAtPriceCents: 18000,
  availability: "available",
  visible: true,
  variantCount: 2,
  ownVariantPrices: [],
  visibility: "team",
  canEdit: true,
  canSetAvailability: true,
};
const NOW = Date.UTC(2026, 5, 10, 15, 0);
const DAY = 86_400_000;

const money = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;

function renderRow(overrides: Partial<CatalogListRow> = {}) {
  const handlers = { onSelect: vi.fn(), onOpen: vi.fn(), onPrice: vi.fn(), onAvailability: vi.fn(), onQuantity: vi.fn(), onVisible: vi.fn() };
  render(<CatalogRowItem row={{ ...ROW, ...overrides }} currency="BRL" now={NOW} timeZone="America/Sao_Paulo" selected={false} {...handlers} />);
  return handlers;
}

describe("linha do item", () => {
  it("mostra nome, marca, categoria, variações, preço e o preço anterior riscado", () => {
    renderRow();
    expect(screen.getByText("Perfume Noite")).toBeInTheDocument();
    expect(screen.getByText("Marca A · Perfumes · 2 variações")).toBeInTheDocument();
    expect(screen.getByText(/150,00/)).toBeInTheDocument();
    expect(screen.getByText(/180,00/)).toHaveClass("line-through");
  });

  it("lápis, olho e caixa de seleção com 44 px no toque", () => {
    renderRow();
    for (const name of ["Alterar preço de Perfume Noite", "Ocultar Perfume Noite do atendimento"]) {
      expect(screen.getByRole("button", { name })).toHaveClass("coarse:min-h-11", "coarse:min-w-11");
    }
    const box = screen.getByRole("checkbox", { name: "Selecionar Perfume Noite" });
    expect(box.closest("label")).toHaveClass("coarse:min-h-11", "coarse:min-w-11");
  });

  it("o seletor de disponibilidade tem largura para o rótulo mais longo", () => {
    renderRow({ availability: "on_request" });
    const select = screen.getByRole("combobox", { name: "Disponibilidade de Perfume Noite" });
    expect(select).toHaveClass("pl-2.5", "pr-8");
    expect(select.closest("div.w-44")).not.toBeNull();
  });

  it("altera o preço na linha: vírgula aceita, só envia quando muda", async () => {
    const h = renderRow();
    await userEvent.click(screen.getByRole("button", { name: "Alterar preço de Perfume Noite" }));
    const field = screen.getByRole("textbox", { name: "Preço de Perfume Noite" });
    expect(field).toHaveValue("150,00");
    await userEvent.clear(field);
    await userEvent.type(field, "129,90");
    await userEvent.click(screen.getByRole("button", { name: "Salvar preço" }));
    expect(h.onPrice).toHaveBeenCalledWith(12990);

    // Mesmo valor: fecha sem gravar.
    h.onPrice.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Alterar preço de Perfume Noite" }));
    await userEvent.click(screen.getByRole("button", { name: "Salvar preço" }));
    expect(h.onPrice).not.toHaveBeenCalled();
  });

  it("o campo de preço abre com o valor selecionado: digitar direto substitui", async () => {
    const h = renderRow();
    await userEvent.click(screen.getByRole("button", { name: "Alterar preço de Perfume Noite" }));
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Preço de Perfume Noite" });
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, "150,00".length]);
    // `keyboard`, not `type`: `type` clicks the field first and moves the cursor.
    await userEvent.keyboard("275,50");
    expect(field).toHaveValue("275,50");
    await userEvent.click(screen.getByRole("button", { name: "Salvar preço" }));
    expect(h.onPrice).toHaveBeenCalledWith(27550);
  });

  it("iOS desfaz a seleção do foco: ela é refeita no quadro seguinte", async () => {
    renderRow();
    await userEvent.click(screen.getByRole("button", { name: "Alterar preço de Perfume Noite" }));
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Preço de Perfume Noite" });
    field.setSelectionRange(6, 6);
    await waitFor(() => expect([field.selectionStart, field.selectionEnd]).toEqual([0, 6]));
  });

  it("preço inválido avisa e não deixa salvar; Esc cancela", async () => {
    const h = renderRow();
    await userEvent.click(screen.getByRole("button", { name: "Alterar preço de Perfume Noite" }));
    const field = screen.getByRole("textbox", { name: "Preço de Perfume Noite" });
    await userEvent.clear(field);
    await userEvent.type(field, "abc");
    expect(screen.getByText("Preço inválido")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar preço" })).toBeDisabled();
    await userEvent.type(field, "{Escape}");
    expect(screen.queryByRole("textbox", { name: "Preço de Perfume Noite" })).toBeNull();
    expect(h.onPrice).not.toHaveBeenCalled();
  });

  it("sob consulta: mostra o rótulo e não oferece editar o valor na linha", () => {
    renderRow({ priceMode: "on_quote", priceCents: 0, compareAtPriceCents: undefined });
    expect(screen.getByText("Sob consulta")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Alterar preço de Perfume Noite" })).toBeNull();
    expect(screen.queryByText(/0,00/)).toBeNull();
  });

  it("serviço com preço a partir de ganha o selo e o rótulo", () => {
    renderRow({ itemType: "service", priceMode: "from", compareAtPriceCents: undefined });
    expect(screen.getByText("Serviço")).toBeInTheDocument();
    expect(screen.getByText(/A partir de R\$\s?150,00/)).toBeInTheDocument();
  });

  it("ocultar do atendimento e mudar a disponibilidade chamam a alteração certa", async () => {
    const h = renderRow();
    const toggle = screen.getByRole("button", { name: "Ocultar Perfume Noite do atendimento" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(toggle);
    expect(h.onVisible).toHaveBeenCalledWith(false);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Disponibilidade de Perfume Noite" }), "unavailable");
    expect(h.onAvailability).toHaveBeenCalledWith("unavailable");
  });

  it("selecionar e abrir", async () => {
    const h = renderRow();
    await userEvent.click(screen.getByRole("checkbox", { name: "Selecionar Perfume Noite" }));
    expect(h.onSelect).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: /^Perfume Noite/ }));
    expect(h.onOpen).toHaveBeenCalled();
  });

  it("quem só lê vê selos de situação, nenhum controle de edição, e ainda abre a ficha", async () => {
    const h = renderRow({ availability: "on_request", visible: false, quantity: 3, canEdit: false, canSetAvailability: false });
    expect(screen.getByText("Sob encomenda")).toBeInTheDocument();
    expect(screen.getByText("Fora do atendimento")).toBeInTheDocument();
    expect(screen.getByText("Quantidade: 3")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /^Perfume Noite/ }));
    expect(h.onOpen).toHaveBeenCalled();
  });

  it("quem só muda a disponibilidade tem o seletor e o contador, e nada mais", async () => {
    const h = renderRow({ quantity: 2, canEdit: false });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Alterar preço de Perfume Noite" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ocultar Perfume Noite do atendimento" })).toBeNull();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Disponibilidade de Perfume Noite" }), "unavailable");
    expect(h.onAvailability).toHaveBeenCalledWith("unavailable");
  });

  it("item da gestão mostra o selo, o dono e a sinalização, sem botão de visível para a IA", () => {
    renderRow({ visibility: "admins", ownerName: "Pessoa Exemplo" });
    expect(screen.getByText("Gestão")).toBeInTheDocument();
    expect(screen.getByText("Pessoa Exemplo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /do atendimento$/ })).toBeNull();
  });

  it("item da equipe não ganha selo de gestão", () => {
    renderRow();
    expect(screen.queryByText("Gestão")).toBeNull();
  });

  it("preço agendado em vigor: mostra o valor e o período, e não edita o preço base na linha", () => {
    renderRow({ compareAtPriceCents: undefined, scheduledPrices: [{ startsAt: NOW - DAY, endsAt: NOW + DAY, priceCents: 9900, label: "Semana especial" }] });
    expect(screen.getByText(/99,00/)).toBeInTheDocument();
    expect(screen.getByText(/^Semana especial · até /)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Alterar preço de Perfume Noite" })).toBeNull();
  });
});

describe("alteração em massa", () => {
  beforeEach(() => {
    toast.success.mockReset();
    toast.error.mockReset();
  });

  const rows: CatalogListRow[] = [ROW, { ...ROW, _id: "p2" as CatalogListRow["_id"], code: "P2", name: "Perfume Dia" }];

  function renderBar(apply = vi.fn().mockResolvedValue({ updated: 2, unchanged: 0, errors: [] })) {
    const onClear = vi.fn();
    render(<CatalogBulkBar rows={rows} categories={[]} brands={[]} money={money} apply={apply} onClear={onClear} />);
    return { apply, onClear };
  }

  it("no celular gruda abaixo do cabeçalho do app; no computador também (cabeçalho de 4rem)", () => {
    renderBar();
    const bar = screen.getByText("Seleção: 2 itens").parentElement;
    expect(bar).toHaveClass("sticky", "top-[calc(3.5rem+env(safe-area-inset-top)+0.5rem)]", "md:top-[4.5rem]");
  });

  it("conta os selecionados e só aplica depois de escolher e confirmar", async () => {
    const { apply, onClear } = renderBar();
    expect(screen.getByText("Seleção: 2 itens")).toBeInTheDocument();
    const aplicar = screen.getByRole("button", { name: "Aplicar" });
    expect(aplicar).toBeDisabled();

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Para" }), "unavailable");
    await userEvent.click(aplicar);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Confirmar alteração?")).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole("button", { name: "Aplicar" }));
    expect(apply).toHaveBeenCalledWith({ kind: "availability", availability: "unavailable" });
    expect(toast.success).toHaveBeenCalledWith("Com alteração: 2");
    expect(onClear).toHaveBeenCalled();
  });

  it("reajuste fora da faixa não habilita; excluir pede confirmação de perigo", async () => {
    renderBar();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "O que fazer" }), "priceAdjust");
    const percent = screen.getByRole("textbox", { name: "Percentual (use - para reduzir)" });
    await userEvent.type(percent, "0");
    expect(screen.getByRole("button", { name: "Aplicar" })).toBeDisabled();
    await userEvent.clear(percent);
    await userEvent.type(percent, "10");
    expect(screen.getByRole("button", { name: "Aplicar" })).toBeEnabled();

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "O que fazer" }), "delete");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(within(screen.getByRole("dialog")).getByText("Excluir itens?")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Excluir" })).toBeInTheDocument();
  });

  it("itens que falham são avisados sem perder os que deram certo", async () => {
    const apply = vi.fn().mockResolvedValue({ updated: 1, unchanged: 0, errors: [{ name: "Perfume Dia", message: "Produto não encontrado" }] });
    renderBar(apply);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Para" }), "available");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Aplicar" }));
    expect(toast.success).toHaveBeenCalledWith("Com alteração: 1");
    expect(toast.error).toHaveBeenCalledWith("Falha na alteração de 1 item. Perfume Dia: Produto não encontrado");
  });
});

describe("linha de pedido", () => {
  const ORDER: OrderRowData = {
    orderId: "o1" as never,
    code: "A1B2C3",
    displayStatus: "with_team",
    customer: "Maria Silva",
    leadTitle: "Maria",
    units: 3,
    totalCents: 45000,
    updatedAt: Date.UTC(2026, 11, 10, 15, 0),
  };

  it("mostra cliente, código, unidades, total e situação; abre pelo toque", async () => {
    const onOpen = vi.fn();
    render(
      <ul>
        <OrderRow order={ORDER} currency="BRL" now={ORDER.updatedAt + 60_000} onOpen={onOpen} />
      </ul>,
    );
    expect(screen.getByText("Maria Silva")).toBeInTheDocument();
    expect(screen.getByText(/A1B2C3 · .* · 3 unidades/)).toBeInTheDocument();
    expect(screen.getByText(/450,00/)).toBeInTheDocument();
    expect(screen.getByText("Com a equipe")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button"));
    expect(onOpen).toHaveBeenCalledWith("o1");
  });

  it("na ficha do próprio cliente o nome some e uma unidade fica no singular", () => {
    render(
      <ul>
        <OrderRow order={{ ...ORDER, units: 1, displayStatus: "sold" }} currency="BRL" now={ORDER.updatedAt} onOpen={() => {}} hideCustomer />
      </ul>,
    );
    expect(screen.queryByText("Maria Silva")).toBeNull();
    expect(screen.getByText("Pedido A1B2C3")).toBeInTheDocument();
    expect(screen.getByText(/1 unidade$/)).toBeInTheDocument();
    expect(screen.getByText("Vendido")).toBeInTheDocument();
  });
});

describe("chips do perfil", () => {
  const traits: Trait[] = [
    { key: "ocasiao", name: "Ocasião", multi: true, values: [{ value: "dia" }, { value: "noite" }] },
    { key: "pele", name: "Tipo de pele", multi: false, values: [{ value: "oleosa" }, { value: "seca" }] },
  ] as Trait[];

  it("vários valores somam; valor único troca; desligado não muda nada", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<ProfileChips traits={traits} value={{ ocasiao: ["dia"], pele: ["seca"] }} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "dia" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("(um valor)")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "noite" }));
    expect(onChange).toHaveBeenLastCalledWith("ocasiao", ["dia", "noite"]);
    await userEvent.click(screen.getByRole("button", { name: "oleosa" }));
    expect(onChange).toHaveBeenLastCalledWith("pele", ["oleosa"]);

    onChange.mockClear();
    rerender(<ProfileChips traits={traits} value={{}} onChange={onChange} disabled />);
    await userEvent.click(screen.getByRole("button", { name: "dia" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("selo de sinalização na linha", () => {
  it("mostra o número que veio na linha, \"9+\" no teto, e nada sem sinalização", () => {
    renderRow({ openFlags: 2 });
    expect(screen.getByText("Sinalizações: 2")).toBeInTheDocument();
    renderRow({ openFlags: 10 });
    expect(screen.getByText("Sinalizações: 9+")).toBeInTheDocument();
    renderRow({ openFlags: 0 });
    expect(screen.getAllByText(/^Sinalizações:/)).toHaveLength(2);
  });
});
