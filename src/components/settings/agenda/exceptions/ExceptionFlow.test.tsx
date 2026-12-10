import { describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ClosureResult } from "@/lib/agendaClosure";
import { ExceptionFlow, type ExceptionApi, type ExceptionFlowProps } from "./ExceptionFlow";

const TODAY = "2026-12-07";
const resources = [
  { _id: "r1", name: "Sala 1", kind: "room" as const },
  { _id: "p1", name: "Dra. Ana", kind: "person" as const },
];

const result = (over: Partial<ClosureResult> = {}): ClosureResult => ({
  mode: "preview", dates: [TODAY], affected: 0, reallocated: 0, conflicts: 0, pending: 0, simulated: 0, capped: false, removed: 0, restorable: 0, items: [], ...over,
});
const line = (over: Record<string, unknown> = {}) => ({
  appointmentId: "a1", resourceIds: ["r1"], resourceNames: ["Sala 1"], startTime: Date.UTC(2026, 11, 7, 13, 0), localDate: TODAY,
  serviceName: "Sessão", contactName: "Maria", outcome: "reallocated" as const, toResourceName: "Sala 2", suggestions: [], ...over,
});

function setup(over: Partial<ExceptionFlowProps> = {}, api?: Partial<ExceptionApi>) {
  const fake: ExceptionApi = {
    previewClose: vi.fn().mockResolvedValue(result()),
    close: vi.fn().mockResolvedValue(result({ mode: "commit" })),
    ...api,
  };
  const props: ExceptionFlowProps = {
    api: fake, tz: "America/Sao_Paulo", today: TODAY, resources, access: { canEdit: true, canManage: true }, run: undefined,
    onRunId: vi.fn(), onClose: vi.fn(), onOpenPending: vi.fn(), ...over,
  };
  render(<ExceptionFlow {...props} />);
  return { api: fake, props };
}

const pick = (label: string) => fireEvent.click(screen.getByRole("radio", { name: new RegExp(label) }));
const chooseResource = (id: string) => fireEvent.change(screen.getByLabelText("Sala, profissional ou equipamento"), { target: { value: id } });
const review = () => fireEvent.click(screen.getByRole("button", { name: "Ver o que muda" }));

describe("ExceptionFlow: formulário", () => {
  it("o formulário só mostra o resto depois de escolher o tipo, com uma frase para cada tipo", () => {
    setup();
    expect(screen.getByText("O dia inteiro fica fechado: ninguém marca horário.")).toBeInTheDocument();
    expect(screen.getByText(/Troca o horário normal só nesses dias/)).toBeInTheDocument();
    expect(screen.getByText(/Soma um horário ao horário normal/)).toBeInTheDocument();
    expect(screen.getByText(/Fecha só um trecho do dia/)).toBeInTheDocument();
    expect(screen.queryByText("Para quem vale")).toBeNull();
    pick("Fechar");
    expect(screen.getByText("Para quem vale")).toBeInTheDocument();
  });

  it("erro de formulário aparece e não chama o servidor", () => {
    const { api } = setup();
    review();
    expect(screen.getByRole("alert")).toHaveTextContent("Escolha o que você quer fazer.");
    pick("Fechar");
    review();
    expect(screen.getByRole("alert")).toHaveTextContent("Escolha o recurso.");
    expect(api.previewClose).not.toHaveBeenCalled();
  });

  it("horário especial exige horário válido (mensagem do servidor)", () => {
    const { api } = setup();
    pick("Horário especial");
    chooseResource("p1");
    fireEvent.change(screen.getByLabelText("Fim do horário 1"), { target: { value: "08:00" } });
    review();
    expect(screen.getByRole("alert")).toHaveTextContent("O fim do turno precisa ser depois do início");
    expect(api.previewClose).not.toHaveBeenCalled();
  });
});

describe("ExceptionFlow: exceção já existente", () => {
  const rows = [
    { id: "c", localDate: TODAY, kind: "custom", scopeType: "resource", resourceId: "r1" },
    { id: "x", localDate: "2026-12-08", kind: "closed", scopeType: "resource", resourceId: "r1" },
  ] as never;
  it("avisa que o horário especial se soma ao que já existe", () => {
    setup({ rows });
    pick("Horário especial");
    chooseResource("r1");
    expect(screen.getByText(/Já existe horário especial neste dia: os horários se somam/)).toBeInTheDocument();
  });
  it("avisa que o dia está fechado para o alvo", () => {
    setup({ rows });
    pick("Dia extra");
    chooseResource("r1");
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-12-08" } });
    expect(screen.getByText(/Este dia está fechado para Sala 1/)).toBeInTheDocument();
  });
});

