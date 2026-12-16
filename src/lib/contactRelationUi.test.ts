import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import {
  actionsMenuAiItems,
  aiMenuModel,
  aiQuiet,
  aiStateLine,
  aiTriggerLabel,
  asContactRelation,
  conversationContactRelation,
  needsRelationFrom,
  needsRelationText,
  relationChangedText,
  relationLabel,
  relationMetaLine,
  relationSheetTitle,
  relationSheetTitleFor,
  relationSheetModel,
  relationSheetSubtitle,
  RELATION_SHEET_TYPES,
  type RelationSheetMode,
  type ContactRelation,
  shortName,
  undoArgs,
  restoreLeadFor,
  offBusinessLeadWarning,
  needsRelationNoPermissionText,
} from "./contactRelationUi";
import { formatDate } from "./format";

const base = { paused: false, off: false, hasPendingDraft: false, canReply: true, canEditContact: true };

describe("aiTriggerLabel / aiStateLine", () => {
  it("texto do botão da IA por estado", () => {
    expect(aiTriggerLabel({ paused: false, off: false })).toBe("IA ativa");
    expect(aiTriggerLabel({ paused: true, off: false })).toBe("IA pausada");
    expect(aiTriggerLabel({ paused: false, off: true })).toBe("IA desligada");
    expect(aiTriggerLabel({ paused: false, off: false, waiting: true })).toBe("IA em espera");
  });

  it("contato que não é cliente mostra o tipo, acima de pausa e espera", () => {
    expect(aiTriggerLabel({ paused: false, off: true, relation: "personal" })).toBe("IA desligada · Pessoal");
    expect(aiTriggerLabel({ paused: true, off: false, waiting: true, relation: "supplier" })).toBe(
      "IA desligada · Fornecedor"
    );
    expect(aiStateLine({ paused: false, off: true, relation: "team" })).toBe("IA desligada · contato Equipe");
    expect(aiQuiet({ paused: false, off: false, relation: "automated" })).toBe(true);
  });

  it("Lead (cliente) não muda o rótulo", () => {
    expect(aiTriggerLabel({ paused: false, off: false, relation: "customer" })).toBe("IA ativa");
    expect(aiStateLine({ paused: true, off: false, relation: "customer" })).toBe("IA pausada nesta conversa");
    expect(aiQuiet({ paused: false, off: false, relation: "customer" })).toBe(false);
  });
});

describe("Só classificar no botão e no menu da IA", () => {
  const classify = { ...base, classify: true };
  it("rótulos: nunca 'IA ativa', 'pausada' nem 'em espera'; contato fora do comercial vence", () => {
    expect(aiTriggerLabel({ paused: false, off: false, classify: true })).toBe("IA só classificando");
    expect(aiTriggerLabel({ paused: false, off: false, waiting: true, classify: true })).toBe("IA só classificando");
    expect(aiStateLine({ paused: false, off: false, classify: true })).toBe("IA só classificando nesta conversa");
    expect(aiQuiet({ paused: false, off: false, classify: true })).toBe(false);
    expect(aiTriggerLabel({ paused: false, off: false, classify: true, relation: "personal" })).toBe("IA desligada · Pessoal");
  });
  it("esconde Assumir e Devolver à IA; Pedir resposta sugerida segue (sem rascunho pendente)", () => {
    expect(aiMenuModel(classify)).toEqual({ primary: ["ask"], secondary: ["notCustomer"] });
    expect(aiMenuModel({ ...classify, paused: true }).primary).toEqual(["ask"]);
    expect(aiMenuModel({ ...classify, hasPendingDraft: true }).primary).toEqual([]);
    expect(aiMenuModel({ ...classify, canReply: false }).primary).toEqual([]);
    expect(actionsMenuAiItems({ ...classify, showAiControls: true })).toEqual(["ask"]);
  });
});

describe("aiMenuModel", () => {
  it("IA ativa: assumir, pedir sugestão e, depois do separador, Não é cliente…", () => {
    expect(aiMenuModel(base)).toEqual({ primary: ["assume", "ask"], secondary: ["notCustomer"] });
  });

  it("rascunho pendente esconde Pedir resposta sugerida; pausada mostra Devolver à IA", () => {
    expect(aiMenuModel({ ...base, hasPendingDraft: true }).primary).toEqual(["assume"]);
    expect(aiMenuModel({ ...base, paused: true }).primary).toEqual(["return"]);
  });

  it("sem inbox:reply não há ações da IA; sem contacts:edit não há Não é cliente…", () => {
    expect(aiMenuModel({ ...base, canReply: false })).toEqual({ primary: [], secondary: ["notCustomer"] });
    expect(aiMenuModel({ ...base, canEditContact: false })).toEqual({ primary: ["assume", "ask"], secondary: [] });
  });

  it("contato marcado: só Virar lead e Trocar tipo…", () => {
    expect(aiMenuModel({ ...base, off: true, relation: "personal" })).toEqual({
      primary: ["turnLead", "changeType"],
      secondary: [],
    });
    expect(aiMenuModel({ ...base, relation: "partner", canEditContact: false })).toEqual({ primary: [], secondary: [] });
  });
});

