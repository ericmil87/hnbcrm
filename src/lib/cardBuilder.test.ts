import { describe, expect, it } from "vitest";
import { validateLayoutItems } from "../../convex/lib/dashboardLayout";
import { CARD_METRICS, cardViews, cardViewSizes, isValidCardConfig, type CardConfig, type CardMetric } from "../../convex/lib/widgetCatalog";
import { chooseMetric, chooseSplit, choiceOf, configOf, metricOptions, splitOptions, viewOptions, type BuilderAccount, type FieldDef } from "./cardBuilder";
import { newCardKey, putCreatedCard, removeCard, setSize, sizesOf, type LayoutItem } from "./layoutDraft";

const field = (key: string, over: Partial<FieldDef> = {}): FieldDef => ({ key, name: key, type: "select", entityType: "lead", options: ["A", "B"], ...over });
const FIELDS = [
  field("tipo", { options: ["Casa", "Terreno", "Sala"] }),
  field("pagamento"),
  field("extras", { type: "multiselect" }),
  field("visitou", { type: "boolean" }),
  field("obs", { type: "text" }),
  field("cargo", { entityType: "contact" }),
  field("x".repeat(65)),
];
const manager: BuilderAccount = { canSeeTeam: true, ai: true, sources: 4, fields: FIELDS };
const agent: BuilderAccount = { ...manager, canSeeTeam: false };
const bare: BuilderAccount = { canSeeTeam: false, ai: false, sources: 0, fields: [] };

/** Toda sequência de escolhas que a tela deixa fazer. */
function everyConfig(account: BuilderAccount): CardConfig[] {
  return metricOptions(account).flatMap((metric) =>
    splitOptions(metric, account).flatMap((option) => {
      const chosen = chooseSplit(chooseMetric({}, metric, account), option, account);
      return viewOptions(chosen, account).map((view) => configOf({ ...chosen, view })!);
    })
  );
}
const names = (metric: CardMetric, account: BuilderAccount) => splitOptions(metric, account).map((o) => o.field?.key ?? o.splitBy);

describe("combinações oferecidas", () => {
  it.each([["gestor", manager], ["atendente", agent], ["conta sem nada", bare]] as const)("%s: tudo o que se pode montar é aceito pelo servidor", (_who, account) => {
    const all = everyConfig(account);
    expect(all.length).toBeGreaterThan(10);
    for (const config of all) {
      expect(isValidCardConfig(config)).toBe(true);
      const items = putCreatedCard([], { key: "c", config });
      expect(validateLayoutItems(items, { surface: "relatorios", canSeeTeam: account.canSeeTeam, reportsModuleOn: true, existingItems: [] }).ok).toBe(true);
    }
  });

  it("por pessoa só para quem vê a equipe", () => {
    expect(names("sales", manager)).toEqual(["total", "day", "member", "source", "tipo", "pagamento"]);
    expect(names("sales", agent)).toEqual(["total", "day", "source", "tipo", "pagamento"]);
    expect(everyConfig(agent).some((c) => c.splitBy === "member")).toBe(false);
  });

  it("o que a conta não tem não aparece: origem, IA e campos", () => {
    expect(names("new_leads", bare)).toEqual(["total", "day"]);
    expect(metricOptions(bare)).toEqual(CARD_METRICS.filter((m) => m !== "ai_help_requests"));
    expect(metricOptions(bare, "ai_help_requests")).toContain("ai_help_requests");
  });

  it("partes do total só quando cabem na barra única", () => {
    const views = (key: string) => viewOptions({ metric: "sales", splitBy: "custom_field", fieldKey: key }, manager);
    expect(views("pagamento")).toEqual(["bars", "stacked", "table"]);
    expect(views("tipo")).toEqual(["bars", "table"]);
  });
});

describe("escolher", () => {
  it("o passo 3 vem com a sugestão do servidor", () => {
    for (const metric of CARD_METRICS)
      for (const option of splitOptions(metric, manager))
        expect(chooseSplit({ metric }, option, manager).view).toBe(cardViews(metric, option.splitBy)[0]);
  });

  it("trocar a medida guarda o que ainda serve e esquece o resto", () => {
    const byField = { metric: "sales", splitBy: "custom_field", fieldKey: "tipo", view: "table" } as const;
    expect(chooseMetric(byField, "new_leads", manager)).toEqual({ ...byField, metric: "new_leads" });
    expect(chooseMetric(byField, "inbound_messages", manager)).toEqual({ metric: "inbound_messages" });
    expect(chooseMetric({ metric: "sales", splitBy: "day", view: "line" }, "lost_leads", manager).view).toBe("columns");
    expect(chooseSplit(byField, { splitBy: "day" }, manager)).toEqual({ metric: "sales", splitBy: "day", view: "table" });
  });

  it("sem todas as respostas não há cartão", () => {
    expect(configOf({})).toBeNull();
    expect(configOf({ metric: "sales" })).toBeNull();
  });

  it("reabrir: volta com as escolhas; campo apagado ou divisão que a pessoa não vê vira pergunta", () => {
    const saved: CardConfig = { metric: "sales", splitBy: "custom_field", fieldKey: "tipo", view: "bars", period: "page" };
    expect(configOf(choiceOf(saved, manager))).toEqual(saved);
    expect(choiceOf({ ...saved, fieldKey: "sumiu" }, manager)).toEqual({ metric: "sales" });
    expect(choiceOf({ metric: "sales", splitBy: "member", view: "bars" }, agent)).toEqual({ metric: "sales" });
    const stacked = choiceOf({ ...saved, view: "stacked" }, manager);
    expect(viewOptions(stacked, manager)).toContain("stacked");
  });
});

describe("no rascunho", () => {
  const config: CardConfig = { metric: "sales", splitBy: "total", view: "number", period: "page" };
  const other: LayoutItem = { key: "sales", widgetId: "sales", size: "P" };

  it("entra no fim, no menor tamanho que serve; editar troca no lugar e ajusta o tamanho", () => {
    const items = putCreatedCard([other], { key: "c1", config });
    expect(items[1]).toEqual({ key: "c1", widgetId: "custom_card", size: "P", config });
    const bars: CardConfig = { ...config, splitBy: "source", view: "bars" };
    const edited = putCreatedCard([...items, other], { key: "c1", config: bars });
    expect(edited.map((i) => i.key)).toEqual(["sales", "c1", "sales"]);
    expect(edited[1]).toMatchObject({ size: "M", config: bars });
    expect(removeCard(items, "c1")).toEqual([other]);
  });

  it("os tamanhos seguem a forma de mostrar", () => {
    const [item] = putCreatedCard([], { key: "c1", config });
    expect(sizesOf(item)).toEqual(cardViewSizes("number"));
    expect(setSize([item], "c1", "G")).toEqual([item]);
    expect(setSize([item], "c1", "M")[0].size).toBe("M");
  });

  it("a chave nova não repete a de um cartão que a pessoa não recebeu", () => {
    const secret: LayoutItem = { key: "custom_card", widgetId: "custom_card", size: "M", config: { ...config, splitBy: "member", view: "bars" } };
    const key = newCardKey();
    expect(key).toMatch(/^c_[a-z0-9]+$/);
    const saved = validateLayoutItems(putCreatedCard([], { key, config }), { surface: "relatorios", canSeeTeam: false, reportsModuleOn: true, existingItems: [secret] });
    expect(saved.ok && saved.items).toHaveLength(2);
  });
});
