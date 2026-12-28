import { describe, expect, it } from "vitest";
import {
  CARD_METRICS,
  CARD_SPLITS,
  CARD_VIEWS,
  LAYOUT_TEMPLATES,
  MAX_CARDS_PER_PAGE,
  MAX_FIELD_KEY_LENGTH,
  MAX_PAGES_PER_ORG,
  REPORT_PAGE_KEYS,
  TEMPLATE_ROLES,
  TEMPLATE_SEGMENTS,
  WIDGET_CATALOG,
  WIDGET_IDS,
  cardNeedsTeamAccess,
  cardSplits,
  cardViews,
  isAllowedSize,
  isValidCardConfig,
  isWidgetId,
  templateSegmentFor,
  widgetNeedsTeamAccess,
  type TemplateItem,
} from "./widgetCatalog";

describe("catálogo de cartões", () => {
  it("ids únicos, em snake_case, e tamanho padrão permitido", () => {
    expect(new Set(WIDGET_IDS).size).toBe(WIDGET_IDS.length);
    for (const id of WIDGET_IDS) {
      expect(id).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(isAllowedSize(id, WIDGET_CATALOG[id].defaultSize)).toBe(true);
      expect(WIDGET_CATALOG[id].surfaces.length).toBeGreaterThan(0);
    }
    expect(isWidgetId("toString")).toBe(false);
  });
});

describe("modelos", () => {
  const pages = (): Array<{ name: string; surface: "painel" | "relatorios"; role: string; items: readonly TemplateItem[] }> =>
    TEMPLATE_SEGMENTS.flatMap((segment) =>
      TEMPLATE_ROLES.flatMap((role) => {
        const t = LAYOUT_TEMPLATES[segment][role];
        return [
          { name: `${segment}/${role}/painel`, surface: "painel" as const, role, items: t.painel },
          ...REPORT_PAGE_KEYS.map((key) => ({
            name: `${segment}/${role}/${key}`,
            surface: "relatorios" as const,
            role,
            items: t.relatorios[key],
          })),
        ];
      })
    );

  it("só referenciam cartões existentes, no lugar e tamanho permitidos, sem repetir", () => {
    for (const page of pages()) {
      expect(page.items.length, page.name).toBeLessThanOrEqual(MAX_CARDS_PER_PAGE);
      expect(new Set(page.items.map((i) => i.widgetId)).size, page.name).toBe(page.items.length);
      for (const { widgetId, size } of page.items) {
        const where = `${page.name}: ${widgetId} ${size}`;
        expect(isWidgetId(widgetId), where).toBe(true);
        expect(isAllowedSize(widgetId, size), where).toBe(true);
        expect(WIDGET_CATALOG[widgetId].surfaces, where).toContain(page.surface);
      }
    }
  });

  it("atendente não recebe cartão que compara pessoas; gestor não recebe o Meu painel", () => {
    for (const page of pages()) {
      const forbidden = page.role === "atendente" ? "team" : "self";
      for (const { widgetId } of page.items) {
        expect(WIDGET_CATALOG[widgetId].audience, `${page.name}: ${widgetId}`).not.toBe(forbidden);
      }
    }
  });

  it("hotelaria mantém os blocos da Central atual", () => {
    const { relatorios } = LAYOUT_TEMPLATES.hotelaria.gestor;
    const all = new Set(REPORT_PAGE_KEYS.flatMap((key) => relatorios[key].map((i) => i.widgetId)));
    const central = [
      // Visão geral
      "conversations", "new_leads", "sales", "lead_outcome", "sales_value", "avg_sale_value", "response_time",
      "ai_only", "ai_help_requests", "open_conversations", "daily_movement", "daily_sales_value", "funnel_now",
      "contact_kinds",
      // Por hotel, Marketing e Atendimento
      "unit_sales", "unit_performance", "ad_spend", "ad_return", "cost_per_sale", "source_performance",
      "loss_reasons", "ai_team_split", "by_department", "service_by_member",
    ] as const;
    for (const id of central) expect(all.has(id), id).toBe(true);
  });

  it("tarefas: as minhas nos dois papéis, a equipe só no gestor, o período no Painel do gestor e em Relatórios", () => {
    for (const segment of TEMPLATE_SEGMENTS) {
      const { gestor, atendente } = LAYOUT_TEMPLATES[segment];
      const ids = (items: readonly { widgetId: string }[]) => items.map((i) => i.widgetId).filter((id) => id.startsWith("tasks_"));
      expect(ids(gestor.painel)).toEqual(["tasks_mine", "tasks_team", "tasks_period"]);
      expect(ids(atendente.painel)).toEqual(["tasks_mine"]);
      expect(ids(gestor.relatorios.service)).toEqual(["tasks_period"]);
      expect(ids(atendente.relatorios.service)).toEqual(["tasks_period"]);
    }
    expect(widgetNeedsTeamAccess("tasks_team")).toBe(true);
    expect(widgetNeedsTeamAccess("tasks_mine")).toBe(false);
    expect(widgetNeedsTeamAccess("tasks_period")).toBe(false);
    // Conta de uma pessoa: sem a tabela por pessoa, com as próprias.
    // Sem ler tarefas, nenhum dos três entra (a tela esconde pelo `requires.permission`).
    expect(WIDGET_CATALOG.tasks_team.requires).toEqual({ permission: "tasks:view_own", minMembers: 2 });
    expect(WIDGET_CATALOG.tasks_mine.requires).toEqual({ permission: "tasks:view_own" });
    expect(WIDGET_CATALOG.tasks_period.requires).toEqual({ permission: "tasks:view_own" });
  });

  it("ramo do cadastro vira modelo, com serviços como padrão", () => {
    expect(templateSegmentFor("saude")).toBe("clinica");
    expect(templateSegmentFor("ecommerce")).toBe("loja");
    expect(templateSegmentFor("outro")).toBe("servicos");
    expect(templateSegmentFor("saas")).toBe("servicos");
    expect(templateSegmentFor("educacao")).toBe("educacao");
    expect(LAYOUT_TEMPLATES.educacao.gestor.relatorios.overview.map((i) => i.widgetId).slice(7)).toEqual([
      "by_custom_field", "leads_by_source", "sales_by_member", "waiting_time", "loss_reasons", "funnel_now",
    ]);
    expect(templateSegmentFor(undefined)).toBe("servicos");
  });
});

