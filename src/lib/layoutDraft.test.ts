import { describe, expect, it } from "vitest";
import { MAX_STORED_ITEMS, templateItems, validateLayoutItems } from "../../convex/lib/dashboardLayout";
import { MAX_CARDS_PER_PAGE, TEMPLATE_ROLES, REPORT_PAGE_KEYS, WIDGET_CATALOG, widgetNeedsTeamAccess } from "../../convex/lib/widgetCatalog";
import {
  addCard,
  applyTemplate,
  copyLayout,
  galleryGroups,
  keepIrreplaceable,
  moveStep,
  moveTo,
  pageFull,
  sameLayout,
  setHidden,
  setSize,
  templateChoices,
  templateHighlights,
  templateInUse,
  type LayoutItem,
} from "./layoutDraft";

const card = (widgetId: string, over: Partial<LayoutItem> = {}): LayoutItem => ({ key: widgetId, widgetId, size: "P", ...over });
const keys = (items: readonly LayoutItem[]) => items.map((i) => i.key);
const page = [card("new_leads"), card("sales"), card("from_the_future", { size: "M" }), card("sales_value"), card("response_time")];
const custom = card("custom_card", { key: "c1", size: "M", config: { metric: "sales", splitBy: "day", period: "page", view: "columns", title: "Vendas por dia" } });
const valid = (items: LayoutItem[], existingItems: LayoutItem[] = [], canSeeTeam = true) =>
  validateLayoutItems(items, { surface: "relatorios", canSeeTeam, reportsModuleOn: true, existingItems });

describe("ordem", () => {
  it("leva o cartão para o lugar do outro, para baixo e para cima", () => {
    expect(keys(moveTo(page, "new_leads", "sales_value"))).toEqual(["sales", "from_the_future", "sales_value", "new_leads", "response_time"]);
    expect(keys(moveTo(page, "response_time", "sales"))).toEqual(["new_leads", "response_time", "sales", "from_the_future", "sales_value"]);
    expect(moveTo(page, "sales", "apagado")).toEqual(page);
  });

  it("subir e descer pulam o que a tela não desenha, sem perdê-lo", () => {
    const shown = page.filter((i) => i.widgetId !== "from_the_future");
    const down = moveStep(page, shown, "sales", 1);
    expect(keys(down).filter((k) => k !== "from_the_future")).toEqual(["new_leads", "sales_value", "sales", "response_time"]);
    expect(down).toHaveLength(page.length);
    // Descer e subir de volta devolve a ordem salva, com o que a tela não desenha no mesmo lugar.
    expect(moveStep(down, down.filter((i) => i.key !== "from_the_future"), "sales", -1)).toEqual(page);
    expect(moveStep(page, shown, "new_leads", -1)).toEqual(page);
    expect(moveStep(page, shown, "response_time", 1)).toEqual(page);
  });
});

describe("mostrar, esconder e tamanho", () => {
  it("esconder e mostrar de novo volta ao que era", () => {
    const hidden = setHidden(page, "sales", true);
    expect(hidden[1]).toEqual({ ...page[1], hidden: true });
    expect(sameLayout(hidden, page)).toBe(false);
    expect(setHidden(hidden, "sales", false)).toEqual(page);
  });

  it("só aceita tamanho do catálogo", () => {
    expect(setSize(page, "sales", "M")[1].size).toBe("M");
    expect(setSize(page, "sales", "G")).toEqual(page);
    expect(setSize(page, "from_the_future", "G")).toEqual(page);
  });

  it("detecta mudança pelo conteúdo, não pela referência", () => {
    expect(sameLayout(page, page.map((i) => ({ ...i, hidden: false })))).toBe(true);
    expect(sameLayout(page, moveTo(page, "sales", "new_leads"))).toBe(false);
  });
});

describe("acrescentar", () => {
  it("entra no fim, no tamanho padrão, com chave livre", () => {
    const { items, key } = addCard([...page, card("sales", { key: "loss_reasons" })], "loss_reasons");
    expect(key).toBe("loss_reasons~2");
    expect(items.at(-1)).toEqual({ key, widgetId: "loss_reasons", size: WIDGET_CATALOG.loss_reasons.defaultSize });
  });

  it("30 à mostra e 60 guardados são o teto, como no servidor", () => {
    const many = (n: number, hidden = false) => Array.from({ length: n }, (_, i) => card("sales", { key: `k${hidden}${i}`, ...(hidden ? { hidden: true } : {}) }));
    expect(pageFull(many(MAX_CARDS_PER_PAGE - 1), true)).toBeNull();
    expect(valid(addCard(many(MAX_CARDS_PER_PAGE - 1), "new_leads").items).ok).toBe(true);
    expect(pageFull(many(MAX_CARDS_PER_PAGE), true)).toBe("visible");
    expect(valid(addCard(many(MAX_CARDS_PER_PAGE), "new_leads").items).ok).toBe(false);
    const stored = [...many(1), ...many(MAX_STORED_ITEMS - 1, true)];
    expect(pageFull(stored, true)).toBe("stored");
    expect(pageFull(stored, false)).toBeNull();
  });
});