describe("actionsMenuAiItems (⋮)", () => {
  it("repete as ações do botão da IA, sem o Não é cliente…", () => {
    expect(actionsMenuAiItems({ ...base, showAiControls: true })).toEqual(["assume", "ask"]);
    expect(actionsMenuAiItems({ ...base, paused: true, showAiControls: true })).toEqual(["return"]);
  });

  it("sem controles da IA no canal não há seção; contato marcado mostra Virar lead mesmo assim", () => {
    expect(actionsMenuAiItems({ ...base, showAiControls: false })).toEqual([]);
    expect(actionsMenuAiItems({ ...base, relation: "personal", showAiControls: false })).toEqual(["turnLead"]);
    expect(actionsMenuAiItems({ ...base, relation: "personal", canEditContact: false, showAiControls: true })).toEqual(
      []
    );
  });
});

describe("tipo do contato", () => {
  it("lê o tipo da linha ou do contato e ignora valores desconhecidos", () => {
    expect(conversationContactRelation({ contactRelation: "team" })).toBe("team");
    expect(conversationContactRelation({ contact: { relation: "personal" } })).toBe("personal");
    expect(conversationContactRelation({ contactRelation: "family" })).toBeUndefined();
    expect(conversationContactRelation(null)).toBeUndefined();
    expect(asContactRelation(42)).toBeUndefined();
  });

  it("rótulos e título da folha", () => {
    expect(relationLabel(undefined)).toBe("Sem tipo");
    expect(relationLabel("customer")).toBe("Lead");
    expect(relationSheetTitle("Mieko Kawano")).toBe("Quem é Mieko Kawano?");
    expect(relationSheetTitle("  ")).toBe("Quem é este contato?");
  });
});

describe("toasts e Desfazer", () => {
  it("usa o primeiro nome", () => {
    expect(shortName("Mieko Kawano")).toBe("Mieko");
    expect(shortName("")).toBe("Contato");
    expect(relationChangedText("Mieko Kawano", "personal")).toBe("Mieko agora está como Pessoal");
    expect(relationChangedText("Mieko Kawano", "customer")).toBe("Mieko agora é lead");
    expect(relationChangedText("Mieko", null)).toBe("Mieko agora está sem tipo");
  });

  it("desfazer volta ao tipo anterior e desarquiva só os leads arquivados pela chamada", () => {
    expect(undoArgs(undefined, ["l1", "l2"])).toEqual({ relation: null, restoreLeadIds: ["l1", "l2"] });
    expect(undoArgs("customer", [])).toEqual({ relation: "customer" });
    expect(undoArgs("personal", undefined)).toEqual({ relation: "personal" });
    expect(undoArgs("personal", ["l1"])).not.toHaveProperty("restoreLead");
  });

  it("restoreLead só ao sair de não-cliente", () => {
    expect(restoreLeadFor("personal", "customer")).toBe(true);
    expect(restoreLeadFor("team", null)).toBe(true);
    expect(restoreLeadFor(undefined, "customer")).toBe(false);
    expect(restoreLeadFor("customer", "personal")).toBe(false);
    expect(restoreLeadFor("personal", "supplier")).toBe(false);
  });
});

describe("relationMetaLine", () => {
  it("monta quem, quando e por onde", () => {
    const setAt = Date.UTC(2026, 10, 18, 15);
    expect(relationMetaLine({ setAt, source: "telegram" }, "Kenji")).toBe(
      `Marcado por Kenji em ${formatDate(setAt)} (pelo Telegram)`
    );
    expect(relationMetaLine({ setAt, source: "desconhecida" })).toBe(`Marcado em ${formatDate(setAt)}`);
    expect(relationMetaLine(null)).toBeNull();
  });
});

describe("needsRelationFrom", () => {
  it("lê o retorno { needsRelation, relation }", () => {
    expect(needsRelationFrom({ needsRelation: true, relation: "team" })).toBe("team");
    expect(needsRelationFrom({ ok: true })).toBeNull();
    expect(needsRelationFrom(null)).toBeNull();
    expect(needsRelationFrom("x")).toBeNull();
  });

  it("lê o ConvexError { code: needs_relation }", () => {
    expect(needsRelationFrom(new ConvexError({ code: "needs_relation", relation: "supplier" }))).toBe("supplier");
    expect(needsRelationFrom(new ConvexError({ code: "outro", relation: "supplier" }))).toBeNull();
    expect(needsRelationFrom(new ConvexError("Mensagem"))).toBeNull();
    expect(needsRelationFrom(new Error("boom"))).toBeNull();
  });

  it("tipo ausente ou inválido cai em Pessoal (ainda pede o tipo)", () => {
    expect(needsRelationFrom({ needsRelation: true })).toBe("personal");
  });

  it("texto do diálogo", () => {
    expect(needsRelationText("Mieko Kawano", "personal")).toBe(
      "Mieko Kawano está como Pessoal. A IA não responde contatos que não são clientes."
    );
    expect(needsRelationText("", "automated")).toMatch(/^Este contato está como Robô\./);
  });
});

