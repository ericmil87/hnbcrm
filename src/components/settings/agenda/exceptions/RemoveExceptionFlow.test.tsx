import { describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ClosureResult } from "@/lib/agendaClosure";
import { closureRows, groupClosureRows } from "@/lib/agendaClosures";
import { RemoveExceptionFlow, removalScope, type RemoveExceptionApi, type RemoveExceptionFlowProps } from "./RemoveExceptionFlow";

const result = (over: Partial<ClosureResult> = {}): ClosureResult => ({
  mode: "preview", dates: ["2026-12-12"], affected: 0, reallocated: 0, conflicts: 0, pending: 0, simulated: 0, capped: false, removed: 0, restorable: 0, items: [], ...over,
});
const rows = closureRows(
  [
    { _id: "e1", localDate: "2026-12-12", mode: "extra", resourceId: "r1", intervals: [{ startMin: 540, endMin: 720 }], source: "manual" },
    { _id: "c1", localDate: "2026-12-14", mode: "closed", resourceId: "r1", source: "manual" },
    { _id: "o1", localDate: "2026-12-14", mode: "closed", source: "manual" },
    { _id: "k1", localDate: "2026-12-15", mode: "block", resourceKind: "room", intervals: [{ startMin: 720, endMin: 780 }], source: "manual" },
  ] as never,
  [{ _id: "r1", name: "Sala 1" }]
);
const row = (id: string) => rows.find((r) => r.id === id)!;

function setup(rowId: string, api: Partial<RemoveExceptionApi> = {}, over: Partial<RemoveExceptionFlowProps> = {}) {
  const fake: RemoveExceptionApi = {
    previewReopen: vi.fn().mockResolvedValue(result()),
    reopen: vi.fn().mockResolvedValue(result({ mode: "commit", removed: 1 })),
    ...api,
  };
  const props: RemoveExceptionFlowProps = {
    api: fake, row: row(rowId), rows, tz: "America/Sao_Paulo", resourceKind: "room", run: undefined, onRunId: vi.fn(), onClose: vi.fn(), onOpenPending: vi.fn(), ...over,
  };
  render(<RemoveExceptionFlow {...props} />);
  return { api: fake, props };
}

describe("removalScope", () => {
  it("manda o kind da linha (nunca o padrão closed) e o escopo certo", () => {
    expect(removalScope(row("e1"))).toEqual({ resourceId: "r1", fromLocalDate: "2026-12-12", toLocalDate: "2026-12-12", kind: "extra" });
    expect(removalScope(row("k1"))).toEqual({ resourceKind: "room", fromLocalDate: "2026-12-15", toLocalDate: "2026-12-15", kind: "block" });
    expect(removalScope(row("o1"))).toEqual({ fromLocalDate: "2026-12-14", toLocalDate: "2026-12-14", kind: "closed" });
  });
});

describe("RemoveExceptionFlow: linhas irmãs", () => {
  it("lista tudo o que sai e remove o escopo inteiro do dia", async () => {
    const two = closureRows(
      [
        { _id: "b1", localDate: "2026-12-12", mode: "block", resourceId: "r1", intervals: [{ startMin: 540, endMin: 600 }], source: "manual" },
        { _id: "b2", localDate: "2026-12-12", mode: "block", resourceId: "r1", intervals: [{ startMin: 720, endMin: 780 }], source: "manual" },
      ] as never,
      [{ _id: "r1", name: "Sala 1" }]
    );
    const merged = groupClosureRows(two, "2026-12-07")[0].rows[0];
    const api: RemoveExceptionApi = { previewReopen: vi.fn().mockResolvedValue(result()), reopen: vi.fn().mockResolvedValue(result({ mode: "commit", removed: 2 })) };
    render(<RemoveExceptionFlow api={api} row={merged} rows={two} tz="America/Sao_Paulo" resourceKind="room" run={undefined} onRunId={vi.fn()} onClose={vi.fn()} onOpenPending={vi.fn()} />);
    expect(await screen.findByText("Remove 2 bloqueios: 09:00–10:00 e 12:00–13:00")).toBeInTheDocument();
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    await waitFor(() => expect(api.reopen).toHaveBeenCalledWith(expect.objectContaining({ kind: "block", resourceId: "r1" }), expect.anything()));
  });
});

describe("RemoveExceptionFlow: dia que já passou e lista cortada", () => {
  it("'Esse período já passou' vira mensagem própria, sem repetir o texto técnico", async () => {
    setup("c1", { reopen: vi.fn().mockRejectedValue(new ConvexError("Esse período já passou.")) });
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Esse dia já passou: a exceção não pode mais ser removida.");
  });
  it("a mesma recusa na prévia (a folha abriu na virada do dia)", async () => {
    setup("c1", { previewReopen: vi.fn().mockRejectedValue(new ConvexError("Esse período já passou.")) });
    expect(await screen.findByText("Esse dia já passou: a exceção não pode mais ser removida.")).toBeInTheDocument();
  });
  it("com a lista cortada avisa que pode haver outras linhas do mesmo dia", async () => {
    setup("c1", {}, { listCapped: true });
    expect(await screen.findByText(/pode haver outras linhas do mesmo tipo neste dia/)).toBeInTheDocument();
  });
  it("lista completa não avisa", async () => {
    setup("c1");
    await screen.findByText("Nenhum horário marcado é afetado.");
    expect(screen.queryByText(/pode haver outras linhas/)).toBeNull();
  });
});

