import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ignoreDialogModel, type IgnorePreview } from "@/lib/privateContactsUi";
import { IgnoreChatDialogView } from "./IgnoreChatDialog";
import { BulkIgnoreDialogView } from "./BulkIgnoreDialog";
import { bulkIgnoreModel, bulkIgnoreSummary } from "@/lib/privateContactsUi";

const preview = (over: Partial<IgnorePreview> = {}): IgnorePreview => ({
  allowed: true,
  alreadyIgnored: false,
  channelLabel: "WhatsApp ····5729",
  phoneLast4: "••• 4321",
  messageCount: 214,
  conversationsToDelete: 1,
  leadWillBeDeleted: false,
  contactWillBeDeleted: false,
  openDeal: null,
  aiHandled: false,
  campaignOrAdOrigin: false,
  conversationOnOtherNumber: false,
  mixedHistoryPossible: false,
  ...over,
});

function setup(p: IgnorePreview | null | undefined) {
  const onClose = vi.fn();
  const onConfirm = vi.fn();
  render(<IgnoreChatDialogView open onClose={onClose} model={ignoreDialogModel(p, "Marina")} onConfirm={onConfirm} />);
  return { onClose, onConfirm };
}

describe("IgnoreChatDialogView", () => {
  it("permitido: linhas, avisos só os verdadeiros e botão travado até o aceite", async () => {
    const { onConfirm } = setup(preview({ openDeal: { stageName: "Proposta enviada" }, aiHandled: true }));
    expect(screen.getByRole("dialog", { name: "Tirar Marina do CRM?" })).toBeInTheDocument();
    expect(screen.getByText("Cerca de 214 mensagens e arquivos desta conversa serão apagados do CRM.")).toBeInTheDocument();
    expect(screen.getByText("Novas mensagens deste contato neste número (WhatsApp ····5729) não entram mais aqui.")).toBeInTheDocument();
    expect(screen.getByText("No WhatsApp do seu celular nada muda.")).toBeInTheDocument();
    expect(screen.getByText("Este contato tem um negócio em “Proposta enviada”. Ele sai do funil.")).toBeInTheDocument();
    expect(screen.getByText("A IA estava atendendo esta conversa.")).toBeInTheDocument();
    expect(screen.queryByText(/campanha ou anúncio/)).not.toBeInTheDocument();

    const confirm = screen.getByRole("button", { name: "Tirar do CRM" });
    expect(confirm).toBeDisabled();
    await userEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    await userEvent.click(screen.getByLabelText("Entendi que não dá para desfazer"));
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByLabelText("Entendi que não dá para desfazer"));
    expect(confirm).toBeDisabled();
  });

  it("sem avisos verdadeiros não mostra a lista de avisos", () => {
    setup(preview());
    expect(screen.queryByRole("list", { name: "Avisos" })).not.toBeInTheDocument();
  });

  it("recusado: só o motivo e Entendi, sem aceite nem botão destrutivo", async () => {
    const { onClose } = setup(preview({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número." }));
    expect(screen.getByText("Você não pode tirar contatos do CRM neste número.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Entendi que não dá para desfazer")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tirar do CRM" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Cerca de/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
    // Um só botão no rodapé ("Entendi"); o "x" do topo da folha continua sendo "Fechar".
    await userEvent.click(screen.getByRole("button", { name: "Entendi" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("já fora do CRM: avisa e só tem Entendi", () => {
    setup(preview({ alreadyIgnored: true }));
    expect(screen.getByText("Este contato já está fora do CRM neste número.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tirar do CRM" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entendi" })).toBeInTheDocument();
  });

  it("prévia nula: não foi possível carregar", () => {
    setup(null);
    expect(screen.getByText("Não foi possível carregar.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tirar do CRM" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entendi" })).toBeInTheDocument();
  });

  it("carregando: esqueleto e nada destrutivo", () => {
    setup(undefined);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("button", { name: "Tirar do CRM" })).not.toBeInTheDocument();
  });
});

describe("BulkIgnoreDialogView", () => {
  it("uma confirmação para N conversas, recusas listadas e aceite obrigatório", async () => {
    const refused = preview({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número." });
    const model = bulkIgnoreModel(bulkIgnoreSummary([preview({ messageCount: 100 }), preview({ messageCount: 50 }), refused]));
    const onConfirm = vi.fn();
    render(<BulkIgnoreDialogView open onClose={() => {}} model={model} onConfirm={onConfirm} />);
    expect(screen.getByRole("dialog", { name: "Tirar 2 contatos do CRM?" })).toBeInTheDocument();
    expect(screen.getByText(/2 conversas serão apagadas do CRM, com cerca de 150 mensagens/)).toBeInTheDocument();
    expect(screen.getByText("1 conversa: Você não pode tirar contatos do CRM neste número.")).toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "Tirar 2 do CRM" });
    expect(confirm).toBeDisabled();
    await userEvent.click(screen.getByLabelText("Entendi que não dá para desfazer"));
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("nada elegível: só Entendi", () => {
    const model = bulkIgnoreModel(bulkIgnoreSummary([null]));
    render(<BulkIgnoreDialogView open onClose={() => {}} model={model} onConfirm={() => {}} />);
    expect(screen.getByText("Nada para tirar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Tirar/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entendi" })).toBeInTheDocument();
  });
});

describe("linha Tirar do CRM na folha Quem é …?", () => {
  it("aparece por último, separada, só quando passada, e abre a confirmação pelo clique", async () => {
    const { ContactRelationSheet, RelationSheetRow } = await import("@/components/contacts/ContactRelationSheet");
    const { OutOfCrmIcon } = await import("./outOfCrmIcon");
    const onIgnore = vi.fn();
    const { rerender } = render(
      <ContactRelationSheet open onClose={() => {}} name="Marina" current={undefined} mode="notCustomer" onSelect={() => {}} />
    );
    expect(screen.queryByText("Tirar do CRM")).not.toBeInTheDocument();
    rerender(
      <ContactRelationSheet
        open
        onClose={() => {}}
        name="Marina"
        current={undefined}
        mode="notCustomer"
        onSelect={() => {}}
        extraRow={<RelationSheetRow icon={OutOfCrmIcon} label="Tirar do CRM" phrase="O CRM para de guardar a conversa" tone="danger" onClick={onIgnore} />}
      />
    );
    expect(screen.getByText("O CRM para de guardar a conversa")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Tirar do CRM/ }));
    expect(onIgnore).toHaveBeenCalledTimes(1);
  });
});