describe("avisos sem permissão e na criação de lead", () => {
  it("diálogo needs_relation sem contacts:edit", () => {
    expect(needsRelationNoPermissionText("", "team")).toBe(
      "Este contato está como Equipe. Peça a um admin para mudar o tipo."
    );
  });

  it("aviso de lead manual para não-cliente", () => {
    expect(offBusinessLeadWarning("personal", true)).toBe(
      "Este contato está como Pessoal. Ao criar o lead ele continua sem IA. Virar lead?"
    );
    expect(offBusinessLeadWarning("supplier", false)).toBe(
      "Este contato está como Fornecedor. Ao criar o lead ele continua sem IA."
    );
  });
});

describe("folha Quem é …? (relationSheetModel)", () => {
  const cases: {
    mode: RelationSheetMode;
    bulk: boolean;
    current: ContactRelation | null | undefined;
    lead: "none" | "button" | "row";
    leadCurrent: boolean;
  }[] = [
    // Não é cliente…: nunca Lead para quem é lead ou não tem tipo
    { mode: "notCustomer", bulk: false, current: undefined, lead: "none", leadCurrent: false },
    { mode: "notCustomer", bulk: false, current: null, lead: "none", leadCurrent: false },
    { mode: "notCustomer", bulk: false, current: "customer", lead: "none", leadCurrent: false },
    { mode: "notCustomer", bulk: false, current: "personal", lead: "button", leadCurrent: false },
    { mode: "notCustomer", bulk: true, current: undefined, lead: "none", leadCurrent: false },
    { mode: "notCustomer", bulk: true, current: "personal", lead: "none", leadCurrent: false },
    // Trocar tipo… e lote em Contatos
    { mode: "change", bulk: false, current: undefined, lead: "row", leadCurrent: false },
    { mode: "change", bulk: false, current: "customer", lead: "row", leadCurrent: true },
    { mode: "change", bulk: false, current: "team", lead: "button", leadCurrent: false },
    { mode: "change", bulk: true, current: undefined, lead: "row", leadCurrent: false },
    { mode: "change", bulk: true, current: "customer", lead: "row", leadCurrent: true },
    { mode: "change", bulk: true, current: "supplier", lead: "row", leadCurrent: false },
  ];

  it.each(cases)("$mode bulk=$bulk current=$current", ({ mode, bulk, current, lead, leadCurrent }) => {
    const model = relationSheetModel({ mode, current, bulk });
    expect(model.lead).toBe(lead);
    expect(model.leadCurrent).toBe(leadCurrent);
    // Lead nunca está na lista de tipos; a ordem é a de sempre
    expect(model.types.map((t) => t.relation)).toEqual([...RELATION_SHEET_TYPES]);
    expect(model.types.map((t) => t.relation)).not.toContain("customer");
    // só o tipo atual (se fora do comercial) vem marcado
    expect(model.types.filter((t) => t.current).map((t) => t.relation)).toEqual(
      current && current !== "customer" ? [current] : []
    );
  });

  it("títulos por modo", () => {
    expect(relationSheetTitleFor("notCustomer", "Marina", undefined)).toBe("Marina não é cliente?");
    expect(relationSheetTitleFor("notCustomer", "  ", "customer")).toBe("Este contato não é cliente?");
    expect(relationSheetTitleFor("notCustomer", "Marina", "personal")).toBe("Quem é Marina?");
    expect(relationSheetTitleFor("change", "Marina", undefined)).toBe("Quem é Marina?");
    expect(relationSheetTitleFor("change", null, "team")).toBe("Quem é este contato?");
  });

  it("subtítulo só em Não é cliente…, sem Virar lead", () => {
    const sub = "A IA para de responder e o contato sai do funil. Dá para desfazer.";
    expect(relationSheetSubtitle({ mode: "notCustomer", current: undefined })).toBe(sub);
    expect(relationSheetSubtitle({ mode: "notCustomer", current: "customer" })).toBe(sub);
    expect(relationSheetSubtitle({ mode: "notCustomer", current: "personal" })).toBeNull();
    expect(relationSheetSubtitle({ mode: "notCustomer", current: undefined, bulk: true })).toContain("os contatos saem");
    expect(relationSheetSubtitle({ mode: "change", current: undefined })).toBeNull();
  });
});