describe("RemoveExceptionFlow", () => {
  it("pede a prévia ao abrir com o kind da linha e remove com expectedAffected", async () => {
    const preview = result({ affected: 2, conflicts: 2, simulated: 2, items: [] });
    const { api, props } = setup("e1", { previewReopen: vi.fn().mockResolvedValue(preview) });
    expect(await screen.findByText(/2 horários marcados em Sala 1/)).toBeInTheDocument();
    expect(api.previewReopen).toHaveBeenCalledWith({ resourceId: "r1", fromLocalDate: "2026-12-12", toLocalDate: "2026-12-12", kind: "extra" });
    expect(screen.getByText(/Dia extra · Sala 1 · sáb, 12\/12 · 09:00–12:00/)).toBeInTheDocument();
    expect(screen.getByText(/Os clientes não são avisados automaticamente/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remover mesmo assim" }));
    await waitFor(() => expect(api.reopen).toHaveBeenCalled());
    expect(api.reopen).toHaveBeenCalledWith(expect.objectContaining({ kind: "extra" }), { expectedAffected: 2, acceptAffected: true });
    expect(await screen.findByText("Exceção removida")).toBeInTheDocument();
    expect(props.onRunId).toHaveBeenCalledWith(null);
  });

  it("sem afetados: botão simples sem aceite", async () => {
    const { api } = setup("c1");
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    await waitFor(() => expect(api.reopen).toHaveBeenCalled());
    expect(api.reopen).toHaveBeenCalledWith(expect.objectContaining({ kind: "closed", resourceId: "r1" }), { expectedAffected: 0, acceptAffected: false });
  });

  it("avisa antes de remover que a agenda inteira continua fechada no dia", async () => {
    setup("c1");
    expect(await screen.findByText("A agenda inteira continua fechada neste dia.")).toBeInTheDocument();
  });

  it.each([
    ["covered_by_org_closure", /A agenda inteira está fechada neste dia/],
    ["nothing_to_reopen", /Não há fechamento para reabrir/],
  ] as const)("reason %s do servidor vira aviso, não 'removida'", async (reason, text) => {
    setup("c1", { reopen: vi.fn().mockResolvedValue(result({ mode: "commit", removed: 0, reason })) });
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText("Exceção removida")).toBeNull();
  });

  it("'A situação mudou' refaz a prévia e remove de novo com a contagem nova", async () => {
    const previewReopen = vi.fn().mockResolvedValueOnce(result({ affected: 1, conflicts: 1, simulated: 1 })).mockResolvedValueOnce(result({ affected: 4, conflicts: 4, simulated: 4 }));
    const reopen = vi
      .fn()
      .mockRejectedValueOnce(new ConvexError("A situação mudou desde a prévia. Confira de novo antes de confirmar."))
      .mockResolvedValueOnce(result({ mode: "commit", removed: 1, affected: 4 }));
    setup("e1", { previewReopen, reopen });
    await screen.findByText(/1 horário marcado em Sala 1/);
    fireEvent.click(screen.getByRole("button", { name: "Remover mesmo assim" }));
    expect(await screen.findByText("A situação mudou, confira de novo.")).toBeInTheDocument();
    await screen.findByText(/4 horários marcados em Sala 1/);
    fireEvent.click(screen.getByRole("button", { name: "Remover mesmo assim" }));
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(2));
    expect(reopen.mock.calls[1][1]).toEqual({ expectedAffected: 4, acceptAffected: true });
  });

  it("erro do servidor aparece com a mensagem dele", async () => {
    setup("c1", { reopen: vi.fn().mockRejectedValue(new ConvexError("Você não tem permissão para esta ação.")) });
    await screen.findByText("Nenhum horário marcado é afetado.");
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Você não tem permissão para esta ação.");
  });

  it("remoção em lotes acompanha o andamento", async () => {
    const reopen = vi.fn().mockResolvedValue(result({ mode: "commit", removed: 1, affected: 40, runId: "run9" }));
    const { props } = setup("e1", { reopen, previewReopen: vi.fn().mockResolvedValue(result({ affected: 40, conflicts: 40, simulated: 40 })) }, {
      run: { status: "running", total: 40, totalIsPartial: false, processed: 10, reallocated: 0, conflicts: 10, failed: 0 },
    });
    await screen.findByText(/40 horários marcados/);
    fireEvent.click(screen.getByRole("button", { name: "Remover mesmo assim" }));
    await waitFor(() => expect(props.onRunId).toHaveBeenCalledWith("run9"));
    expect(await screen.findByText("Tratando os horários… 10 de 40")).toBeInTheDocument();
  });
});
