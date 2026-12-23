import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ProductSendPicker } from "@/components/inbox/ProductSendPicker";
import { renderWithRouter } from "@/test/render";

const state = vi.hoisted(() => ({
  canSetAvailability: true,
  searchArgs: [] as Record<string, unknown>[],
  queried: [] as string[],
  calls: [] as { name: string; args: unknown }[],
  answer: (() => Promise.resolve(null)) as () => Promise<unknown>,
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

const rows = vi.hoisted(() => {
  const row = (id: string, name: string, availability: string) => ({
    _id: id,
    code: id,
    name,
    priceCents: 1000,
    availability,
    visible: true,
    canSetAvailability: true,
    imageUrls: [],
    variants: [],
  });
  return {
    currency: "BRL",
    products: [row("i1", "Sala Alfa", "available"), { ...row("i2", "Sala Beta", "reserved"), visibility: "admins" }],
  };
});

vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: Record<string, unknown> | "skip") => {
    if (args === "skip") return undefined;
    state.queried.push(getFunctionName(ref));
    state.searchArgs.push(args);
    return { ...rows, products: rows.products.map((p) => ({ ...p, canSetAvailability: state.canSetAvailability })) };
  },
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => (args: unknown) => {
    state.calls.push({ name: getFunctionName(ref), args });
    return state.answer();
  },
  useAction: () => vi.fn(),
}));

const open = () =>
  renderWithRouter(
    <ProductSendPicker
      organizationId={"org1" as Id<"organizations">}
      conversationId={"conv1" as Id<"conversations">}
      open
      onClose={() => {}}
      interceptNotOnWhatsapp={() => false}
    />,
  );
const openOptions = (name: string) => userEvent.click(screen.getByRole("button", { name: `Opções de ${name}` }));

describe("seletor de envio", () => {
  beforeEach(() => {
    state.canSetAvailability = true;
    state.searchArgs = [];
    state.queried = [];
    state.calls = [];
    state.answer = () => Promise.resolve(null);
    toasts.success.mockClear();
    toasts.error.mockClear();
  });

  it("pede o preço vigente ao servidor, com `now` arredondado ao minuto", () => {
    open();
    const now = state.searchArgs[0].now as number;
    expect(now % 60_000).toBe(0);
    expect(Math.abs(Date.now() - now)).toBeLessThan(120_000);
  });

  it("mostra a situação de cada item e avisa na revisão, sem bloquear o envio", async () => {
    open();
    expect(screen.getByText("Disponível")).toBeInTheDocument();
    expect(screen.getByText("Reservado")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Escolher Sala Beta" }));
    await userEvent.click(screen.getByRole("button", { name: "Revisar" }));
    expect(screen.getByRole("status")).toHaveTextContent("Sala Beta");
    expect(screen.getByRole("status")).toHaveTextContent("Reservado");
    expect(screen.getByRole("button", { name: "Enviar" })).toBeEnabled();
  });

  it("marca o item que só a gestão vê com o mesmo selo da lista", () => {
    open();
    const marked = screen.getAllByText("Gestão");
    expect(marked).toHaveLength(1);
    expect(marked[0].closest("li")).toHaveTextContent("Sala Beta");
  });

  it("caixa de escolha com 44 px no toque", () => {
    open();
    const box = screen.getByRole("checkbox", { name: "Escolher Sala Alfa" });
    expect(box.closest("label")).toHaveClass("coarse:min-h-11", "coarse:min-w-11");
  });

  it("muda a disponibilidade em um toque, já mostrando a nova", async () => {
    let finish!: (value: unknown) => void;
    state.answer = () => new Promise((resolve) => (finish = resolve));
    open();
    await openOptions("Sala Alfa");
    // A permissão vem na própria linha: abrir "Opções" não faz outra leitura.
    expect(new Set(state.queried)).toEqual(new Set(["catalogSend:searchForSend", "orgModules:getOrgModules"]));
    await userEvent.click(screen.getByRole("radio", { name: "Indisponível" }));
    expect(state.calls).toEqual([
      { name: "catalogAvailability:setItemAvailability", args: { itemId: "i1", availability: "unavailable" } },
    ]);
    expect(screen.getByRole("radio", { name: "Indisponível" })).toBeChecked();
    finish(null);
  });

  it("recusa do servidor: volta ao que era e mostra a mensagem dele", async () => {
    state.answer = () => Promise.reject(new ConvexError("A quantidade está em 0"));
    open();
    await openOptions("Sala Alfa");
    await userEvent.click(screen.getByRole("radio", { name: "Reservado" }));
    expect(toasts.error).toHaveBeenCalledWith("A quantidade está em 0");
    expect(screen.getByRole("radio", { name: "Disponível" })).toBeChecked();
  });

  it("quem não pode mudar disponibilidade não vê o controle, mas sinaliza", async () => {
    state.canSetAvailability = false;
    state.answer = () => Promise.resolve({ flagId: "f1", created: true });
    open();
    await openOptions("Sala Alfa");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sinalizar" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Motivo" }), "photo");
    await userEvent.type(screen.getByRole("textbox"), "  foto trocada ");
    await userEvent.click(screen.getByRole("button", { name: "Enviar sinalização" }));
    expect(state.calls).toEqual([
      { name: "catalogFlags:flagItem", args: { itemId: "i1", reason: "photo", note: "foto trocada" } },
    ]);
    expect(toasts.success).toHaveBeenCalledWith("Sinalização enviada");
    expect(screen.getByRole("button", { name: "Sinalizar" })).toBeInTheDocument();
  });
});
