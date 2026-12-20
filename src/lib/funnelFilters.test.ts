import { describe, expect, it } from "vitest";
import {
  CLEARED_SHEET_FILTERS,
  DEFAULT_FUNNEL_FILTERS,
  activeFilterCount,
  filtersButtonLabel,
  sheetFilterCount,
  defaultSortOrder,
  filterLeads,
  isValidFunnelNow,
  noContactDaysOf,
  parseSemContato,
  getPriorityLabel,
  getPriorityVariant,
  getTemperatureLabel,
  getTemperatureVariant,
  lastBoardStorageKey,
  normalizeFunnelFilters,
  parseFunnelFilters,
  pickInitialBoardId,
  sortLeads,
  writeFunnelFilters,
} from "./funnelFilters";

interface TestLead {
  title: string;
  priority: string;
  temperature: string;
  assignee: { _id: string } | null;
  unitId?: string;
}

const lead = (over: Partial<TestLead> = {}): TestLead => ({
  title: "Contrato Acme",
  priority: "medium",
  temperature: "cold",
  assignee: null,
  unitId: undefined,
  ...over,
});

describe("labels e variantes", () => {
  it("traduz prioridade e temperatura e cai no valor cru se desconhecido", () => {
    expect(getPriorityLabel("urgent")).toBe("Urgente");
    expect(getPriorityLabel("xyz")).toBe("xyz");
    expect(getTemperatureLabel("hot")).toBe("Quente");
    expect(getTemperatureLabel("nope")).toBe("nope");
  });

  it("mapeia variantes de badge", () => {
    expect(getPriorityVariant("urgent")).toBe("error");
    expect(getPriorityVariant("high")).toBe("warning");
    expect(getPriorityVariant("low")).toBe("default");
    expect(getTemperatureVariant("hot")).toBe("error");
    expect(getTemperatureVariant("warm")).toBe("warning");
    expect(getTemperatureVariant("cold")).toBe("info");
  });
});

describe("parseFunnelFilters", () => {
  it("sem parâmetros usa os padrões", () => {
    expect(parseFunnelFilters("")).toEqual(DEFAULT_FUNNEL_FILTERS);
  });

  it("lê modo, busca e filtros", () => {
    expect(parseFunnelFilters("?view=list&q=acme&owner=m1&temp=hot&priority=urgent&unit=none&semContato=15")).toEqual({
      view: "list",
      q: "acme",
      owner: "m1",
      temp: "hot",
      priority: "urgent",
      unit: "none",
      numero: "all",
      semContato: "15",
    });
  });

  it("valores inválidos caem no padrão", () => {
    const f = parseFunnelFilters("?view=kanban&temp=tepid&priority=huge&owner=");
    expect(f.view).toBe("board");
    expect(f.temp).toBe("all");
    expect(f.priority).toBe("all");
    expect(f.owner).toBe("all");
  });
});

describe("writeFunnelFilters", () => {
  it("grava valores e preserva os outros parâmetros", () => {
    const next = writeFunnelFilters(new URLSearchParams("board=b1&lead=l1"), { view: "list", q: "x" });
    expect(next.get("board")).toBe("b1");
    expect(next.get("lead")).toBe("l1");
    expect(next.get("view")).toBe("list");
    expect(next.get("q")).toBe("x");
  });

  it("valor padrão remove o parâmetro", () => {
    const next = writeFunnelFilters(new URLSearchParams("view=list&q=x&temp=hot"), {
      view: "board",
      q: "",
      temp: "all",
    });
    expect(next.toString()).toBe("");
  });

  it("não toca no que não veio em changes", () => {
    const next = writeFunnelFilters(new URLSearchParams("temp=hot&unit=u1"), { q: "a" });
    expect(next.get("temp")).toBe("hot");
    expect(next.get("unit")).toBe("u1");
  });
});

describe("activeFilterCount", () => {
  it("não conta o modo", () => {
    expect(activeFilterCount({ ...DEFAULT_FUNNEL_FILTERS, view: "list" })).toBe(0);
    expect(activeFilterCount({ ...DEFAULT_FUNNEL_FILTERS, q: "a", temp: "hot", unit: "none" })).toBe(3);
  });
});

describe("filtros da folha (celular)", () => {
  it("não conta busca nem modo", () => {
    expect(sheetFilterCount({ ...DEFAULT_FUNNEL_FILTERS, q: "acme", view: "list" }, true)).toBe(0);
  });

  it("conta prioridade, temperatura, responsável e unidade", () => {
    const f = { ...DEFAULT_FUNNEL_FILTERS, priority: "high", temp: "hot", owner: "unassigned", unit: "none" };
    expect(sheetFilterCount(f, true)).toBe(4);
  });

  it("unidade só conta com o módulo ligado", () => {
    expect(sheetFilterCount({ ...DEFAULT_FUNNEL_FILTERS, unit: "u1" }, false)).toBe(0);
    expect(sheetFilterCount({ ...DEFAULT_FUNNEL_FILTERS, unit: "u1" }, true)).toBe(1);
  });

  it("limpar a folha volta os quatro ao padrão e preserva busca e modo", () => {
    const f = { ...DEFAULT_FUNNEL_FILTERS, q: "acme", view: "list" as const, priority: "high", temp: "hot", owner: "m1", unit: "u1" };
    const cleared = { ...f, ...CLEARED_SHEET_FILTERS };
    expect(sheetFilterCount(cleared, true)).toBe(0);
    expect(cleared.q).toBe("acme");
    expect(cleared.view).toBe("list");
  });

  it("nome do botão inclui a contagem", () => {
    expect(filtersButtonLabel(0)).toBe("Filtros");
    expect(filtersButtonLabel(1)).toBe("Filtros, 1 ativo");
    expect(filtersButtonLabel(3)).toBe("Filtros, 3 ativos");
  });
});