describe("cartão em 3 passos", () => {
  const base = { period: "page" } as const;

  it("aceita combinações do registro", () => {
    for (const config of [
      { metric: "sales", splitBy: "total", view: "number" },
      { metric: "sales_conversion", splitBy: "total", view: "ratio" },
      { metric: "new_leads", splitBy: "day", view: "line" },
      { metric: "new_leads", splitBy: "custom_field", view: "stacked", fieldKey: "tipo_imovel" },
      { metric: "response_time", splitBy: "total", view: "band" },
    ]) {
      expect(isValidCardConfig({ ...base, ...config }), JSON.stringify(config)).toBe(true);
    }
  });

  it("recusa o resto", () => {
    for (const config of [
      { metric: "sales", splitBy: "total", view: "bars" },
      { metric: "sales_value", splitBy: "source", view: "stacked" },
      { metric: "inbound_messages", splitBy: "member", view: "bars" },
      { metric: "response_time", splitBy: "day", view: "line" },
      { metric: "sales", splitBy: "custom_field", view: "bars" },
      { metric: "sales", splitBy: "day", view: "line", fieldKey: "x" },
      { metric: "satisfaction", splitBy: "total", view: "number" },
      { metric: "sales", splitBy: "total", view: "number", period: "7d" },
    ]) {
      expect(isValidCardConfig({ ...base, ...config }), JSON.stringify(config)).toBe(false);
    }
    expect(isValidCardConfig(null)).toBe(false);
  });

  it("toda medida tem ao menos uma divisão, e toda opção oferecida é aceita", () => {
    for (const metric of CARD_METRICS) {
      expect(cardSplits(metric)).toContain("total");
      for (const splitBy of CARD_SPLITS) {
        for (const view of cardViews(metric, splitBy)) {
          expect(CARD_VIEWS).toContain(view);
          const fieldKey = splitBy === "custom_field" ? "campo" : undefined;
          expect(isValidCardConfig({ metric, splitBy, view, period: "page", ...(fieldKey && { fieldKey }) })).toBe(true);
        }
      }
    }
    expect(cardNeedsTeamAccess({ splitBy: "member" })).toBe(true);
  });

  it("recusa chave a mais e campo vazio ou longo demais", () => {
    const custom = { metric: "sales", splitBy: "custom_field", view: "bars", period: "page" };
    expect(isValidCardConfig({ ...custom, fieldKey: "a".repeat(MAX_FIELD_KEY_LENGTH) })).toBe(true);
    expect(isValidCardConfig({ ...custom, fieldKey: "a".repeat(MAX_FIELD_KEY_LENGTH + 1) })).toBe(false);
    expect(isValidCardConfig({ ...custom, fieldKey: "   " })).toBe(false);
    expect(isValidCardConfig({ ...custom, fieldKey: "tipo", extra: 1 })).toBe(false);
    expect(isValidCardConfig({ metric: "sales", splitBy: "total", view: "number", period: "page", title: "x" })).toBe(false);
  });

  it("acesso de equipe: cartão de equipe e criado por pessoa", () => {
    expect(widgetNeedsTeamAccess("team_now")).toBe(true);
    expect(widgetNeedsTeamAccess("day_summary")).toBe(true);
    expect(widgetNeedsTeamAccess("my_day_summary")).toBe(false);
    expect(widgetNeedsTeamAccess("member_results")).toBe(false);
    expect(widgetNeedsTeamAccess("custom_card", { splitBy: "member" })).toBe(true);
    expect(widgetNeedsTeamAccess("custom_card", { splitBy: "source" })).toBe(false);
    expect(widgetNeedsTeamAccess("custom_card")).toBe(false);
  });

  it("limites", () => {
    expect([MAX_CARDS_PER_PAGE, MAX_PAGES_PER_ORG]).toEqual([30, 10]);
  });
});
