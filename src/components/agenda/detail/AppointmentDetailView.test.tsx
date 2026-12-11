import { describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/test/render";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppointmentDetailView, type AppointmentDetailViewProps } from "./AppointmentDetailView";
import { CancelDialog } from "./AppointmentDetailPanel";
import { NextAppointmentChipView } from "./NextAppointmentChip";
import { AppointmentsBlockView } from "./AppointmentsBlockInner";

const HOUR = 3_600_000;
const NOW = Date.now();
const appointment = (over: Record<string, unknown> = {}) => ({
  status: "scheduled",
  origin: "staff",
  serviceName: "Sessão",
  startTime: NOW + 24 * HOUR,
  endTime: NOW + 25 * HOUR,
  contactName: "Maria",
  resources: [{ name: "Sala 1" }],
  createdAt: NOW - HOUR,
  ...over,
});

function setup(over: Partial<AppointmentDetailViewProps> = {}, appt: Record<string, unknown> = {}) {
  const onAction = vi.fn();
  renderWithRouter(
    <AppointmentDetailView
      appointment={appointment(appt) as never}
      openConflicts={0}
      tz="America/Sao_Paulo"
      now={NOW}
      canEdit
      busy={false}
      proposalBroken={false}
      undoUnavailable={false}
      onAction={onAction}
      {...over}
    />
  );
  return { onAction };
}

describe("AppointmentDetailView: sem lugar", () => {
  it("recurso com allocated:false tira Confirmar/Chegou; alocado mantém", () => {
    setup({}, { resources: [{ name: "Sala 1", allocated: false }] });
    expect(screen.queryByRole("button", { name: "Confirmar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chegou" })).toBeNull();
  });
  it("alocado: oferece Confirmar", () => {
    setup({}, { resources: [{ name: "Sala 1", allocated: true }] });
    expect(screen.getByRole("button", { name: "Confirmar" })).toBeInTheDocument();
  });
  it("grupo com irmão sem lugar: sem Aprovar e com o aviso", () => {
    setup({ partyNeedsResolve: true }, { status: "pending_approval" });
    expect(screen.getByRole("link", { name: "Abrir pendências" })).toHaveAttribute("href", "/app/calendario?pendencias=1");
    expect(screen.queryByRole("button", { name: "Aprovar" })).toBeNull();
    expect(screen.getByText(/Resolva esse conflito na fila de pendências/)).toBeInTheDocument();
  });
});

describe("AppointmentDetailView: Desfazer do que veio de uma confirmação no WhatsApp (C1)", () => {
  it("criado pela confirmação: mostra o aviso e 'Desfazer'; o clique chama o desfazer", async () => {
    const onUndoHumanConfirm = vi.fn();
    setup({ humanUndo: "created", onUndoHumanConfirm }, { origin: "human_message" });
    expect(screen.getByText(/marcou este horário a partir de uma confirmação no WhatsApp/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Desfazer \(veio de uma confirmação no WhatsApp\)/ }));
    expect(onUndoHumanConfirm).toHaveBeenCalledTimes(1);
  });
  it("aprovado pelo sistema: 'Desfazer a aprovação'; sem janela ou sem permissão: nada", async () => {
    setup({ humanUndo: "approved", onUndoHumanConfirm: vi.fn() });
    expect(screen.getByRole("button", { name: "Desfazer a aprovação" })).toBeInTheDocument();
  });
  it("sem permissão de editar ou fora da janela, não aparece", () => {
    setup({ humanUndo: "created", onUndoHumanConfirm: vi.fn(), canEdit: false }, { origin: "human_message" });
    expect(screen.queryByText(/Desfazer \(veio/)).toBeNull();
  });
  it("ocupado desabilita o botão", () => {
    setup({ humanUndo: "created", onUndoHumanConfirm: vi.fn(), busy: true }, { origin: "human_message" });
    expect(screen.getByRole("button", { name: /Desfazer \(veio/ })).toBeDisabled();
  });
});

describe("AppointmentDetailView: Resolver (sem lugar)", () => {
  it("com needsAttention mostra Resolver e abre o resolvedor", async () => {
    const onResolve = vi.fn();
    setup({ onResolve, openConflicts: 1 }, { needsAttention: { code: "resource_closed" } });
    await userEvent.click(screen.getByRole("button", { name: "Resolver" }));
    expect(onResolve).toHaveBeenCalledTimes(1);
  });
  it("sem needsAttention nem conflito: nada de Resolver", () => {
    const onResolve = vi.fn();
    setup({ onResolve }, {});
    expect(screen.queryByRole("button", { name: "Resolver" })).toBeNull();
  });
  it("só leitura não vê Resolver", () => {
    setup({ onResolve: vi.fn(), canEdit: false, openConflicts: 1 }, { needsAttention: { code: "resource_closed" } });
    expect(screen.queryByRole("button", { name: "Resolver" })).toBeNull();
  });
});

describe("AppointmentDetailView", () => {
  it("mostra dados, status, origem, recursos e histórico", () => {
    setup({}, { status: "confirmed" });
    expect(screen.getByText("Maria")).toBeInTheDocument();
    expect(screen.getByText("Confirmado")).toBeInTheDocument();
    expect(screen.getByText("Equipe")).toBeInTheDocument();
    expect(screen.getByText("Sala 1")).toBeInTheDocument();
    expect(screen.getByText(/Marcado \(Equipe\)/)).toBeInTheDocument();
  });

  it("mostra quem marcou e o ator das mudanças de status", () => {
    setup({}, { status: "completed", createdByName: "Link público", completedAt: NOW - 1000, statusActors: [{ status: "completed", at: NOW - 1000, actorName: "Ana" }] });
    expect(screen.getByText("Marcado por")).toBeInTheDocument();
    expect(screen.getAllByText("Link público").length).toBeGreaterThan(0);
    expect(screen.getByText(/Atendimento concluído por Ana/)).toBeInTheDocument();
    expect(screen.getByText(/Marcado por Link público/)).toBeInTheDocument();
  });

  it("confirmar dispara a ação de status", async () => {
    const { onAction } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onAction).toHaveBeenCalledWith("confirm");
  });

  it("Remarcar fica visível na barra (1 toque) e Cancelar é o primeiro item do menu", async () => {
    const { onAction } = setup({}, { status: "confirmed" });
    await userEvent.click(screen.getByRole("button", { name: "Remarcar" }));
    expect(onAction).toHaveBeenCalledWith("reschedule");
    await userEvent.click(screen.getByRole("button", { name: "Mais ações do horário" }));
    expect(screen.queryByRole("menuitem", { name: "Remarcar" })).toBeNull();
    expect(screen.getAllByRole("menuitem")[0]).toHaveAccessibleName("Cancelar horário");
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancelar horário" }));
    expect(onAction).toHaveBeenCalledWith("cancel");
  });

  it("a barra cabe em uma linha: sem quebra, no máximo dois botões de texto + o menu, rótulo curto com nome completo", () => {
    setup({}, { status: "pending_approval", origin: "ai" });
    const bar = screen.getByRole("group", { name: "Agendamento" });
    expect(bar.className).toMatch(/flex-nowrap/);
    expect(bar.className).not.toMatch(/flex-wrap/);
    expect(bar.querySelectorAll("button")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Aprovar proposta" })).toHaveTextContent(/^Aprovar$/);
  });

  it("proposta aguardando aprovação: aprovar visível e recusar no menu (primeiro item, perigo)", async () => {
    const { onAction } = setup({}, { status: "pending_approval", origin: "ai" });
    expect(screen.getByRole("button", { name: "Aprovar proposta" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mais ações do horário" }));
    await userEvent.click(screen.getAllByRole("menuitem")[0]);
    expect(onAction).toHaveBeenCalledWith("decline");
    expect(screen.getByText("A IA reservou este horário e aguarda você.")).toBeInTheDocument();
  });

  it("proposta vencida: avisa desde a abertura, esconde Aprovar e deixa Recusar proposta como ação principal", () => {
    setup({}, { status: "pending_approval", origin: "ai", startTime: NOW - HOUR, endTime: NOW });
    expect(screen.queryByRole("button", { name: "Aprovar proposta" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Proposta vencida: ficou sem resposta ou o horário já passou");
    const decline = screen.getByRole("button", { name: "Recusar proposta" });
    expect(decline.className).toMatch(/bg-semantic-error/);
  });

  it("proposta vencida: chip Vencida (texto, não só cor) e ações só Recusar proposta e Marcar de novo", async () => {
    const { onAction } = setup({}, { status: "pending_approval", origin: "ai", startTime: NOW - HOUR, endTime: NOW });
    expect(screen.getByText("Vencida")).toBeInTheDocument();
    expect(screen.queryByText("Aguardando aprovação")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mais ações do horário" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Marcar de novo" }));
    expect(onAction).toHaveBeenCalledWith("rebook");
  });

  it("marcada pelo servidor (proposal_expired) vale mesmo com horário futuro: nunca Aprovar", () => {
    setup({}, { status: "pending_approval", origin: "ai", needsAttention: { code: "proposal_expired" } });
    expect(screen.getByText("Vencida")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aprovar proposta" })).toBeNull();
    expect(screen.getByRole("button", { name: "Recusar proposta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar de novo" })).toBeInTheDocument();
  });

  it("proposta viva não oferece Marcar de novo", () => {
    setup({}, { status: "pending_approval", origin: "ai" });
    expect(screen.queryByRole("button", { name: "Marcar de novo" })).toBeNull();
  });

  it("aprovação que falhou (não vale mais): aviso e Recusar em destaque", () => {
    setup({ proposalBroken: true }, { status: "pending_approval", origin: "ai" });
    expect(screen.getByRole("alert")).toHaveTextContent("não vale mais");
    expect(screen.getByRole("button", { name: "Recusar proposta" }).className).toMatch(/bg-semantic-error/);
  });

  it("nenhuma ação some: tudo que `availableActions` oferece aparece como botão ou item do menu", async () => {
    setup({}, { status: "scheduled", startTime: NOW - 1000, endTime: NOW + HOUR });
    const visible = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
    await userEvent.click(screen.getByRole("button", { name: "Mais ações do horário" }));
    const names = [...visible, ...screen.getAllByRole("menuitem").map((m) => m.textContent)];
    for (const label of ["Confirmar", "Chegou", "Atendido", "Faltou", "Remarcar", "Trocar sala ou profissional", "Cancelar horário"]) expect(names).toContain(label);
  });

  it("quem só vê não tem ação nenhuma", () => {
    setup({ canEdit: false });
    expect(screen.queryByRole("button", { name: "Confirmar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mais ações do horário" })).toBeNull();
    expect(screen.getByText("Marcado")).toBeInTheDocument();
  });

  it("sem o que desfazer: esconde 'Desfazer' e explica", async () => {
    setup({ undoUnavailable: true }, { status: "cancelled", cancelledAt: NOW });
    expect(screen.getByText("Não há mais o que desfazer neste horário.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mais ações do horário" })).toBeNull();
  });

  it("cancelado com o que desfazer oferece 'Desfazer última mudança'", async () => {
    const { onAction } = setup({}, { status: "cancelled", cancelledAt: NOW });
    await userEvent.click(screen.getByRole("button", { name: "Mais ações do horário" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Desfazer última mudança" }));
    expect(onAction).toHaveBeenCalledWith("undo");
  });

  it("'Abrir conversa' só aparece quando há atalho", () => {
    const open = vi.fn();
    setup({ onOpenConversation: open });
    expect(screen.getByRole("button", { name: "Abrir conversa" })).toBeInTheDocument();
  });
});

describe("AppointmentDetailView: dia futuro, remarcação e alinhamento (celular)", () => {
  it("horário de outro dia: Confirmar sim, Chegou e Atendido não; no dia, sim", () => {
    setup({}, { startTime: NOW + 48 * HOUR, endTime: NOW + 49 * HOUR });
    expect(screen.getByRole("button", { name: "Confirmar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Chegou" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Atendido" })).toBeNull();
  });
  it("horário de hoje: Chegou em destaque, Atendido e Confirmar no menu", async () => {
    setup({}, { startTime: NOW, endTime: NOW + HOUR });
    expect(screen.getByRole("button", { name: "Chegou" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mais ações do horário" }));
    expect(screen.getByRole("menuitem", { name: "Atendido" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Confirmar" })).toBeInTheDocument();
  });
  it("'Remarcado para ...' é um botão que abre o outro agendamento; sem onOpen é só texto", async () => {
    const onOpen = vi.fn();
    setup({ rescheduleLinks: [{ text: "Remarcado para qui, 26/11 · 14:00", onOpen }] }, { status: "rescheduled" });
    await userEvent.click(screen.getByRole("button", { name: /Remarcado para qui, 26\/11 · 14:00/ }));
    expect(onOpen).toHaveBeenCalled();
  });
  it("link de remarcação sem como abrir vira texto", () => {
    setup({ rescheduleLinks: [{ text: "Remarcado de qua, 25/11 · 10:00" }] }, { status: "scheduled" });
    expect(screen.getByText("Remarcado de qua, 25/11 · 10:00").tagName).toBe("P");
  });
  it("'Abrir conversa' alinha à esquerda com o resto (sem o recuo do botão fantasma)", () => {
    setup({ onOpenConversation: () => undefined });
    expect(screen.getByRole("button", { name: "Abrir conversa" }).className).toContain("-ml-4");
  });
});

describe("AppointmentDetailView: grupo", () => {
  const AT = Date.UTC(2026, 11, 14, 21, 0);
  const party = { size: 3, siblings: [{ _id: "s1", shortName: "Ana", startTime: AT, status: "scheduled", isTitular: true }, { _id: "s2", shortName: "Acompanhante 2", startTime: AT, status: "scheduled", isTitular: false }] };
  it("'Grupo de N' com os irmãos visíveis tocáveis (44 px) que abrem o detalhe deles", async () => {
    const onOpenSibling = vi.fn();
    setup({ party, onOpenSibling } as never);
    expect(screen.getByRole("heading", { name: "Grupo de 3" })).toBeInTheDocument();
    const ana = screen.getByRole("button", { name: /Abrir o horário de Ana/ });
    expect(ana).toHaveTextContent("Ana · titular · 18:00");
    expect(ana.className).toContain("min-h-11");
    await userEvent.click(ana);
    expect(onOpenSibling).toHaveBeenCalledWith("s1");
  });
  it("sem grupo: nada", () => {
    setup({});
    expect(screen.queryByText(/^Grupo de/)).toBeNull();
  });
  it("grupo cujos irmãos o leitor não vê: mostra 'Grupo de N' sem lista", () => {
    setup({ party: { size: 2, siblings: [] } } as never);
    expect(screen.getByRole("heading", { name: "Grupo de 2" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Abrir o horário de/ })).toBeNull();
  });
});

describe("CancelDialog", () => {
  it("motivo é opcional e vai no confirmar", async () => {
    const onConfirm = vi.fn();
    render(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={null} />);
    await userEvent.type(screen.getByLabelText("Motivo (opcional)"), "viajou");
    await userEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(onConfirm).toHaveBeenCalledWith("viajou");
  });

  it("aviso ao cliente: diz o canal; 'Não avisar desta vez' manda notifyCustomer false", async () => {
    const onConfirm = vi.fn();
    render(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={{ willNotify: true, channel: "WhatsApp" }} />);
    expect(screen.getByText("O cliente será avisado pelo WhatsApp com uma mensagem automática.")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    expect(screen.getByText("O cliente não será avisado desta vez.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(onConfirm).toHaveBeenCalledWith("", false);
  });

  it("plano carregando: explica a espera com role=status (o confirmar desabilitado não fica mudo)", () => {
    render(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={() => undefined} notice={undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent("Verificando se o cliente será avisado…");
    // O Spinner renderiza um <div>: o contêiner não pode ser <p> (HTML inválido).
    expect(screen.getByRole("status").tagName).toBe("DIV");
  });

  it("plano carregando: o confirmar espera (o aviso não sai antes de a linha aparecer)", async () => {
    const onConfirm = vi.fn();
    const { rerender } = render(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={undefined} />);
    const confirm = screen.getByRole("button", { name: "Cancelar horário" });
    expect(confirm).toBeDisabled();
    await userEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    rerender(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={{ willNotify: true, channel: "WhatsApp" }} />);
    expect(screen.getByRole("button", { name: "Cancelar horário" })).toBeEnabled();
  });

  it("'Não avisar desta vez' zera ao reabrir a folha", async () => {
    const onConfirm = vi.fn();
    const notice = { willNotify: true, channel: "WhatsApp" };
    const { rerender } = render(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={notice} />);
    await userEvent.click(screen.getByLabelText("Não avisar desta vez"));
    rerender(<CancelDialog open={false} busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={notice} />);
    rerender(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={onConfirm} notice={notice} />);
    expect(screen.getByLabelText("Não avisar desta vez")).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    expect(onConfirm).toHaveBeenCalledWith("");
  });

  it("motivos novos do servidor (sem identidade, voltou ao horário conhecido, integração, erro) mostram o rótulo PT-BR dele", () => {
    for (const label of ["o contato não tem identificação neste canal do Instagram/Messenger", "o horário voltou ao que o cliente já conhecia antes do envio", "a integração (API/MCP) não pediu para avisar o cliente", "ocorreu um erro ao preparar o aviso"]) {
      const { unmount } = render(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={() => undefined} notice={{ willNotify: false, reason: "x", reasonLabel: label }} />);
      expect(screen.getByText(`O cliente não será avisado: ${label}.`)).toBeInTheDocument();
      unmount();
    }
  });

  it("aviso ao cliente: motivo de não avisar; org sem o aviso ligado não mostra nada", () => {
    const { rerender } = render(
      <CancelDialog open busy={false} onClose={() => undefined} onConfirm={() => undefined} notice={{ willNotify: false, reason: "no_conversation", reasonLabel: "o contato não tem conversa" }} />
    );
    expect(screen.getByText("O cliente não será avisado: o contato não tem conversa.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Não avisar desta vez")).toBeNull();
    rerender(<CancelDialog open busy={false} onClose={() => undefined} onConfirm={() => undefined} notice={{ willNotify: false, reason: "org_disabled" }} />);
    expect(screen.queryByText(/O cliente/)).toBeNull();
  });
});

describe("chip e bloco (aparência)", () => {
  it("chip mostra o rótulo e o '+N'", async () => {
    const onOpen = vi.fn();
    render(<NextAppointmentChipView label="Próximo: qui, 26/11 às 10:00" extra={2} onOpen={onOpen} />);
    const chip = screen.getByRole("button", { name: /Próximo: qui, 26\/11 às 10:00/ });
    expect(chip).toHaveTextContent("+2");
    await userEvent.click(chip);
    expect(onOpen).toHaveBeenCalled();
  });

  it("bloco lista próximos e recentes e oferece marcar só com permissão", async () => {
    const onBook = vi.fn();
    const rows = [{ _id: "a1", serviceName: "Sessão", startTime: NOW + HOUR, status: "scheduled" }];
    const { rerender } = render(
      <AppointmentsBlockView headingId="h" tz="America/Sao_Paulo" upcoming={rows} recent={[{ ...rows[0], _id: "a0", status: "completed" }]} loaded canBook onOpen={() => undefined} onBook={onBook} />
    );
    expect(screen.getByText("Próximos")).toBeInTheDocument();
    expect(screen.getByText("Recentes")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Marcar horário" }));
    expect(onBook).toHaveBeenCalled();
    rerender(<AppointmentsBlockView headingId="h" tz="America/Sao_Paulo" upcoming={[]} recent={[]} loaded canBook={false} onOpen={() => undefined} onBook={onBook} />);
    expect(screen.queryByRole("button", { name: "Marcar horário" })).toBeNull();
    expect(screen.getByText("Nenhum horário marcado")).toBeInTheDocument();
  });
});
