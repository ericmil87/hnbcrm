import { describe, expect, test } from "vitest";
import { EMPTY_FILTERS, NONE_VALUE, type CatalogFilters } from "./catalogFilters";
import { describeHistoryJob, describeJob, describeListCut, filterFromScreen, hasActiveExport, priceInputToCents } from "./catalogExportUi";

const screen = (over: Partial<CatalogFilters> = {}): CatalogFilters => ({ ...EMPTY_FILTERS, ...over });

describe("filtro da tela → filtro da exportação", () => {
  test("sem nada ligado, não restringe", () => {
    expect(filterFromScreen("", screen())).toEqual({});
    expect(filterFromScreen("   ", screen())).toEqual({});
  });

  test("leva só o que está ligado", () => {
    expect(
      filterFromScreen(" base ", screen({ category: "Cabelos", brand: NONE_VALUE, availability: "unavailable", visibility: "ocultos", missing: "foto" })),
    ).toEqual({ search: "base", category: "Cabelos", brand: NONE_VALUE, availability: "unavailable", visibility: "ocultos", missing: "foto" });
  });

  test("leva a etiqueta escolhida (inclusive \"sem etiqueta\")", () => {
    expect(filterFromScreen("", screen({ tag: "Promoção" }))).toEqual({ tag: "Promoção" });
    expect(filterFromScreen("", screen({ tag: NONE_VALUE }))).toEqual({ tag: NONE_VALUE });
  });
});

describe("preço digitado", () => {
  test("vazio é sem limite; número vira centavos; texto ruim é erro", () => {
    expect(priceInputToCents("")).toBeUndefined();
    expect(priceInputToCents("  ")).toBeUndefined();
    expect(priceInputToCents("29,70")).toBe(2970);
    expect(priceInputToCents("R$ 1.234,56")).toBe(123456);
    expect(priceInputToCents("30")).toBe(3000);
    expect(priceInputToCents("abc")).toBeNull();
    expect(priceInputToCents("-5")).toBeNull();
  });
});

describe("andamento da exportação", () => {
  test("fila, leitura, pronto, falha e arquivo vencido", () => {
    expect(describeJob(undefined)).toEqual({ state: "working", label: "Na fila…" });
    expect(describeJob({ status: "queued" })).toEqual({ state: "working", label: "Na fila…" });
    expect(describeJob({ status: "running" })).toEqual({ state: "working", label: "Gerando o arquivo…" });
    expect(describeJob({ status: "running", progress: { processed: 1200 } })).toEqual({ state: "working", label: "Lendo o catálogo… 1.200" });
    expect(describeJob({ status: "completed", rowCount: 986, resultFileName: "hnbcrm-produtos-2026-12-01.xlsx" })).toEqual({
      state: "ready",
      rows: 986,
      fileName: "hnbcrm-produtos-2026-12-01.xlsx",
    });
    expect(describeJob({ status: "failed", error: "Nenhum produto corresponde aos filtros escolhidos." })).toEqual({
      state: "failed",
      message: "Nenhum produto corresponde aos filtros escolhidos.",
    });
    expect(describeJob({ status: "failed" })).toEqual({ state: "failed", message: "Não foi possível gerar o arquivo." });
    expect(describeJob({ status: "expired" }).state).toBe("failed");
  });
});

describe("lista de exportações", () => {
  const job = { status: "completed" as const, rowCount: 1, createdAt: 0, expiresAt: 1000 };

  test("cada estado tem um texto próprio; o vencido não oferece o arquivo", () => {
    expect(describeHistoryJob(job, 500)).toEqual({ state: "ready", label: "Pronto: 1 item" });
    expect(describeHistoryJob({ ...job, rowCount: 3 }, 500).label).toBe("Pronto: 3 itens");
    expect(describeHistoryJob(job, 1000).state).toBe("expired");
    expect(describeHistoryJob({ ...job, status: "expired" }, 0).state).toBe("expired");
    expect(describeHistoryJob({ ...job, status: "queued" }, 0)).toEqual({ state: "working", label: "Na fila…" });
    expect(describeHistoryJob({ ...job, status: "failed", error: "Sem itens" }, 0)).toEqual({ state: "failed", label: "Falhou: Sem itens" });
  });

  test("só uma exportação recente em andamento bloqueia outra", () => {
    expect(hasActiveExport([{ ...job, status: "running" }], 1000)).toBe(true);
    expect(hasActiveExport([{ ...job, status: "running" }], 31 * 60_000)).toBe(false);
    expect(hasActiveExport([job], 0)).toBe(false);
  });
});

describe("aba e filtros de campo da lista", () => {
  const fieldFilters = [{ key: "quartos", op: "gte" as const, value: 2 }];

  test("vão junto no filtro; a aba \"Tudo\" e a lista vazia não restringem", () => {
    expect(filterFromScreen("", screen(), { view: "mine", fieldFilters })).toEqual({ view: "mine", fieldFilters });
    expect(filterFromScreen("", screen(), { view: "all", fieldFilters: [] })).toEqual({});
  });

  test("o recorte é descrito em texto", () => {
    expect(describeListCut({})).toEqual([]);
    expect(describeListCut({ view: "management", fieldFilters })).toEqual(["Aba da lista: Gestão", "Filtros de campo da lista: 1"]);
  });
});
