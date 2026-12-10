import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SupportTicketList } from "./SupportTicketList";
import { SupportTicketDetail, SupportTicketNotFound } from "./SupportTicketDetail";
import { SupportThread } from "./SupportThread";
import { SupportAttachmentList, SupportAttachmentPicker } from "./SupportAttachments";
import { SupportStatusBadge } from "./SupportStatusBadge";
import { NewTicketForm } from "./NewTicketForm";
import { EMPTY_DRAFT } from "@/lib/supportUi";
import type { SupportMessageView, SupportTicketView } from "./types";

const NOW = 1_700_000_000_000;

const ticket = (over: Partial<SupportTicketView> = {}): SupportTicketView => ({
  _id: "t1",
  number: 7,
  subject: "Não consigo conectar o WhatsApp",
  category: "problema",
  status: "waiting_customer",
  blockingWork: false,
  lastMessageAt: NOW - 5 * 60_000,
  lastMessagePreview: "Pode mandar um print?",
  unreadByCustomer: 0,
  isMine: true,
  createdByName: "Ana",
  ...over,
});

const msg = (over: Partial<SupportMessageView> = {}): SupportMessageView => ({
  _id: "m1",
  authorType: "user",
  authorName: "Ana",
  body: "Olá",
  createdAt: NOW,
  isMine: true,
  files: [],
  ...over,
});

function listProps(over: Partial<React.ComponentProps<typeof SupportTicketList>> = {}) {
  return {
    tickets: [ticket()],
    loading: false,
    now: NOW,
    selectedId: null,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    canSeeOrg: false,
    scope: "mine" as const,
    onScopeChange: vi.fn(),
    ...over,
  };
}

describe("SupportTicketList", () => {
  it("carregando mostra o estado de espera, sem lista nem vazio", () => {
    render(<SupportTicketList {...listProps({ loading: true, tickets: [] })} />);
    expect(screen.getByRole("status", { name: "Carregando chamados…" })).toBeInTheDocument();
    expect(screen.queryByText("Você ainda não abriu chamados")).toBeNull();
  });

  it("vazio convida a abrir o primeiro chamado", async () => {
    const onNew = vi.fn();
    render(<SupportTicketList {...listProps({ tickets: [], onNew })} />);
    expect(screen.getByText("Você ainda não abriu chamados")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: "Abrir chamado" });
    await userEvent.click(buttons[buttons.length - 1]);
    expect(onNew).toHaveBeenCalled();
  });

  it("com dados mostra número, assunto, prévia, status e tempo relativo", () => {
    render(<SupportTicketList {...listProps()} />);
    const row = screen.getByRole("button", { name: /Não consigo conectar/ });
    expect(row).toHaveTextContent("#7");
    expect(row).toHaveTextContent("Aguardando você");
    expect(row).toHaveTextContent("Pode mandar um print?");
    expect(row).toHaveTextContent("há 5 min");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("resposta não lida mostra o ponto com texto acessível", () => {
    render(<SupportTicketList {...listProps({ tickets: [ticket({ unreadByCustomer: 1 })] })} />);
    expect(screen.getByRole("img", { name: "1 chamado com resposta" })).toBeInTheDocument();
  });

  it("clicar numa linha seleciona o chamado e marca a linha aberta", async () => {
    const onSelect = vi.fn();
    const { rerender } = render(<SupportTicketList {...listProps({ onSelect })} />);
    await userEvent.click(screen.getByRole("button", { name: /Não consigo conectar/ }));
    expect(onSelect).toHaveBeenCalledWith("t1");
    rerender(<SupportTicketList {...listProps({ onSelect, selectedId: "t1" })} />);
    expect(screen.getByRole("button", { name: /Não consigo conectar/ })).toHaveAttribute("aria-current", "true");
  });

  it("o seletor Meus / Da empresa só aparece para admin da organização", async () => {
    const { unmount } = render(<SupportTicketList {...listProps({ canSeeOrg: false })} />);
    expect(screen.queryByRole("radiogroup", { name: "Quais chamados mostrar" })).toBeNull();
    unmount();
    const onScopeChange = vi.fn();
    render(<SupportTicketList {...listProps({ canSeeOrg: true, onScopeChange })} />);
    const group = screen.getByRole("radiogroup", { name: "Quais chamados mostrar" });
    await userEvent.click(within(group).getByRole("radio", { name: "Da empresa" }));
    expect(onScopeChange).toHaveBeenCalledWith("org");
  });

  it("na visão da empresa indica quem abriu o chamado dos colegas", () => {
    render(<SupportTicketList {...listProps({ canSeeOrg: true, scope: "org", tickets: [ticket({ isMine: false, createdByName: "Bruno" })] })} />);
    expect(screen.getByText("Aberto por Bruno")).toBeInTheDocument();
  });

  it("Carregar mais só com mais páginas", async () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(<SupportTicketList {...listProps()} />);
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
    rerender(<SupportTicketList {...listProps({ canLoadMore: true, onLoadMore })} />);
    await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });
});

