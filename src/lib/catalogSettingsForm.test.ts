import { describe, expect, it } from "vitest";
import { shopExtensionOn as serverShopExtensionOn } from "../../convex/lib/catalogSettings";
import {
  activeCatalogTab,
  catalogTabs,
  createFieldArgs,
  fieldFormOf,
  isLastLevel,
  labelsChanged,
  labelsError,
  labelsFormOf,
  labelsPatch,
  memberItemsPatch,
  moveField,
  shopExtensionOn,
  templatePreview,
  updateFieldArgs,
  validateFieldForm,
  type FieldDefLike,
  type FieldForm,
  type MemberItemsRules,
  type TemplateLike,
} from "./catalogSettingsForm";

const rules: MemberItemsRules = {
  enabled: false,
  allowAdmins: false,
  allowTeam: false,
  defaultVisibility: "team",
  teamUpdatesAvailability: false,
};

const def = (patch: Partial<FieldDefLike> = {}): FieldDefLike => ({
  _id: "f1",
  key: "bairro",
  label: "Bairro",
  type: "text",
  ...patch,
});

const form = (patch: Partial<FieldForm> = {}): FieldForm => ({ ...fieldFormOf(), label: "Quartos", ...patch });

// Paridade tela × servidor: a mesma tabela nas duas funções (com o módulo ligado, que é quando a tela pergunta).
describe("extensão Loja: tela e servidor decidem igual", () => {
  const cases: [stored: boolean | undefined, released: boolean | undefined, on: boolean][] = [
    [true, true, true],
    [true, false, true],
    [false, true, false],
    [false, false, false],
    [undefined, false, true],
    [undefined, undefined, true],
    [undefined, true, false],
  ];
  it.each(cases)("gravado %s, liberada %s: %s", (stored, released, on) => {
    const catalog = { ...(released === undefined ? {} : { released }), ...(stored === undefined ? {} : { extensions: { shop: stored } }) };
    expect(shopExtensionOn(stored, released === true)).toBe(on);
    expect(serverShopExtensionOn({ settings: { modules: { catalog: true }, catalog } })).toBe(on);
  });

  it("com o módulo desligado, o servidor só considera a escolha gravada", () => {
    expect(serverShopExtensionOn({ settings: {} })).toBe(false);
    expect(serverShopExtensionOn({ settings: { catalog: { extensions: { shop: true } } } })).toBe(true);
  });
});

describe("abas e extensão Loja", () => {
  it("escolha gravada vale; sem escolha, só quem não tem liberação (anterior à extensão) continua com a Loja", () => {
    expect(shopExtensionOn(true, true)).toBe(true);
    expect(shopExtensionOn(false, false)).toBe(false);
    expect(shopExtensionOn(undefined, false)).toBe(true);
    expect(shopExtensionOn(undefined, true)).toBe(false);
  });

  it("sem a Loja (ou ainda carregando) não há Pedidos, Perfil nem Combinações", () => {
    expect(catalogTabs({ shop: false, canSeeOrders: true })).toEqual(["produtos", "integracoes"]);
    expect(catalogTabs({ shop: undefined, canSeeOrders: true })).toEqual(["produtos", "integracoes"]);
    expect(catalogTabs({ shop: true, canSeeOrders: true })).toEqual(["produtos", "pedidos", "perfil", "combinacoes", "integracoes"]);
    expect(catalogTabs({ shop: true, canSeeOrders: false })).toEqual(["produtos", "perfil", "combinacoes", "integracoes"]);
  });

  it("endereço de aba escondida cai em Produtos, e espera enquanto carrega", () => {
    expect(activeCatalogTab("combinacoes", false)).toBe("produtos");
    expect(activeCatalogTab("perfil", undefined)).toBeNull();
    expect(activeCatalogTab("pedidos", true)).toBe("pedidos");
    expect(activeCatalogTab("integracoes", undefined)).toBe("integracoes");
  });
});

describe("nome do item", () => {
  it("padrão deixa o formulário vazio", () => {
    expect(labelsFormOf({ labels: { singular: "Item", plural: "Itens" }, customLabels: false })).toEqual({ singular: "", plural: "" });
  });

  it("exige os dois ou nenhum, até 40 caracteres", () => {
    expect(labelsError({ singular: "Imóvel", plural: "" })).not.toBeNull();
    expect(labelsError({ singular: "a".repeat(41), plural: "b" })).not.toBeNull();
    expect(labelsError({ singular: "", plural: " " })).toBeNull();
  });

  it("monta o patch aparado e percebe quando nada mudou", () => {
    expect(labelsPatch({ singular: " Imóvel ", plural: "Imóveis " })).toEqual({ labels: { singular: "Imóvel", plural: "Imóveis" } });
    expect(labelsChanged({ singular: "Imóvel ", plural: "Imóveis" }, { singular: "Imóvel", plural: "Imóveis" })).toBe(false);
  });
});