describe("filterLeads", () => {
  const leads = [
    lead({ title: "Contrato Acme", priority: "urgent", temperature: "hot", assignee: { _id: "m1" } }),
    lead({ title: "Proposta Beta", priority: "low", temperature: "cold", unitId: "u1" }),
    lead({ title: "acme renovação", priority: "high", temperature: "warm", assignee: { _id: "m2" }, unitId: "u2" }),
  ];

  it("lista indefinida vira vazia", () => {
    expect(filterLeads(undefined, DEFAULT_FUNNEL_FILTERS, true)).toEqual([]);
  });

  it("busca ignora maiúsculas", () => {
    const r = filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, q: "ACME" }, false);
    expect(r.map((l) => l.title)).toEqual(["Contrato Acme", "acme renovação"]);
  });

  it("filtra por prioridade e temperatura", () => {
    expect(filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, priority: "low" }, false)).toHaveLength(1);
    expect(filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, temp: "warm" }, false)[0].title).toBe("acme renovação");
  });

  it("filtra por responsável e por não atribuído", () => {
    expect(filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, owner: "m1" }, false)).toHaveLength(1);
    expect(filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, owner: "unassigned" }, false).map((l) => l.title)).toEqual([
      "Proposta Beta",
    ]);
  });

  it("unidade só vale com o módulo ligado", () => {
    const f = { ...DEFAULT_FUNNEL_FILTERS, unit: "u1" };
    expect(filterLeads(leads, f, true).map((l) => l.title)).toEqual(["Proposta Beta"]);
    expect(filterLeads(leads, f, false)).toHaveLength(3);
    expect(filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, unit: "none" }, true).map((l) => l.title)).toEqual([
      "Contrato Acme",
    ]);
  });

  it("combina filtros (E lógico)", () => {
    const r = filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, q: "acme", temp: "hot" }, false);
    expect(r).toHaveLength(1);
  });
});

describe("sortLeads", () => {
  const rows = [
    { title: "b", value: 10, priority: "low", temperature: "hot", stage: { name: "Z" }, assignee: { name: "Ana" }, updatedAt: 3 },
    { title: "A", value: 30, priority: "urgent", temperature: "cold", stage: { name: "a" }, assignee: null, lastActivityAt: 9 },
    { title: "c", value: 20, priority: "high", temperature: "warm", stage: { name: "M" }, assignee: { name: "bia" }, updatedAt: 5 },
  ];

  it("ordena texto sem diferenciar maiúsculas", () => {
    expect(sortLeads(rows, "title", "asc").map((r) => r.title)).toEqual(["A", "b", "c"]);
  });

  it("ordena número, prioridade e temperatura", () => {
    expect(sortLeads(rows, "value", "desc").map((r) => r.value)).toEqual([30, 20, 10]);
    expect(sortLeads(rows, "priority", "desc").map((r) => r.priority)).toEqual(["urgent", "high", "low"]);
    expect(sortLeads(rows, "temperature", "desc").map((r) => r.temperature)).toEqual(["hot", "warm", "cold"]);
  });

  it("recência usa updatedAt e cai em lastActivityAt", () => {
    expect(sortLeads(rows, "updatedAt", "desc").map((r) => r.title)).toEqual(["A", "c", "b"]);
  });

  it("não altera o array original", () => {
    const copy = [...rows];
    sortLeads(rows, "value", "asc");
    expect(rows).toEqual(copy);
  });

  it("direção padrão: texto asc, resto desc", () => {
    expect(defaultSortOrder("title")).toBe("asc");
    expect(defaultSortOrder("assignee")).toBe("asc");
    expect(defaultSortOrder("value")).toBe("desc");
  });
});

describe("funil inicial", () => {
  const boards = [{ _id: "b1" }, { _id: "b2" }, { _id: "b3" }];

  it("?board= válido vence o último visto", () => {
    expect(pickInitialBoardId(boards, "b3", "b2")).toBe("b3");
  });

  it("param inválido cai no último visto, depois no primeiro", () => {
    expect(pickInitialBoardId(boards, "zzz", "b2")).toBe("b2");
    expect(pickInitialBoardId(boards, null, "arquivado")).toBe("b1");
    expect(pickInitialBoardId(boards, null, null)).toBe("b1");
  });

  it("sem funis devolve null", () => {
    expect(pickInitialBoardId([], "b1", "b1")).toBeNull();
  });

  it("a chave do localStorage é por organização", () => {
    expect(lastBoardStorageKey("org1")).toBe("hnbcrm.lastBoard.org1");
  });
});

