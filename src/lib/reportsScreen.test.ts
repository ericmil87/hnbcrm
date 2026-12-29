import { describe, expect, it } from "vitest";
import type { ReportsAccessResult } from "@/hooks/useReportsAccess";
import { LAYOUT_TEMPLATES, TEMPLATE_SEGMENTS } from "../../convex/lib/widgetCatalog";
import {
  meetsRequirements,
  missingRequirement,
  pageTitle,
  reportsNavVisible,
  reportsScreen,
  requestedPage,
  shopOn,
  shownItems,
  type AccountFacts,
} from "./reportsScreen";

const access = (over: Partial<ReportsAccessResult> = {}) =>
  ({ enabled: true, access: "team", canSeeTeam: true, reports: "on", memberId: "m1", ...over }) as ReportsAccessResult;

const simple: AccountFacts = {
  modules: { units: false, departments: false, attribution: false, scheduling: false, catalog: false },
  ai: false,
  members: 1,
  sources: 0,
  numbers: 1,
  selectField: false,
};

describe("reportsScreen", () => {
  it("carregando, erro e interruptor desligado ficam na tela de antes", () => {
    expect(reportsScreen(undefined)).toBe("current");
    expect(reportsScreen(null)).toBe("current");
    for (const reports of ["on", "can_enable", "needs_plan", "hidden"] as const) {
      expect(reportsScreen(access({ enabled: false, reports }))).toBe("current");
    }
  });

  it("ligado, cada estado do módulo tem a sua tela", () => {
    expect(reportsScreen(access())).toBe("new");
    expect(reportsScreen(access({ reports: "can_enable" }))).toBe("invite");
    expect(reportsScreen(access({ reports: "needs_plan" }))).toBe("plan");
    expect(reportsScreen(access({ reports: "hidden" }))).toBe("unavailable");
    expect(reportsScreen(access({ access: "none" }))).toBe("forbidden");
  });

  it("o menu só muda com o interruptor ligado", () => {
    for (const off of [undefined, null, access({ enabled: false, reports: "hidden" })]) {
      expect(reportsNavVisible(off, true)).toBe(true);
      expect(reportsNavVisible(off, false)).toBe(false);
    }
    expect(reportsNavVisible(access({ reports: "can_enable" }), false)).toBe(true);
    expect(reportsNavVisible(access({ reports: "hidden" }), true)).toBe(false);
  });
});

