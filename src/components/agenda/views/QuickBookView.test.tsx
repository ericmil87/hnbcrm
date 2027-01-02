import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { QuickForm } from "@/lib/agendaQuickBook";
import { QuickBookView, type QuickBookViewProps } from "./QuickBookSheet";
import { UnlinkedView } from "./UnlinkedSection";

const form: QuickForm = { name: "Lia", contactId: null, people: 1, others: [], deposit: "", notes: "", serviceId: "s1", variantKey: "", date: "2026-06-16", time: "10:00", resourceId: "" };
const service = { _id: "s1", name: "Sessão", durationMin: 60 };
function setup(over: Partial<QuickBookViewProps> = {}) {
  const h = { onChange: vi.fn(), onSubmit: vi.fn(), onMore: vi.fn(), onPickAlternative: vi.fn() };
  render(<QuickBookView context="ter, 16/06 · Sala 1" form={form} services={[service]} suggestions={[]} errors={{}} failure={null} tz="America/Sao_Paulo" busy={false} {...h} {...over} />);
  return h;
}

describe("QuickBookView", () => {
  it("com um serviço só, um toque marca; o serviço nem aparece", () => {
    const h = setup();
    expect(screen.queryByLabelText("Serviço")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Marcar" }));
    expect(h.onSubmit).toHaveBeenCalledTimes(1);
  });
  it("sugestão escolhe o contato; digitar outro nome solta", () => {
    const h = setup({ suggestions: [{ _id: "c1", firstName: "Lia", lastName: "Rocha", phone: "5511999990000" }] });
    fireEvent.click(screen.getByRole("button", { name: /Lia Rocha/ }));
    expect(h.onChange).toHaveBeenCalledWith({ contactId: "c1", name: "Lia Rocha" });
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Davi" } });
    expect(h.onChange).toHaveBeenLastCalledWith({ name: "Davi", contactId: null });
  });
  it("mais pessoas pedem os outros nomes", () => {
    const h = setup({ form: { ...form, people: 3 } });
    fireEvent.change(screen.getByLabelText("Nome da pessoa 3 (opcional)"), { target: { value: "Ana" } });
    expect(h.onChange).toHaveBeenCalledWith({ others: ["", "Ana", ""] });
    expect(screen.queryByLabelText("Nome da pessoa 4 (opcional)")).toBeNull();
  });
  it("aviso aparece na folha e o botão vira 'Marcar mesmo assim'; bloqueio não", () => {
    const v = { code: "PAST_START", severity: "warn" as const, message: "O horário já passou" };
    const h = setup({ failure: { violations: [v], alternatives: [], accept: ["PAST_START"] } });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    expect(h.onSubmit).toHaveBeenCalled();
  });
  it("contato que já tinha o horário: diz que nada foi gravado e abre o existente", () => {
    const onOpenExisting = vi.fn();
    setup({ onOpenExisting, placeNotUsed: "Sala 2" });
    expect(screen.getByRole("alert")).toHaveTextContent("Nada foi gravado agora");
    expect(screen.getByText(/Sala 2 não atende este serviço/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Abrir o horário existente" }));
    expect(onOpenExisting).toHaveBeenCalled();
  });
  it("dia, hora e sala mudam na própria folha", () => {
    const places = [{ _id: "r1", name: "Sala 1", kind: "room" }, { _id: "r2", name: "Sala 2", kind: "room" }];
    const h = setup({ places, form: { ...form, resourceId: "r1" } });
    fireEvent.change(screen.getByLabelText("Dia"), { target: { value: "2026-06-18" } });
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "11:30" } });
    expect(screen.getByLabelText("Sala")).toHaveValue("r1");
    fireEvent.change(screen.getByLabelText("Sala"), { target: { value: "" } });
    expect(h.onChange.mock.calls).toEqual([[{ date: "2026-06-18" }], [{ time: "11:30" }], [{ resourceId: "" }]]);
  });
  it("uma sala só, ou grupo: não há sala a escolher", () => {
    const places = [{ _id: "r1", name: "Sala 1", kind: "room" }, { _id: "r2", name: "Sala 2", kind: "room" }];
    setup({ places: places.slice(0, 1) });
    setup({ places, form: { ...form, people: 2 } });
    expect(screen.queryByLabelText("Sala")).toBeNull();
  });
  it("bloqueio: sem forçar", () => {
    setup({ failure: { violations: [{ code: "CAPACITY_EXCEEDED", severity: "block", message: "cheia" }], alternatives: [], accept: [] } });
    expect(screen.queryByRole("button", { name: "Marcar mesmo assim" })).toBeNull();
    expect(screen.getByRole("button", { name: "Marcar" })).toBeInTheDocument();
  });
});

describe("UnlinkedView", () => {
  const item = { _id: "a1", name: "Lia Rocha", serviceName: "Sessão", startTime: Date.UTC(2026, 5, 16, 13) };
  it("nada sem ligação = nada na tela", () => {
    const { container } = render(<UnlinkedView items={[]} capped={false} tz="America/Sao_Paulo" busyId={null} onOpen={vi.fn()} onLink={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("abre o horário e liga à sugestão com um toque; sem sugestão, só abre", () => {
    const onOpen = vi.fn();
    const onLink = vi.fn();
    render(<UnlinkedView items={[{ ...item, suggestion: { contactId: "c1", name: "Lia Rocha" } }, { ...item, _id: "a2", name: "Davi" }]} capped tz="America/Sao_Paulo" busyId={null} onOpen={onOpen} onLink={onLink} />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir o horário de Davi" }));
    expect(onOpen).toHaveBeenCalledWith("a2");
    fireEvent.click(screen.getByRole("button", { name: "Ligar a Lia Rocha" }));
    expect(onLink).toHaveBeenCalledWith("a1", "c1");
    expect(screen.getByText(/Há mais horários/)).toBeInTheDocument();
  });
});