describe("normalizeFunnelFilters", () => {
  const f = { ...DEFAULT_FUNNEL_FILTERS, owner: "gone", unit: "gone" };

  it("id inexistente vira todos", () => {
    const r = normalizeFunnelFilters(f, { memberIds: ["m1"], unitIds: ["u1"] });
    expect(r.owner).toBe("all");
    expect(r.unit).toBe("all");
  });

  it("ids válidos e valores especiais ficam", () => {
    const keep = { ...DEFAULT_FUNNEL_FILTERS, owner: "m1", unit: "none" };
    expect(normalizeFunnelFilters(keep, { memberIds: ["m1"], unitIds: [] })).toBe(keep);
    const un = { ...DEFAULT_FUNNEL_FILTERS, owner: "unassigned" };
    expect(normalizeFunnelFilters(un, { memberIds: [] })).toBe(un);
  });

  it("lista não carregada não invalida", () => {
    expect(normalizeFunnelFilters(f, {})).toBe(f);
  });
});

describe("filtro por número (?numero=)", () => {
  it("lê, grava e limpa da URL", () => {
    expect(parseFunnelFilters("numero=n1").numero).toBe("n1");
    expect(parseFunnelFilters("").numero).toBe("all");
    expect(writeFunnelFilters(new URLSearchParams(), { numero: "n1" }).get("numero")).toBe("n1");
    expect(writeFunnelFilters(new URLSearchParams("numero=n1"), { numero: "all" }).has("numero")).toBe(false);
  });
  it("número que não existe mais vira todos; lista não carregada não invalida", () => {
    const f = { ...DEFAULT_FUNNEL_FILTERS, numero: "n1" };
    expect(normalizeFunnelFilters(f, { numberIds: ["n2"] }).numero).toBe("all");
    expect(normalizeFunnelFilters(f, { numberIds: [] }).numero).toBe("all");
    expect(normalizeFunnelFilters(f, { numberIds: ["n1"] })).toBe(f);
    expect(normalizeFunnelFilters(f, {})).toBe(f);
  });
  it("conta como filtro; na folha só quando disponível", () => {
    const f = { ...DEFAULT_FUNNEL_FILTERS, numero: "n1" };
    expect(activeFilterCount(f)).toBe(1);
    expect(sheetFilterCount(f, false)).toBe(0);
    expect(sheetFilterCount(f, false, true)).toBe(1);
  });
});

describe("filtro sem contato nosso (?semContato=)", () => {
  it("lê inteiros 1..365 da URL e ignora o resto", () => {
    expect(parseFunnelFilters("semContato=7").semContato).toBe("7");
    expect(parseFunnelFilters("semContato=365").semContato).toBe("365");
    for (const bad of ["0", "366", "-3", "1.5", "abc", "", "7d", "1e2"]) {
      expect(parseFunnelFilters(`semContato=${bad}`).semContato).toBe("all");
    }
    expect(parseFunnelFilters("").semContato).toBe("all");
  });

  it("parseSemContato e noContactDaysOf devolvem dias ou null", () => {
    expect(parseSemContato(" 15 ")).toBe(15);
    expect(parseSemContato(null)).toBeNull();
    expect(noContactDaysOf({ semContato: "30" })).toBe(30);
    expect(noContactDaysOf({ semContato: "all" })).toBeNull();
  });

  it("grava na URL e o padrão sai dela", () => {
    const on = writeFunnelFilters(new URLSearchParams("view=list"), { semContato: "7" });
    expect(on.get("semContato")).toBe("7");
    expect(on.get("view")).toBe("list");
    expect(writeFunnelFilters(on, { semContato: "all" }).has("semContato")).toBe(false);
  });

  it("conta como filtro ativo, inclusive na folha, e a folha limpa", () => {
    const f = { ...DEFAULT_FUNNEL_FILTERS, semContato: "7" };
    expect(activeFilterCount(f)).toBe(1);
    expect(sheetFilterCount(f, false)).toBe(1);
    expect(sheetFilterCount({ ...f, ...CLEARED_SHEET_FILTERS }, false)).toBe(0);
  });

  it("não mexe no filterLeads (o prazo vai para o servidor)", () => {
    const leads = [lead(), lead({ title: "Outro" })];
    expect(filterLeads(leads, { ...DEFAULT_FUNNEL_FILTERS, semContato: "7" }, false)).toHaveLength(2);
  });

  it("isValidFunnelNow aceita só hora cheia plausível", () => {
    const h = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    expect(isValidFunnelNow(h)).toBe(true);
    expect(isValidFunnelNow(h + 1)).toBe(false);
    expect(isValidFunnelNow(0)).toBe(false);
    expect(isValidFunnelNow(Number.NaN)).toBe(false);
    expect(isValidFunnelNow(Date.UTC(2101, 0, 1))).toBe(false);
  });
});