describe("ExceptionFlow: permissão edit × manage", () => {
  it("manage escolhe um recurso, um tipo ou a agenda inteira", () => {
    setup();
    pick("Fechar");
    const group = screen.getByRole("radiogroup", { name: "Para quem vale" });
    expect(group).toHaveTextContent("Um recurso");
    expect(group).toHaveTextContent("Um tipo");
    expect(group).toHaveTextContent("Toda a agenda");
  });

  it("edit só age sobre um recurso: sem opções de agenda inteira ou tipo, e a folha explica", () => {
    setup({ access: { canEdit: true, canManage: false } });
    pick("Fechar");
    expect(screen.queryByRole("radiogroup", { name: "Para quem vale" })).toBeNull();
    expect(screen.queryByText("Toda a agenda")).toBeNull();
    expect(screen.queryByText("Um tipo")).toBeNull();
    expect(screen.getByText(/permissão de gerenciar a agenda/)).toBeInTheDocument();
    expect(screen.getByLabelText("Sala, profissional ou equipamento")).toBeInTheDocument();
  });

  it("bloquear intervalo não oferece a agenda inteira nem para manage", () => {
    setup();
    pick("Bloquear intervalo");
    expect(screen.getByRole("radiogroup", { name: "Para quem vale" })).not.toHaveTextContent("Toda a agenda");
  });
});

describe("ExceptionFlow: prévia, confirmação e expectedAffected", () => {
  it("pede a prévia, mostra o que acontece com cada um e grava com expectedAffected e aceite", async () => {
    const items = [line(), line({ appointmentId: "a2", contactName: "João", outcome: "conflict" })];
    const { api, props } = setup(
      {},
      {
        previewClose: vi.fn().mockResolvedValue(result({ affected: 5, reallocated: 3, conflicts: 2, simulated: 5, items })),
        close: vi.fn().mockResolvedValue(result({ mode: "commit", affected: 5, reallocated: 3, conflicts: 2 })),
      }
    );
    pick("Fechar");
    chooseResource("r1");
    fireEvent.change(screen.getByLabelText("Observação (opcional)"), { target: { value: "  Obra  " } });
    review();
    expect(await screen.findByText("5 horários marcados em Sala 1 neste período")).toBeInTheDocument();
    expect(api.previewClose).toHaveBeenCalledWith({ resourceId: "r1", fromLocalDate: TODAY, toLocalDate: TODAY, kind: "closed" });
    expect(screen.getByText("Muda para Sala 2")).toBeInTheDocument();
    expect(screen.getByText("Fica sem lugar")).toBeInTheDocument();
    expect(screen.getByText("Os clientes não são avisados automaticamente.")).toBeInTheDocument();
    expect(api.close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Gravar mesmo assim" }));
    await waitFor(() => expect(api.close).toHaveBeenCalledTimes(1));
    expect(api.close).toHaveBeenCalledWith(
      { resourceId: "r1", fromLocalDate: TODAY, toLocalDate: TODAY, kind: "closed" },
      { expectedAffected: 5, acceptAffected: true, reason: "Obra" }
    );
    expect(props.onRunId).toHaveBeenCalledWith(null);
    expect(await screen.findByText("Fechamento concluído: 3 mudaram de lugar e 2 ficaram sem lugar.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ver pendências" })).toBeInTheDocument();
  });

  it("sem afetados: botão simples, expectedAffected 0 e sem aceite", async () => {
    const { api } = setup();
    pick("Fechar");
    chooseResource("r1");
    review();
    expect(await screen.findByText("Nenhum horário marcado é afetado.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gravar exceção" }));
    await waitFor(() => expect(api.close).toHaveBeenCalled());
    expect(api.close).toHaveBeenCalledWith(expect.anything(), { expectedAffected: 0, acceptAffected: false });
  });

  it("depois de gravar, a confirmação fica na própria folha (um toast cobria o 'Fechar' no celular)", async () => {
    setup();
    pick("Fechar");
    chooseResource("r1");
    review();
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Gravar exceção" }));
    expect((await screen.findByText("Exceção gravada")).getAttribute("role")).toBe("status");
  });

  it("horário especial manda os minutos na prévia e no commit", async () => {
    const { api } = setup();
    pick("Horário especial");
    chooseResource("p1");
    fireEvent.change(screen.getByLabelText("Início do horário 1"), { target: { value: "08:00" } });
    fireEvent.change(screen.getByLabelText("Fim do horário 1"), { target: { value: "13:00" } });
    review();
    await screen.findByText("Nenhum horário marcado é afetado.");
    expect(api.previewClose).toHaveBeenCalledWith({ resourceId: "p1", fromLocalDate: TODAY, toLocalDate: TODAY, kind: "custom", intervals: [{ startMin: 480, endMin: 780 }] });
    fireEvent.click(screen.getByRole("button", { name: "Gravar exceção" }));
    await waitFor(() => expect(api.close).toHaveBeenCalled());
    expect((api.close as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ kind: "custom", intervals: [{ startMin: 480, endMin: 780 }] });
  });

  it("agenda inteira (manage): vai sem recurso e a prévia diz que ninguém é realocado", async () => {
    const items = [line({ outcome: "conflict", toResourceName: undefined })];
    const { api } = setup({}, { previewClose: vi.fn().mockResolvedValue(result({ affected: 1, conflicts: 1, simulated: 1, items })) });
    pick("Fechar");
    fireEvent.click(screen.getByRole("radio", { name: "Toda a agenda" }));
    review();
    expect(await screen.findByText("1 horário marcado na agenda inteira neste período")).toBeInTheDocument();
    expect(api.previewClose).toHaveBeenCalledWith({ fromLocalDate: TODAY, toLocalDate: TODAY, kind: "closed" });
  });

  it("'A situação mudou': refaz a prévia, avisa e só grava de novo com a contagem nova", async () => {
    const previewClose = vi.fn().mockResolvedValueOnce(result({ affected: 2, conflicts: 2, simulated: 2, items: [line({ outcome: "conflict" })] })).mockResolvedValueOnce(result({ affected: 3, conflicts: 3, simulated: 3, items: [line({ outcome: "conflict" })] }));
    const close = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError("A situação mudou desde a prévia. Confira de novo antes de confirmar."))
      .mockResolvedValueOnce(result({ mode: "commit", affected: 3, conflicts: 3 }));
    const { api } = setup({}, { previewClose, close });
    pick("Fechar");
    chooseResource("r1");
    review();
    await screen.findByText("2 horários marcados em Sala 1 neste período");
    fireEvent.click(screen.getByRole("button", { name: "Gravar mesmo assim" }));
    expect(await screen.findByText("A situação mudou, confira de novo.")).toBeInTheDocument();
    expect(await screen.findByText("3 horários marcados em Sala 1 neste período")).toBeInTheDocument();
    expect(api.previewClose).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Gravar mesmo assim" }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect(close.mock.calls[1][1]).toMatchObject({ expectedAffected: 3, acceptAffected: true });
  });

  it("erro do servidor aparece com a mensagem dele e nada some", async () => {
    const close = vi.fn().mockRejectedValue(new ConvexError("Esse recurso está arquivado."));
    setup({}, { close });
    pick("Fechar");
    chooseResource("r1");
    review();
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Gravar exceção" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Esse recurso está arquivado.");
    expect(screen.getByRole("button", { name: "Gravar exceção" })).toBeEnabled();
  });

  it("erro na prévia deixa tentar de novo e voltar ao formulário", async () => {
    const previewClose = vi.fn().mockRejectedValueOnce(new ConvexError("Há exceções demais nesse período. Revise os fechamentos.")).mockResolvedValueOnce(result());
    setup({}, { previewClose });
    pick("Fechar");
    chooseResource("r1");
    review();
    expect(await screen.findByText("Há exceções demais nesse período. Revise os fechamentos.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Gravar exceção" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Nenhum horário marcado é afetado.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mudar a exceção" }));
    expect(screen.getByRole("button", { name: "Ver o que muda" })).toBeInTheDocument();
  });

  it("fechamento em lotes: acompanha o andamento e oferece a fila de pendências no fim", async () => {
    const close = vi.fn().mockResolvedValue(result({ mode: "commit", affected: 40, runId: "run1" }));
    const { props } = setup({}, { close, previewClose: vi.fn().mockResolvedValue(result({ affected: 40, conflicts: 40, simulated: 40, items: [] })) });
    pick("Fechar");
    chooseResource("r1");
    review();
    await screen.findByText(/40 horários marcados/);
    fireEvent.click(screen.getByRole("button", { name: "Gravar mesmo assim" }));
    await waitFor(() => expect(props.onRunId).toHaveBeenCalledWith("run1"));
  });
});