describe("regras da equipe", () => {
  it("ligar sem nenhum nível já permite a equipe (o servidor recusaria sem isso)", () => {
    expect(memberItemsPatch(rules, { enabled: true })).toEqual({ memberItems: { enabled: true, allowTeam: true } });
  });

  it("o padrão acompanha o nível que sobrou", () => {
    const current = { ...rules, enabled: true, allowTeam: true, allowAdmins: true };
    expect(memberItemsPatch(current, { allowTeam: false })).toEqual({
      memberItems: { allowTeam: false, defaultVisibility: "admins" },
    });
  });

  it("mudar só a disponibilidade não leva mais nada", () => {
    expect(memberItemsPatch(rules, { teamUpdatesAvailability: true })).toEqual({
      memberItems: { teamUpdatesAvailability: true },
    });
  });

  it("o último nível permitido não desliga enquanto a regra está ligada", () => {
    expect(isLastLevel({ ...rules, enabled: true, allowTeam: true }, "allowTeam")).toBe(true);
    expect(isLastLevel({ ...rules, allowTeam: true }, "allowTeam")).toBe(false);
  });
});

describe("formulário de campo", () => {
  it("nome obrigatório e sem repetir um campo ativo (acento e caixa não contam)", () => {
    expect(validateFieldForm(form({ label: "  " }), []).label).toBeTruthy();
    expect(validateFieldForm(form({ label: "BAIRRO" }), [def()]).label).toBeTruthy();
    expect(validateFieldForm(form({ label: "Bairro" }), [def()], "f1")).toEqual({});
    expect(validateFieldForm(form({ label: "Bairro" }), [def({ archivedAt: 1 })])).toEqual({});
  });

  it("lista precisa de opções, sem repetidas; várias escolhas não aceita vírgula", () => {
    expect(validateFieldForm(form({ type: "select", optionsText: "\n " }), []).options).toBeTruthy();
    expect(validateFieldForm(form({ type: "select", optionsText: "Casa\ncasa" }), []).options).toBeTruthy();
    expect(validateFieldForm(form({ type: "multiselect", optionsText: "A, B" }), []).options).toBeTruthy();
    expect(validateFieldForm(form({ type: "select", optionsText: "A, B\nC" }), [])).toEqual({});
  });

  it("criação leva só o que o tipo aceita", () => {
    expect(createFieldArgs(form({ type: "text", optionsText: "x", unit: "m²" }))).toEqual({
      label: "Quartos",
      type: "text",
      required: false,
      aiVisible: true,
      filterable: false,
    });
    expect(createFieldArgs(form({ type: "select", optionsText: "Venda\n\n Aluguel " })).options).toEqual(["Venda", "Aluguel"]);
  });

  it("edição não manda o tipo e unidade vazia apaga", () => {
    const args = updateFieldArgs(form({ type: "number", unit: " " }));
    expect(args).toMatchObject({ unit: "" });
    expect(args).not.toHaveProperty("type");
  });

  it("reordena um passo e para nas pontas", () => {
    expect(moveField(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveField(["a", "b"], "a", -1)).toBeNull();
    expect(moveField(["a", "b"], "b", 1)).toBeNull();
  });
});

describe("prévia do modelo", () => {
  const model: TemplateLike = {
    template: "imobiliaria",
    itemLabels: { singular: "Imóvel", plural: "Imóveis" },
    enablesShop: false,
    fields: [
      { key: "bairro", label: "Bairro", type: "text" },
      { key: "quartos", label: "Quartos", type: "number" },
      { key: "cidade", label: "Cidade", type: "text" },
      { key: "vagas", label: "Vagas", type: "number" },
    ],
  };

  it("separa o que cria, o que fica e o que conflita", () => {
    const defs = [def(), def({ _id: "f2", key: "quartos", label: "Dormitórios", type: "text" }), def({ _id: "f3", key: "x", label: "cidade" })];
    expect(templatePreview(model, defs, { customLabels: false, shop: false })).toMatchObject({
      toCreate: ["Vagas"],
      kept: ["Bairro"],
      conflicts: ["Quartos", "Cidade"],
      labels: model.itemLabels,
      turnsShopOn: false,
      overLimit: false,
    });
  });

  it("não troca o nome escolhido, avisa da Loja e do limite", () => {
    const many = Array.from({ length: 59 }, (_, i) => def({ _id: `f${i}`, key: `k${i}`, label: `Campo ${i}`, archivedAt: 1 }));
    const preview = templatePreview({ ...model, enablesShop: true }, many, { customLabels: true, shop: false });
    expect(preview).toMatchObject({ labels: null, turnsShopOn: true, overLimit: true });
  });
});
