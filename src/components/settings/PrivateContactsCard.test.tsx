import { describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PrivateContactsCardView, type PrivateContactsCardViewProps } from "./PrivateContactsCard";
import { PrivateContactsPanelView } from "./PrivateContactsPanel";

const summary = [
  { channelConfigId: "a", label: "WhatsApp ····5729", ownerNames: ["Ana"], count: 12, last4: ["••• 1111", "••• 2222"] },
  { channelConfigId: "b", label: "Comercial", ownerNames: [], count: 3, last4: ["••• 8810"] },
];

function setup(over: Partial<PrivateContactsCardViewProps> = {}) {
  const props: PrivateContactsCardViewProps = {
    enabled: true,
    policy: { whoCan: "owner", adminSees: "countAndLast4" },
    summary,
    memberScopeOn: true,
    whatsappCount: 1,
    onToggle: vi.fn(),
    onPolicyChange: vi.fn(),
    ...over,
  };
  render(<PrivateContactsCardView {...props} />);
  return props;
}

describe("PrivateContactsCardView", () => {
  it("desligado e sem ninguém fora: só interruptor e descrição; ligar chama direto", async () => {
    const props = setup({ enabled: false, summary: [] });
    expect(screen.getByText(/Quem atende pode tirar contatos pessoais do CRM/)).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(screen.queryByText(/^Hoje:/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: "Contatos fora do CRM" }));
    expect(props.onToggle).toHaveBeenCalledWith(true);
  });

  it("ligado: as duas escolhas, a recomendada marcada, e trocar chama o patch", async () => {
    const props = setup();
    const who = screen.getByRole("radiogroup", { name: "Quem pode tirar um contato do CRM" });
    expect(within(who).getByRole("radio", { name: /O responsável pelo número/ })).toHaveAttribute("aria-checked", "true");
    expect(within(who).getByText("Recomendado")).toBeInTheDocument();
    await userEvent.click(within(who).getByRole("radio", { name: /Só administradores e gerentes/ }));
    expect(props.onPolicyChange).toHaveBeenCalledWith({ whoCan: "managers" });
    const sees = screen.getByRole("radiogroup", { name: "O que administradores enxergam" });
    await userEvent.click(within(sees).getByRole("radio", { name: "Só a quantidade" }));
    expect(props.onPolicyChange).toHaveBeenCalledWith({ adminSees: "countOnly" });
  });

  it("com finais: resumo por número e lista de finais que abre sob demanda", async () => {
    setup();
    expect(screen.getByText("Hoje: 15 contatos fora do CRM em 2 números.")).toBeInTheDocument();
    expect(screen.getByText("Ana · WhatsApp ····5729")).toBeInTheDocument();
    expect(screen.getByText("12 contatos")).toBeInTheDocument();
    expect(screen.queryByText(/••• 1111/)).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: /Ver finais dos telefones/ })[0]);
    expect(screen.getByText("••• 1111 · ••• 2222")).toBeInTheDocument();
  });

  it("só a quantidade: nenhum final nem botão de finais, mesmo que o servidor mande", () => {
    setup({ policy: { whoCan: "owner", adminSees: "countOnly" } });
    expect(screen.getByText("12 contatos")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /finais dos telefones/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/•••/)).not.toBeInTheDocument();
  });

  it("desligar com contatos fora pede confirmação com o aviso; sem contatos desliga direto", async () => {
    const props = setup();
    await userEvent.click(screen.getByRole("switch", { name: "Contatos fora do CRM" }));
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(
      screen.getByText("Os contatos já tirados do CRM continuam fora. Para voltarem a entrar, cada um precisa ser devolvido na lista.")
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Desligar" }));
    expect(props.onToggle).toHaveBeenCalledWith(false);
  });

  it("ligado e com o resumo ainda carregando: o interruptor fica travado (o aviso de desligar não pode ser pulado)", () => {
    setup({ summary: undefined });
    expect(screen.getByRole("switch", { name: "Contatos fora do CRM" })).toBeDisabled();
  });

  it("desligar sem contatos fora não pergunta", async () => {
    const props = setup({ summary: [] });
    await userEvent.click(screen.getByRole("switch", { name: "Contatos fora do CRM" }));
    expect(props.onToggle).toHaveBeenCalledWith(false);
  });

  it("dica da Carteira só com 2+ números e a Carteira desligada", () => {
    setup({ memberScopeOn: false, whatsappCount: 2 });
    expect(screen.getByRole("note")).toHaveTextContent(/Carteira por responsável/);
  });

  it("sem dica com a Carteira ligada ou um número só", () => {
    setup({ memberScopeOn: true, whatsappCount: 3 });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("ajuda curta abre e lista o que não dá para garantir", async () => {
    setup();
    expect(screen.queryByText(/Cartões já enviados no Telegram/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Como funciona e o que não dá para garantir" }));
    expect(screen.getByText(/Cartões já enviados no Telegram/)).toBeInTheDocument();
    expect(screen.getByText(/primeira mensagem de um número desconhecido/)).toBeInTheDocument();
  });

  it("ajuda completa: o que faz, não desfaz e o que não dá para garantir", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Como funciona e o que não dá para garantir" }));
    expect(screen.getByRole("heading", { name: "O que faz" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Não dá para desfazer" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "O que não dá para garantir" })).toBeInTheDocument();
    expect(screen.getByText(/webhooks e integrações/)).toBeInTheDocument();
    expect(screen.getByText(/destinatários de campanhas/)).toBeInTheDocument();
    expect(screen.getByText(/Carteira por responsável desligada/)).toBeInTheDocument();
    expect(screen.getByText(/identidade dele naquele canal/)).toBeInTheDocument();
    expect(screen.getByText(/No WhatsApp do seu celular nada muda/)).toBeInTheDocument();
  });

  it("número da Meta no resumo: sem finais, com a nota do canal", () => {
    setup({
      summary: [{ channelConfigId: "m", label: "Instagram", ownerNames: [], count: 2, kind: "instagram", last4: [] }],
      policy: { whoCan: "owner", adminSees: "countAndLast4" },
    });
    expect(screen.getByText("Instagram")).toBeInTheDocument();
    expect(screen.getByText("Reconhecidos pela conta da pessoa no canal, sem telefone.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver finais dos telefones" })).not.toBeInTheDocument();
  });

  it("módulo desligado com contatos fora: mostra o resumo e que dá para devolver", () => {
    setup({ enabled: false });
    expect(screen.getByText("Hoje: 15 contatos fora do CRM em 2 números.")).toBeInTheDocument();
    expect(screen.getByText(/dá para devolver os que já saíram/)).toBeInTheDocument();
  });
});

describe("PrivateContactsPanelView", () => {
  const groups = [
    { channelConfigId: "a", label: "WhatsApp ····5729", isOwner: true, rows: [{ _id: "r1", phone: "5581999991234", setAt: new Date(2026, 11, 15, 12).getTime() }] },
  ];

  it("linha da Meta mostra o rótulo, sem telefone", () => {
    const meta = [
      { channelConfigId: "m", label: "Instagram", isOwner: true, kind: "instagram" as const, rows: [{ _id: "r9", phone: "", setAt: new Date(2026, 11, 15, 12).getTime(), kind: "instagram" as const, displayLabel: "Contato do Instagram" }] },
    ];
    render(<PrivateContactsPanelView groups={meta} moduleOn onReturn={() => {}} onAdd={() => {}} />);
    expect(screen.getByText("Contato do Instagram")).toBeInTheDocument();
    expect(screen.getByText("desde 15/12/2026")).toBeInTheDocument();
  });

  it("a ajuda também está na lista pessoal", async () => {
    render(<PrivateContactsPanelView groups={[]} moduleOn onReturn={() => {}} onAdd={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Como funciona e o que não dá para garantir" }));
    expect(screen.getByText(/Cartões já enviados no Telegram/)).toBeInTheDocument();
  });

  it("lista o telefone formatado, desde quando e Voltar com confirmação", async () => {
    const onReturn = vi.fn();
    render(<PrivateContactsPanelView groups={groups} moduleOn onReturn={onReturn} onAdd={() => {}} />);
    expect(screen.getByText("+55 (81) 99999-1234")).toBeInTheDocument();
    expect(screen.getByText("desde 15/12/2026")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(screen.getByText("As próximas mensagens voltam a entrar. O histórico apagado não volta.")).toBeInTheDocument();
    expect(onReturn).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Devolver ao CRM" }));
    expect(onReturn).toHaveBeenCalledWith({ _id: "r1" });
  });

  it("Voltar: a confirmação só fecha depois que o servidor respondeu, com a linha ocupada e sem toque duplo", async () => {
    let resolve!: () => void;
    const onReturn = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    render(<PrivateContactsPanelView groups={groups} moduleOn onReturn={onReturn} onAdd={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    const confirm = screen.getByRole("button", { name: "Devolver ao CRM" });
    await userEvent.click(confirm);
    expect(onReturn).toHaveBeenCalledTimes(1);
    // Ainda aberta e travada enquanto a mutation não termina.
    expect(screen.getByText("As próximas mensagens voltam a entrar. O histórico apagado não volta.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await act(async () => resolve());
    expect(screen.queryByText("As próximas mensagens voltam a entrar. O histórico apagado não volta.")).not.toBeInTheDocument();
  });

  it("vazio: uma frase de explicação e o botão de adicionar", () => {
    render(<PrivateContactsPanelView groups={[]} moduleOn onReturn={() => {}} onAdd={() => {}} />);
    expect(screen.getByText("Nenhum contato fora do CRM")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adicionar número" })).toBeInTheDocument();
  });

  it("módulo desligado com linhas: avisa, mantém Voltar e esconde Adicionar", () => {
    render(<PrivateContactsPanelView groups={groups} moduleOn={false} onReturn={() => {}} onAdd={() => {}} />);
    expect(screen.getByRole("note")).toHaveTextContent(/dá para devolver contatos, mas não para tirar novos/);
    expect(screen.getByRole("button", { name: "Voltar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adicionar número" })).not.toBeInTheDocument();
  });
});