describe("ExceptionFlow: andamento do lote", () => {
  const committedProps = async (run: ExceptionFlowProps["run"]) => {
    const close = vi.fn().mockResolvedValue(result({ mode: "commit", affected: 40, conflicts: 0, runId: "run1" }));
    const api: ExceptionApi = { previewClose: vi.fn().mockResolvedValue(result({ affected: 40, conflicts: 40, simulated: 40 })), close };
    const props: ExceptionFlowProps = { api, tz: "America/Sao_Paulo", today: TODAY, resources, access: { canEdit: true, canManage: true }, run, onRunId: vi.fn(), onClose: vi.fn(), onOpenPending: vi.fn() };
    const view = render(<ExceptionFlow {...props} />);
    pick("Fechar");
    chooseResource("r1");
    review();
    await screen.findByText(/40 horários marcados/);
    fireEvent.click(screen.getByRole("button", { name: "Gravar mesmo assim" }));
    await screen.findByText(/Os clientes não são avisados/);
    return { view, props };
  };
  const runRow = (over: Record<string, unknown>) => ({ status: "running", total: 40, totalIsPartial: false, processed: 15, reallocated: 0, conflicts: 15, failed: 0, ...over }) as NonNullable<ExceptionFlowProps["run"]>;

  it("em andamento mostra a barra", async () => {
    await committedProps(runRow({}));
    expect(screen.getByText("Tratando os horários… 15 de 40")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "38");
  });
  it("não terminou por inteiro: avisa e leva à fila", async () => {
    const { props } = await committedProps(runRow({ status: "failed", truncated: true }));
    expect(screen.getByText(/não terminou por inteiro/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver pendências" }));
    expect(props.onOpenPending).toHaveBeenCalled();
  });
});