describe("modelos", () => {
  it("troca os cartões, guarda o criado escondido e não perde o desconhecido", () => {
    const current = [custom, ...page];
    const clinic = templateItems({ industry: "clinica", role: "gestor", surface: "relatorios" });
    const next = applyTemplate(current, clinic);
    expect(next.slice(0, clinic.length)).toEqual(clinic);
    expect(next.slice(clinic.length)).toEqual([{ ...custom, hidden: true }, page[2]]);
    expect(valid(next, current).ok).toBe(true);
  });

  it("todo modelo oferecido é aceito pelo servidor, para os dois papéis", () => {
    for (const role of TEMPLATE_ROLES)
      for (const pageKey of REPORT_PAGE_KEYS)
        for (const { items } of templateChoices({ surface: "relatorios", pageKey, role })) expect(valid(items, [], role === "gestor").ok).toBe(true);
  });

  it("só há escolha onde os ramos diferem: na visão geral", () => {
    const overview = templateChoices({ surface: "relatorios", role: "gestor" });
    expect(overview.map((c) => c.segment)).toEqual(["imobiliaria", "clinica", "hotelaria", "servicos", "loja", "educacao"]);
    expect(templateChoices({ surface: "relatorios", pageKey: "service", role: "gestor" })).toEqual([]);
    expect(templateChoices({ surface: "relatorios", pageKey: "p_propria", role: "gestor" })).toEqual([]);
    expect(templateChoices({ surface: "painel", role: "gestor" })).toEqual([]);
    expect(templateHighlights(overview[1], overview)).toContain("attendance");
    expect(templateHighlights(overview[1], overview)).not.toContain("new_leads");
  });
});

describe("modelos para quem olha", () => {
  const overview = { surface: "relatorios", role: "atendente" } as const;

  it("sem os cartões de equipe, ramos iguais viram um, com o nome do ramo da conta", () => {
    const names = (own: "imobiliaria" | "servicos") => templateChoices(overview, { own }).map((c) => c.segment);
    expect(names("servicos")).toContain("servicos");
    expect(names("servicos")).not.toContain("imobiliaria");
    expect(names("imobiliaria")).toContain("imobiliaria");
    expect(names("imobiliaria")).not.toContain("servicos");
    const draft = templateItems({ ...overview, industry: "servicos" });
    expect(templateInUse(templateChoices(overview, { own: "servicos" }), draft, () => true)).toBe("servicos");
  });

  it("não descreve o modelo por cartão que não se aplica, nem dois com a mesma linha", () => {
    const applies = (i: LayoutItem) => i.widgetId !== "attendance";
    const choices = templateChoices({ surface: "relatorios", role: "gestor" }, { own: "clinica", applies });
    expect(choices.map((c) => c.segment)).not.toContain("imobiliaria");
    const lines = choices.map((c) => templateHighlights(c, choices).join());
    expect(lines.join()).not.toContain("attendance");
    expect(new Set(lines).size).toBe(choices.length);
    const all = templateChoices({ surface: "relatorios", role: "gestor" });
    expect(new Set(all.map((c) => templateHighlights(c, all).slice(0, 4).join())).size).toBe(all.length);
  });
});

describe("substituir uma página salva", () => {
  const future = card("from_the_future", { size: "M" });

  it("devolve escondido só o que se perderia de vez", () => {
    expect(keepIrreplaceable([card("sales")], [card("new_leads"), custom, future])).toEqual([card("sales"), { ...custom, hidden: true }, { ...future, hidden: true }]);
    expect(keepIrreplaceable([custom, future], [custom, future])).toEqual([custom, future]);
  });

  it("copiar a minha página não perde o criado do padrão e é aceito pelo servidor", () => {
    const mine = { ...custom, config: { ...custom.config!, title: "O meu" } };
    const saved = [custom, future];
    const next = copyLayout([mine, card("sales"), card("so_na_minha")], saved);
    expect(keys(next)).toEqual(["c1~2", "sales", "c1", "from_the_future"]);
    expect(next[2].config?.title).toBe("Vendas por dia");
    expect(valid(next, saved).ok).toBe(true);
    expect(copyLayout([custom], saved)).toEqual([custom, { ...future, hidden: true }]);
  });
});

describe("galeria", () => {
  const ids = (surface: "painel" | "relatorios", offers = (_id: string) => true) => galleryGroups([], surface, offers as never).flatMap((g) => g.cards.map((c) => c.widgetId));

  it("só cartões da tela, sem o criado em 3 passos nem os da ficha", () => {
    expect(ids("relatorios")).toContain("unit_performance");
    expect(ids("relatorios")).not.toContain("needs_you");
    expect(ids("painel")).toContain("needs_you");
    expect(ids("painel")).not.toContain("unit_performance");
    expect([...ids("painel"), ...ids("relatorios")].filter((id) => id === "custom_card" || id.startsWith("member_"))).toEqual([]);
  });

  it("as tarefas têm a própria pergunta na galeria", () => {
    const group = (surface: "painel" | "relatorios") => galleryGroups([], surface, () => true).find((g) => g.group === "tasks")?.cards.map((c) => c.widgetId);
    expect(group("painel")).toEqual(["tasks_mine", "tasks_team", "tasks_period"]);
    expect(group("relatorios")).toEqual(["tasks_period"]);
  });

  it("obedece a quem pode ver, e todo cartão oferecido é aceito pelo servidor", () => {
    const open = ids("relatorios", (id) => !widgetNeedsTeamAccess(id as never));
    expect(open).not.toContain("sales_by_member");
    for (const id of open) expect(valid(addCard([], id).items, [], false).ok).toBe(true);
  });

  it("diz o que já está na página e o que está escondido nela", () => {
    const groups = galleryGroups([card("sales"), card("new_leads", { hidden: true })], "relatorios", () => true);
    const state = (id: string) => groups.flatMap((g) => g.cards).find((c) => c.widgetId === id)?.state;
    expect([state("sales"), state("new_leads"), state("loss_reasons")]).toEqual(["present", "hidden", "absent"]);
  });
});