function detailProps(over: Partial<React.ComponentProps<typeof SupportTicketDetail>> = {}) {
  return {
    ticket: ticket(),
    messages: [msg()],
    truncated: false,
    canReply: true,
    canClose: true,
    onNew: vi.fn(),
    onMarkResolved: vi.fn(),
    reply: "",
    onReplyChange: vi.fn(),
    onSend: vi.fn(),
    attachments: [],
    onPickFiles: vi.fn(),
    onRemoveFile: vi.fn(),
    ...over,
  };
}

describe("SupportTicketDetail", () => {
  it("mostra cabeçalho com número, assunto, status e categoria", () => {
    render(<SupportTicketDetail {...detailProps()} />);
    expect(screen.getByText("Chamado #7")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Não consigo conectar o WhatsApp" })).toBeInTheDocument();
    expect(screen.getByText("Aguardando você")).toBeInTheDocument();
    expect(screen.getByText("Problema")).toBeInTheDocument();
  });

  it("voltar só existe quando há onBack (celular)", async () => {
    const onBack = vi.fn();
    const { unmount } = render(<SupportTicketDetail {...detailProps()} />);
    expect(screen.queryByRole("button", { name: "Voltar para os chamados" })).toBeNull();
    unmount();
    render(<SupportTicketDetail {...detailProps({ onBack })} />);
    await userEvent.click(screen.getByRole("button", { name: "Voltar para os chamados" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("Marcar como resolvido pede confirmação no modal do app antes de encerrar", async () => {
    const onMarkResolved = vi.fn();
    render(<SupportTicketDetail {...detailProps({ onMarkResolved })} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Marcar como resolvido" }));
    expect(onMarkResolved).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Marcar como resolvido?" });
    await user.click(within(dialog).getByRole("button", { name: "Marcar como resolvido" }));
    expect(onMarkResolved).toHaveBeenCalledOnce();
  });

  it("cancelar a confirmação não encerra", async () => {
    const onMarkResolved = vi.fn();
    render(<SupportTicketDetail {...detailProps({ onMarkResolved })} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Marcar como resolvido" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Voltar" }));
    expect(onMarkResolved).not.toHaveBeenCalled();
  });

  it("encerrado fica somente leitura, com aviso e Abrir novo chamado", async () => {
    const onNew = vi.fn();
    render(<SupportTicketDetail {...detailProps({ ticket: ticket({ status: "closed" }), canReply: false, canClose: false, onNew })} />);
    expect(screen.queryByRole("textbox", { name: "Sua resposta" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Marcar como resolvido" })).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent("Este chamado foi encerrado");
    await userEvent.click(screen.getByRole("button", { name: "Abrir novo chamado" }));
    expect(onNew).toHaveBeenCalledOnce();
  });

  it("mensagens cortadas mostram o aviso", () => {
    render(<SupportTicketDetail {...detailProps({ truncated: true })} />);
    expect(screen.getByText("Mostrando as últimas mensagens deste chamado.")).toBeInTheDocument();
  });

  it("enviar a resposta chama onSend; vazio fica desabilitado", async () => {
    const onSend = vi.fn();
    const { rerender } = render(<SupportTicketDetail {...detailProps({ onSend, reply: "   " })} />);
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
    rerender(<SupportTicketDetail {...detailProps({ onSend, reply: "Segue o print" })} />);
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("anexo em envio bloqueia o Enviar", () => {
    render(
      <SupportTicketDetail
        {...detailProps({ reply: "oi", uploading: true, attachments: [{ key: "a", name: "a.png", size: 1, status: "uploading", progress: 0.3 }] })}
      />,
    );
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
    expect(screen.getByRole("progressbar", { name: "Enviando a.png" })).toHaveAttribute("aria-valuenow", "30");
  });

  it("chamado de colega (admin) mostra quem abriu", () => {
    render(<SupportTicketDetail {...detailProps({ ticket: ticket({ isMine: false, createdByName: "Bruno" }) })} />);
    expect(screen.getByText("Aberto por Bruno")).toBeInTheDocument();
  });
});

describe("SupportTicketNotFound", () => {
  it("diz que o chamado não foi encontrado e volta à lista", async () => {
    const onBack = vi.fn();
    render(<SupportTicketNotFound onBack={onBack} />);
    expect(screen.getByText("Chamado não encontrado")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ver meus chamados" }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("SupportThread", () => {
  it("separa quem escreve, o suporte (com nome) e as linhas de sistema", () => {
    render(
      <SupportThread
        messages={[
          msg({ _id: "a", body: "Minha dúvida" }),
          msg({ _id: "b", authorType: "support", authorName: "Carla (suporte)", isMine: false, body: "Já olho" }),
          msg({ _id: "c", authorType: "system", authorName: "HNBCRM", isMine: false, body: "O chamado foi reaberto." }),
        ]}
      />,
    );
    expect(screen.getByText("Carla (suporte)")).toBeInTheDocument();
    expect(screen.getByText("Minha dúvida").closest("li")).toHaveClass("justify-end");
    expect(screen.getByText("Já olho").closest("li")).toHaveClass("justify-start");
    expect(screen.getByText(/O chamado foi reaberto\./).closest("li")).toHaveClass("justify-center");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("texto é sempre texto puro (nada de HTML)", () => {
    render(<SupportThread messages={[msg({ body: "<b>oi</b>" })]} />);
    expect(screen.getByText("<b>oi</b>")).toBeInTheDocument();
  });
});

describe("SupportAttachmentList", () => {
  const files = [
    { fileId: "f1", name: "tela.png", mimeType: "image/png", size: 2048, url: "https://cdn/x.png" },
    { fileId: "f2", name: "nota.pdf", mimeType: "application/pdf", size: 4096, url: "https://cdn/y.pdf" },
    { fileId: "f3", name: "velho.txt", mimeType: "text/plain", size: 10, url: null },
  ];
  it("imagem abre no visualizador; outros arquivos viram link de download; sem URL fica indisponível", async () => {
    render(<SupportAttachmentList files={files} />);
    const link = screen.getByRole("link", { name: /nota\.pdf/ });
    expect(link).toHaveAttribute("href", "https://cdn/y.pdf");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("indisponível")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ver imagem tela.png" }));
    expect(screen.getByRole("dialog", { name: "tela.png" })).toBeInTheDocument();
  });
  it("sem arquivos não desenha nada", () => {
    const { container } = render(<SupportAttachmentList files={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SupportAttachmentPicker", () => {
  it("entrega os arquivos escolhidos e permite remover", async () => {
    const onPick = vi.fn();
    const onRemove = vi.fn();
    render(<SupportAttachmentPicker items={[{ key: "k1", name: "a.png", size: 1500, status: "done", progress: 1, fileId: "f" }]} onPick={onPick} onRemove={onRemove} />);
    const input = document.getElementById("support-attach") as HTMLInputElement;
    expect(input.accept).toContain("application/pdf");
    expect(input.accept).not.toContain("application/zip");
    const file = new File(["x"], "b.pdf", { type: "application/pdf" });
    await userEvent.upload(input, file);
    expect(onPick).toHaveBeenCalledWith([file]);
    await userEvent.click(screen.getByRole("button", { name: "Remover a.png" }));
    expect(onRemove).toHaveBeenCalledWith("k1");
    expect(screen.getByText("1/5")).toBeInTheDocument();
  });
  it("Anexar arquivo é um botão focável que abre o seletor com Enter e Espaço", async () => {
    render(<SupportAttachmentPicker items={[]} onPick={vi.fn()} onRemove={vi.fn()} />);
    const input = document.getElementById("support-attach") as HTMLInputElement;
    const click = vi.spyOn(input, "click").mockImplementation(() => {});
    const user = userEvent.setup();
    await user.tab();
    const button = screen.getByRole("button", { name: "Anexar arquivo" });
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(click).toHaveBeenCalledTimes(2);
  });
  it("com 5 anexos o campo fica desabilitado", () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, name: `${i}.png`, size: 1, status: "done" as const, progress: 1, fileId: `f${i}` }));
    render(<SupportAttachmentPicker items={items} onPick={vi.fn()} onRemove={vi.fn()} />);
    expect(document.getElementById("support-attach")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
  });
  it("mostra o erro de um envio que falhou", () => {
    render(<SupportAttachmentPicker items={[{ key: "k", name: "a.png", size: 1, status: "error", progress: 0, error: "Falhou." }]} onPick={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText("Falhou.")).toBeInTheDocument();
  });
});

describe("SupportStatusBadge", () => {
  it("usa os rótulos do backend", () => {
    render(
      <>
        <SupportStatusBadge status="open" />
        <SupportStatusBadge status="resolved" />
        <SupportStatusBadge status="closed" />
      </>,
    );
    expect(screen.getByText("Aguardando suporte")).toBeInTheDocument();
    expect(screen.getByText("Resolvido")).toBeInTheDocument();
    expect(screen.getByText("Encerrado")).toBeInTheDocument();
  });
});

describe("NewTicketForm", () => {
  const base = {
    draft: EMPTY_DRAFT,
    onChange: vi.fn(),
    errors: {},
    attachments: [],
    onPickFiles: vi.fn(),
    onRemoveFile: vi.fn(),
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
  };

  it("tem os campos, as cinco categorias e o aviso sobre dados técnicos", () => {
    render(<NewTicketForm {...base} />);
    expect(screen.getByLabelText("Assunto")).toHaveAttribute("maxlength", "120");
    expect(screen.getByLabelText("Mensagem")).toHaveAttribute("maxlength", "5000");
    const options = within(screen.getByLabelText("Categoria")).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["Escolha uma categoria", "Dúvida", "Problema", "Cobrança", "Sugestão", "Outro"]);
    expect(screen.getByRole("checkbox", { name: "Isso está me impedindo de trabalhar" })).not.toBeChecked();
    expect(screen.getByText(/página, versão do app e navegador/)).toHaveTextContent("nunca o conteúdo das suas conversas");
  });

  it("contador do assunto acompanha o texto", () => {
    render(<NewTicketForm {...base} draft={{ ...EMPTY_DRAFT, subject: "Erro" }} />);
    expect(screen.getByText("4/120")).toBeInTheDocument();
  });

  it("edição devolve o rascunho atualizado", async () => {
    const onChange = vi.fn();
    render(<NewTicketForm {...base} onChange={onChange} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Isso está me impedindo de trabalhar" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, blockingWork: true });
    await user.selectOptions(screen.getByLabelText("Categoria"), "cobranca");
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, category: "cobranca" });
  });

  it("mostra os erros de validação por campo", () => {
    render(<NewTicketForm {...base} errors={{ subject: "Informe o assunto do chamado.", body: "Escreva a sua mensagem.", category: "Escolha uma categoria." }} />);
    expect(screen.getByText("Informe o assunto do chamado.")).toBeInTheDocument();
    expect(screen.getByText("Escreva a sua mensagem.")).toBeInTheDocument();
    expect(screen.getAllByText("Escolha uma categoria.").length).toBeGreaterThan(0);
  });

  it("enviar chama onSubmit; anexo em envio bloqueia; cancelar chama onCancel", async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(<NewTicketForm {...base} onSubmit={onSubmit} onCancel={onCancel} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Enviar chamado" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onCancel).toHaveBeenCalledOnce();
    rerender(<NewTicketForm {...base} onSubmit={onSubmit} uploading />);
    expect(screen.getByRole("button", { name: "Enviar chamado" })).toBeDisabled();
  });
});
