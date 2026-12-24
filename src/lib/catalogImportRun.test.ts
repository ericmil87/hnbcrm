import { describe, expect, it } from "vitest";
import {
  DEFAULT_IMPORT_OPTIONS,
  describeRun,
  importLineMessage,
  mappedHeaders,
  missingProducts,
  recognizedColumnsHint,
  serverOptions,
  missingWarning,
  planImport,
  runImport,
  waitForJob,
  type MissingCandidate,
} from "./catalogImportRun";
import { AUTO_CODE_AMBIGUOUS, ITEM_EDIT_DENIED } from "../../convex/lib/catalogAccess";
import { ITEM_LIMIT_REACHED } from "../../convex/lib/catalogItemStore";

describe("leitura do arquivo com opções", () => {
  it("célula vazia: manter não pede nada; apagar pede só nas colunas existentes", () => {
    const csv = "codigo,nome,preco,marca,categoria\nA1,Base,10,,\nA2,Cera,5,Corviva,";
    const keep = planImport(csv);
    expect(keep.ok && keep.items.map((i) => i.input.clear)).toEqual([undefined, undefined]);
    const clear = planImport(csv, { emptyCells: "clear" });
    expect(clear.ok && clear.items.map((i) => [...(i.input.clear ?? [])].sort())).toEqual([["brand", "category"], ["category"]]);
    expect(DEFAULT_IMPORT_OPTIONS).toMatchObject({ duplicates: "update", emptyCells: "keep", creation: "hidden", priceAlertPercent: 30 });
  });

  it("coluna com o nome de um campo do ramo vai no produto; sem os campos da organização, é ignorada", () => {
    const csv = "codigo,nome,preco,Quartos,Velho\nA1,Sala,10,3,x";
    const plan = planImport(csv, undefined, [{ key: "quartos", label: "Quartos" }, { key: "velho", label: "Velho", archivedAt: 1 }]);
    expect(plan.ok && plan.items[0].input.fields).toEqual({ quartos: "3" });
    const without = planImport(csv);
    expect(without.ok && without.items[0].input.fields).toBeUndefined();
  });

  it("guarda o código de todas as linhas, inclusive as com erro", () => {
    const plan = planImport("codigo,nome,preco\nA1,Base,10\nA2,Cera,grátis\nA3,Pó,5\nA1,Repetida,7");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect([...plan.fileCodes].sort()).toEqual(["A1", "A2", "A3"]);
    expect(plan.items.map((i) => i.input.code)).toEqual(["A1", "A3"]);
  });

  it("sem coluna de código, o código derivado de nome e marca vale também para linha com erro", () => {
    const plan = planImport("nome,marca,preco\nBase Líquida,Corviva,10\nCera,Corviva,x");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect([...plan.fileCodes].sort()).toEqual(["auto:base-liquida--corviva", "auto:cera--corviva"]);
  });

  it("soma o resumo de preços e os pulados dos lotes", async () => {
    const items = Array.from({ length: 150 }, (_, i) => ({ line: i + 2, input: { name: `P${i}`, priceCents: 1 } }));
    const totals = await runImport(items, async (products) => ({
      created: 0,
      updated: products.length,
      unchanged: 0,
      skipped: 1,
      errors: [],
      diff: { fields: { priceCents: products.length }, priceChanges: [], priceChangeCount: products.length, priceAlerts: [], priceAlertCount: 1 },
    }));
    expect(totals.updated).toBe(150);
    expect(totals.skipped).toBe(2);
    expect(totals.diff.fields).toEqual({ priceCents: 150 });
    expect(totals.diff.priceChangeCount).toBe(150);
    expect(totals.diff.priceAlertCount).toBe(2);
  });
});

describe("produtos fora da planilha", () => {
  const row = (code: string, over: Partial<MissingCandidate> = {}): MissingCandidate => ({
    _id: `id-${code}`, code, name: `Produto ${code}`, visible: true, availability: "available", ...over,
  });
  const rows = [row("A"), row("B"), row("C", { visible: false }), row("D", { availability: "unavailable" }), row("E", { availability: "on_request" })];
  const inFile = new Set(["A"]);

  it("esconder: só quem está fora do arquivo e ainda aparece", () => {
    expect(missingProducts(rows, inFile, "hide").map((r) => r.code)).toEqual(["B", "D", "E"]);
  });

  it("indisponível: só quem está fora e ainda não está indisponível", () => {
    expect(missingProducts(rows, inFile, "unavailable").map((r) => r.code)).toEqual(["B", "C", "E"]);
  });

  it("não mexer nunca devolve ninguém; quem está no arquivo nunca entra", () => {
    expect(missingProducts(rows, inFile, "none")).toEqual([]);
    expect(missingProducts(rows, new Set(rows.map((r) => r.code)), "hide")).toEqual([]);
  });

  it("item com código derivado e sufixo conta como presente quando a linha não traz código", () => {
    const suffixed = [row("auto:casa~k3x9pa"), row("auto:loft~2"), row("X~2")];
    expect(missingProducts(suffixed, new Set(["auto:casa", "X"]), "hide").map((r) => r.code)).toEqual(["auto:loft~2", "X~2"]);
  });

  it("linha sem código recusada por haver dois iguais: nenhum dos dois é tratado como fora da planilha", () => {
    const twins = [row("auto:casa"), row("auto:casa~k3x9pa"), row("auto:loft")];
    expect(missingProducts(twins, new Set(["auto:casa"]), "hide").map((r) => r.code)).toEqual(["auto:loft"]);
  });

  it("avisa quando a planilha parece parcial", () => {
    expect(missingWarning(100, 49)).toBeNull();
    expect(missingWarning(100, 50)).toMatch(/50 de 100/);
    expect(missingWarning(0, 0)).toBeNull();
    expect(missingWarning(10, 0)).toBeNull();
  });
});