describe("cartões que cabem na conta", () => {
  const all = { canSeeTeam: true, has: () => true };

  it("conta sem nenhum módulo ainda abre a visão geral com conteúdo, em qualquer ramo", () => {
    for (const segment of TEMPLATE_SEGMENTS) {
      const ids = shownItems(LAYOUT_TEMPLATES[segment].gestor.relatorios.overview, simple, all).map((i) => i.widgetId);
      expect(ids).toEqual(expect.arrayContaining(["what_changed", "lead_outcome", "new_leads", "sales", "daily_movement", "waiting_time"]));
      expect(ids).not.toContain("unit_sales");
    }
  });

  it("mantém a ordem do layout e tira oculto, desconhecido e sem componente", () => {
    const items = [
      { widgetId: "sales", size: "P" as const },
      { widgetId: "new_leads", size: "P" as const, hidden: true },
      { widgetId: "cartao_do_futuro", size: "M" as const },
      { widgetId: "funnel_now", size: "M" as const },
      { widgetId: "lead_outcome", size: "G" as const },
    ];
    expect(shownItems(items, simple, { canSeeTeam: true, has: (id) => id !== "funnel_now" }).map((i) => i.widgetId)).toEqual([
      "sales",
      "lead_outcome",
    ]);
  });

  it("cartão de equipe some para quem não vê a equipe, inclusive o criado com divisão por pessoa", () => {
    const facts = { ...simple, members: 3 };
    const items = [
      { widgetId: "sales_by_member", size: "M" as const },
      { widgetId: "custom_card", size: "M" as const, config: { metric: "sales", splitBy: "member", period: "page", view: "bars" } },
    ];
    expect(shownItems(items, facts, all)).toHaveLength(2);
    expect(shownItems(items, facts, { ...all, canSeeTeam: false })).toHaveLength(0);
  });

  it("requisitos: módulo, IA, pessoas, origens e campo", () => {
    expect(meetsRequirements("unit_sales", simple)).toBe(false);
    expect(meetsRequirements("ai_only", { ...simple, ai: true })).toBe(true);
    expect(meetsRequirements("sales_by_member", simple)).toBe(false);
    expect(meetsRequirements("leads_by_source", simple)).toBe(false);
    expect(meetsRequirements("leads_by_source", { ...simple, modules: { ...simple.modules, attribution: true } })).toBe(true);
    expect(meetsRequirements("by_custom_field", simple)).toBe(false);
    // Sem valor anotado o cartão aparece como convite.
    expect(meetsRequirements("sales_value", simple)).toBe(true);
    expect(meetsRequirements("monthly_goal", simple)).toBe(false);
  });

  it("agenda de hoje: módulo e permissão; compromissos do calendário: só a permissão", () => {
    const can: AccountFacts["can"] = (category, level) => category === "agenda" && level === "view_own";
    const scheduling = { ...simple, modules: { ...simple.modules, scheduling: true } };
    expect(meetsRequirements("agenda_today", { ...simple, can })).toBe(false);
    expect(meetsRequirements("agenda_today", { ...scheduling, can })).toBe(true);
    expect(meetsRequirements("agenda_today", { ...scheduling, can: () => false })).toBe(false);
    expect(meetsRequirements("agenda_upcoming", { ...simple, can })).toBe(true);
    expect(meetsRequirements("agenda_upcoming", { ...simple, can: () => false })).toBe(false);
    expect(meetsRequirements("recent_activity", { ...simple, can })).toBe(false);
    // O motivo na galeria: a permissão que falta aqui não é a de relatórios.
    expect(missingRequirement("recent_activity", { ...simple, can })).toBe("own_permission");
    expect(missingRequirement("agenda_today", { ...simple, can })).toBe("scheduling");
  });

  it("tarefas: sem ler tarefas (tasks: none) os três cartões não entram, com o motivo de acesso", () => {
    const team = { ...simple, members: 3 };
    const noTasks = (category: string) => category !== "tasks";
    for (const id of ["tasks_mine", "tasks_team", "tasks_period"] as const) {
      expect(meetsRequirements(id, { ...team, can: () => true }), id).toBe(true);
      expect(meetsRequirements(id, { ...team, can: noTasks }), id).toBe(false);
      expect(missingRequirement(id, { ...team, can: noTasks }), id).toBe("own_permission");
    }
    // Com a permissão e uma pessoa só, o motivo da equipe continua o das pessoas.
    expect(missingRequirement("tasks_team", { ...simple, members: 1, can: () => true })).toBe("members");
  });

  it("vendas do catálogo: módulo, extensão Loja e permissão de relatórios", () => {
    const on = { ...simple, modules: { ...simple.modules, catalog: true }, shop: true, can: () => true };
    expect(meetsRequirements("catalog_sales", on)).toBe(true);
    expect(meetsRequirements("catalog_sales", { ...on, modules: simple.modules })).toBe(false);
    expect(meetsRequirements("catalog_sales", { ...on, shop: false })).toBe(false);
    expect(meetsRequirements("catalog_sales", { ...on, can: () => false })).toBe(false);
    // Sem escolha gravada: ligada só em quem já tinha o catálogo antes de a liberação existir.
    expect(shopOn({})).toBe(true);
    expect(shopOn({ catalog: { released: true } })).toBe(false);
    expect(shopOn({ catalog: { released: true, extensions: { shop: true } } })).toBe(true);
    expect(shopOn({ catalog: { extensions: { shop: false } } })).toBe(false);
  });
});

describe("páginas", () => {
  it("nomeia as fixas e usa o título das próprias", () => {
    expect(pageTitle({ kind: "builtin" })).toBe("Visão geral");
    expect(pageTitle({ kind: "builtin", pageKey: "sources" })).toBe("Origem e anúncios");
    expect(pageTitle({ kind: "org", pageKey: "p1", title: "Lançamento do Lago" })).toBe("Lançamento do Lago");
  });

  it("aceita os endereços da tela de antes", () => {
    expect(requestedPage(new URLSearchParams("aba=marketing"))).toBe("sources");
    expect(requestedPage(new URLSearchParams("aba=hoteis"))).toBe("units");
    expect(requestedPage(new URLSearchParams("pagina=team&aba=hoteis"))).toBe("team");
    expect(requestedPage(new URLSearchParams("aba=outra"))).toBeNull();
  });
});
