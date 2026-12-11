import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConflictResolverView, type ConflictResolverViewProps } from "./ConflictResolverView";

function setup(over: Partial<ConflictResolverViewProps> = {}) {
  const h = { onApplyResources: vi.fn(), onPickSuggestion: vi.fn(), onReschedule: vi.fn(), onCancel: vi.fn(), onManual: vi.fn(), onClose: vi.fn() };
  render(
    <ConflictResolverView
      who="Maria" when="seg, 23/11 · 14:00" service="Sessão" origin="staff" kind="resource_closed" busy={false} notice={null}
      suggestions={[{ key: "1", startTime: 111, resourceIds: ["s2"], label: "qua, 25/11 às 14:00 em Sala 2" }]}
      groups={[{ missing: { _id: "s1", kind: "room", name: "Sala 1" }, candidates: [{ _id: "s2", kind: "room", name: "Sala 2" }] }]}
      {...h} {...over}
    />
  );
  return h;
}

describe("ConflictResolverView", () => {
  it("mostra o cliente e o motivo do conflito", () => {
    setup();
    expect(screen.getByText("Maria")).toBeInTheDocument();
    expect(screen.getByText("A sala ou o profissional fechou")).toBeInTheDocument();
  });
  it("conflito de capacidade: texto próprio", () => {
    setup({ kind: "capacity" });
    expect(screen.getByText("A sala passou a comportar menos pessoas")).toBeInTheDocument();
    expect(screen.queryByText("A sala ou o profissional fechou")).toBeNull();
  });
  it("sugestões vêm primeiro e remarcam com os recursos sugeridos", () => {
    const h = setup();
    const headings = screen.getAllByRole("heading", { level: 3 }).map((e) => e.textContent);
    expect(headings).toEqual(["Horários sugeridos", "Escolher outro lugar"]);
    fireEvent.click(screen.getByRole("button", { name: "qua, 25/11 às 14:00 em Sala 2" }));
    expect(h.onPickSuggestion).toHaveBeenCalledWith(expect.objectContaining({ startTime: 111, resourceIds: ["s2"] }));
  });
  it("escolher outra sala ou profissional", () => {
    const h = setup();
    fireEvent.click(screen.getByRole("button", { name: /Sala 2\s*Sala/ }));
    expect(h.onApplyResources).toHaveBeenCalledWith({ s1: "s2" });
  });
  it("sem opções: avisa", () => {
    setup({ groups: [], suggestions: [] });
    expect(screen.getByText("Nenhuma outra opção cadastrada.")).toBeInTheDocument();
    expect(screen.queryByText("Horários sugeridos")).toBeNull();
  });
  it("remarcar abre o fluxo de remarcar", () => {
    const h = setup();
    fireEvent.click(screen.getByRole("button", { name: "Remarcar" }));
    expect(h.onReschedule).toHaveBeenCalled();
  });
  it("cancelar pede motivo opcional e confirma", () => {
    const h = setup();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    fireEvent.change(screen.getByLabelText("Motivo (opcional)"), { target: { value: "cliente desistiu" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar o horário" }));
    expect(h.onCancel).toHaveBeenCalledWith("cliente desistiu");
  });
  it("resolvido por fora: explica e manda a nota", () => {
    const h = setup();
    fireEvent.click(screen.getByRole("button", { name: "Resolvido por fora" }));
    expect(screen.getByText("O horário continua marcado, sem sala ou profissional definido.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nota (opcional)"), { target: { value: "combinei por telefone" } });
    fireEvent.click(screen.getByRole("button", { name: "Marcar como resolvido" }));
    expect(h.onManual).toHaveBeenCalledWith("combinei por telefone");
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
  });
  it("ocupado desabilita as opções", () => {
    setup({ busy: true });
    expect(screen.getByRole("button", { name: "Remarcar" })).toBeDisabled();
  });
  it("sala e profissional saíram: escolhe um substituto para cada e aplica as duas escolhas juntas", () => {
    const h = setup({
      groups: [
        { missing: { _id: "s1", kind: "room", name: "Sala 1" }, candidates: [{ _id: "s2", kind: "room", name: "Sala 2" }] },
        { missing: { _id: "p1", kind: "person", name: "Ana" }, candidates: [{ _id: "p2", kind: "person", name: "Beto" }] },
      ],
    });
    expect(screen.getByText("Trocar Sala 1")).toBeInTheDocument();
    expect(screen.getByText("Trocar Ana")).toBeInTheDocument();
    const apply = screen.getByRole("button", { name: "Usar estas escolhas" });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^Sala 2/ }));
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^Beto/ }));
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(h.onApplyResources).toHaveBeenCalledWith({ s1: "s2", p1: "p2" });
  });
  it("cancelar: linha do aviso, carregando espera e 'Não avisar desta vez' manda notifyCustomer false", () => {
    const h = setup({ notice: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(screen.getByRole("button", { name: "Cancelar o horário" })).toBeDisabled();
  });
  it("cancelar com plano: linha, caixa marcada vai false; sem marcar não manda nada", () => {
    const h = setup({ notice: { willNotify: true, channel: "WhatsApp" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(screen.getByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Não avisar desta vez"));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar o horário" }));
    expect(h.onCancel).toHaveBeenCalledWith("", false);
  });
  it("recurso desligado: nenhuma linha e o cancelar segue como antes", () => {
    const h = setup({ notice: { willNotify: false, reason: "org_disabled" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(screen.queryByText(/O cliente/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar o horário" }));
    expect(h.onCancel).toHaveBeenCalledWith("");
  });
  it("cancelar com o plano carregando: mostra a verificação e segura o confirmar", () => {
    setup({ notice: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(screen.getByRole("status")).toHaveTextContent("Verificando se o cliente será avisado…");
    expect(screen.getByRole("button", { name: "Cancelar o horário" })).toBeDisabled();
  });
  it("cancelar não deixa parágrafo vazio acima do motivo", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect([...document.querySelectorAll("p")].filter((p) => p.textContent === "")).toHaveLength(0);
  });
  it("vários recursos faltando: explica por que 'Usar estas escolhas' está desabilitado", () => {
    setup({
      suggestions: [],
      groups: [
        { missing: { _id: "s1", kind: "room", name: "Sala 1" }, candidates: [{ _id: "s2", kind: "room", name: "Sala 2" }] },
        { missing: { _id: "p1", kind: "person", name: "Ana" }, candidates: [{ _id: "p2", kind: "person", name: "Bia" }] },
      ],
    });
    expect(screen.getByRole("button", { name: "Usar estas escolhas" })).toBeDisabled();
    expect(screen.getByText("Escolha um lugar para cada horário")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Sala 2/ }));
    fireEvent.click(screen.getByRole("button", { name: /Bia/ }));
    expect(screen.getByRole("button", { name: "Usar estas escolhas" })).toBeEnabled();
    expect(screen.queryByText("Escolha um lugar para cada horário")).toBeNull();
  });
  it("a escolha marcada ganha fundo, anel e ícone de check (não só a borda fina)", () => {
    setup({
      suggestions: [],
      groups: [
        { missing: { _id: "s1", kind: "room", name: "Sala 1" }, candidates: [{ _id: "s2", kind: "room", name: "Sala 2" }] },
        { missing: { _id: "p1", kind: "person", name: "Ana" }, candidates: [{ _id: "p2", kind: "person", name: "Bia" }] },
      ],
    });
    const sala2 = screen.getByRole("button", { name: /Sala 2/ });
    expect(sala2.querySelector("svg")).toBeNull();
    fireEvent.click(sala2);
    const marked = screen.getByRole("button", { name: /Sala 2/ });
    expect(marked.querySelector("svg")).not.toBeNull();
    expect(marked.className).toContain("bg-brand-500/15");
    expect(marked.className).toContain("ring-1");
  });
  it("cancelar: botões de confirmar ficam fixos no rodapé da folha", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(screen.getByRole("button", { name: "Cancelar o horário" }).parentElement?.className).toContain("sticky bottom-0");
  });
});