describe("espera da cópia de segurança", () => {
  const noSleep = async () => undefined;

  it("espera a tarefa terminar", async () => {
    const states = [undefined, { status: "queued" as const }, { status: "running" as const }, { status: "completed" as const, name: "ok" }];
    let i = 0;
    const job = await waitForJob(async () => states[Math.min(i++, states.length - 1)], { sleep: noSleep });
    expect(job).toMatchObject({ status: "completed", name: "ok" });
    expect(i).toBe(4);
  });

  it("falha da tarefa vira erro com o motivo", async () => {
    await expect(waitForJob(async () => ({ status: "failed" as const, error: "Já existe uma exportação em andamento" }), { sleep: noSleep })).rejects.toThrow(
      /em andamento/,
    );
    await expect(waitForJob(async () => ({ status: "expired" as const }), { sleep: noSleep })).rejects.toThrow(/cópia/);
  });

  it("tempo esgotado: nada é importado", async () => {
    let calls = 0;
    await expect(
      waitForJob(async () => (calls++, { status: "running" as const }), { intervalMs: 10, timeoutMs: 30, sleep: noSleep }),
    ).rejects.toThrow(/demorando/);
    expect(calls).toBe(4);
  });
});

describe("opções que vão ao servidor", () => {
  it("todos os campos liberados não precisa ir; alerta 0 desliga", () => {
    expect(serverOptions(DEFAULT_IMPORT_OPTIONS)).toEqual({ duplicates: "update", creation: "hidden", priceAlertPercent: 30 });
    expect(serverOptions({ ...DEFAULT_IMPORT_OPTIONS, priceAlertPercent: 0 })).toEqual({ duplicates: "update", creation: "hidden" });
  });

  it("campos restritos vão na lista", () => {
    expect(serverOptions({ ...DEFAULT_IMPORT_OPTIONS, updateFields: ["price"], creation: "skip", duplicates: "update" })).toEqual({
      duplicates: "update",
      creation: "skip",
      updateFields: ["price"],
      priceAlertPercent: 30,
    });
  });

  it("soma os não criados dos lotes", async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ line: i + 2, input: { name: `P${i}`, priceCents: 1 } }));
    const totals = await runImport(items, async (products) => ({ created: 0, updated: 0, unchanged: 0, notCreated: products.length, errors: [] }));
    expect(totals.notCreated).toBe(120);
  });
});

describe("colunas novas", () => {
  const csv = "codigo,nome,preco,quantidade,quem ve,responsavel,Quartos,Atributo: Cor,Outra\nA1,Sala,10,2,Equipe,Ana,3,Azul,x";

  it("reconhece quantidade, quem vê, responsável e o campo do ramo, na leitura e na prévia", () => {
    const plan = planImport(csv, undefined, [{ key: "quartos", label: "Quartos" }]);
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.items[0].input).toMatchObject({ quantity: 2, visibility: "team", owner: "Ana", fields: { quartos: "3" } });
    expect(mappedHeaders(plan.mapping, true)).toEqual(["codigo", "nome", "preco", "quantidade", "quem ve", "responsavel", "Quartos", "Atributo: Cor"]);
    expect(mappedHeaders(plan.mapping, false)).not.toContain("responsavel");
    expect(plan.mapping.ignored).toEqual(["Outra"]);
  });

  it("o texto de ajuda só cita o responsável para quem edita todos e lista os campos do ramo", () => {
    expect(recognizedColumnsHint(true, ["Quartos"])).toContain("responsável");
    expect(recognizedColumnsHint(true, ["Quartos"])).toContain("campos do ramo (Quartos)");
    expect(recognizedColumnsHint(false)).not.toContain("responsável");
    expect(recognizedColumnsHint(false)).not.toContain("campos do ramo");
  });
});

describe("erro de linha", () => {
  it("explica item de outra pessoa e nome e marca ambíguos (mesmo texto do servidor)", () => {
    expect(importLineMessage(ITEM_EDIT_DENIED)).toMatch(/outra pessoa ou da empresa/);
    expect(importLineMessage(AUTO_CODE_AMBIGUOUS)).toMatch(/coluna Código/);
  });

  it("o resto chega como o servidor escreveu (limite, campo do ramo)", () => {
    expect(importLineMessage(ITEM_LIMIT_REACHED)).toBe(ITEM_LIMIT_REACHED);
    const fields = "Quartos: informe um número; Bairro: opção desconhecida";
    expect(importLineMessage(fields)).toBe(fields);
  });
});

describe("estado da rodada", () => {
  const partial = { status: "completed" as const, undoPartial: true, undoReverted: 2 };

  it("desfazer parcial tem estado próprio e não convida a repetir sem efeito", () => {
    const outsider = describeRun(partial, { canFinish: false, tried: false });
    expect(outsider.label).toBe("Desfeita em parte (2 voltaram)");
    expect(outsider.action).toBeNull();
    expect(outsider.note).toMatch(/gestão/);
    expect(describeRun(partial, { canFinish: true, tried: false }).action).toBe("finish");
    expect(describeRun(partial, { canFinish: true, tried: true }).action).toBeNull();
  });

  it("os demais estados", () => {
    const viewer = { canFinish: false, tried: false };
    expect(describeRun({ status: "completed" }, viewer)).toEqual({ label: "Concluída", action: "undo" });
    expect(describeRun({ status: "running" }, viewer).label).toBe("Interrompida");
    expect(describeRun({ status: "undone", undoReverted: 3 }, viewer)).toEqual({ label: "Desfeita (3 voltaram)", action: null });
  });
});
