import { describe, expect, test } from "vitest";
import {
  DEFAULT_LOST_REASONS,
  LOST_REASONS_BY_SEGMENT,
  LOST_REASON_KEYS,
  isLostReasonKey,
  lostReasonsForSegment,
} from "./lostReasons";
import { SEGMENT_TEMPLATES } from "./onboardingTemplates";
import { computeCentralDashboard } from "./centralDashboard";
import { buildExportColumns, buildExportRow } from "./exportColumns";

describe("catálogo de motivos de perda", () => {
  const lists = [DEFAULT_LOST_REASONS, ...Object.values(LOST_REASONS_BY_SEGMENT)];

  test("chaves únicas, em inglês com underscore", () => {
    expect(new Set(LOST_REASON_KEYS).size).toBe(LOST_REASON_KEYS.length);
    for (const key of LOST_REASON_KEYS) expect(key).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  test("toda lista tem de 5 a 7 chaves do catálogo, sem repetir, e termina em other", () => {
    for (const list of lists) {
      expect(list.length).toBeGreaterThanOrEqual(5);
      expect(list.length).toBeLessThanOrEqual(7);
      expect(new Set(list).size).toBe(list.length);
      expect(list.every(isLostReasonKey)).toBe(true);
      expect(list.at(-1)).toBe("other");
    }
  });

  test("toda chave aparece em alguma lista", () => {
    expect(new Set(lists.flat())).toEqual(new Set(LOST_REASON_KEYS));
  });

  test("ramos da configuração inicial e hotelaria; desconhecido cai no padrão", () => {
    for (const { key } of SEGMENT_TEMPLATES) {
      expect(lostReasonsForSegment(key)).toBe(LOST_REASONS_BY_SEGMENT[key] ?? DEFAULT_LOST_REASONS);
    }
    expect(lostReasonsForSegment("hotelaria")).toContain("no_vacancy");
    expect(lostReasonsForSegment("financeiro")).toBe(LOST_REASONS_BY_SEGMENT.servicos);
    for (const unknown of [undefined, null, "", "padaria", "outro", "toString"]) {
      expect(lostReasonsForSegment(unknown)).toBe(DEFAULT_LOST_REASONS);
    }
    expect(isLostReasonKey("caro")).toBe(false);
    expect(isLostReasonKey(1)).toBe(false);
  });
});

describe("Central e exportação", () => {
  const dashboard = (leads: Array<Record<string, unknown>>) =>
    computeCentralDashboard({
      from: "2026-10-01", to: "2026-10-01", timezone: "UTC", truncated: false, openNow: 0,
      conversations: [], leadsById: new Map(), membersById: new Map(), units: [], departments: [],
      stages: [], boards: [], transfers: [], handoffs: [], adSpend: [], nonCustomerContactIds: new Set(),
      leadsCreated: [],
      leadsClosed: leads.map((l) => ({ closedType: "lost", closedAt: Date.UTC(2026, 9, 1, 12), value: 0, ...l })),
    } as unknown as Parameters<typeof computeCentralDashboard>[0]).lostReasons;

  test("sem chave, o agrupamento por texto de sempre", () => {
    expect(dashboard([{ closedReason: "Preço" }, { closedReason: " Preço " }, {}])).toEqual([
      { reason: "Preço", count: 2 },
      { reason: "Sem motivo informado", count: 1 },
    ]);
  });

  test("com chave, agrupa por ela (rótulo pt-BR de reserva, único) seja qual for o detalhe", () => {
    expect(
      dashboard([
        { lossReasonKey: "price" },
        { lossReasonKey: "price", closedReason: "queria parcelar" },
        { closedReason: "Preço" },
        { closedReason: "sumiu" },
      ])
    ).toEqual([
      { reason: "Preço", count: 3, lossReasonKey: "price" },
      { reason: "sumiu", count: 1 },
    ]);
  });

  test("exportação: chave no fim e rótulo no idioma de quem pediu; sem chave, o texto", () => {
    const columns = buildExportColumns("leads", [{ key: "x", name: "X", type: "text", entityType: "lead" }]);
    expect(columns.slice(-2)).toEqual(["cf_x", "lossReasonKey"]);
    const row = (doc: Record<string, unknown>) => buildExportRow("leads", doc, { locale: "en" }, []);
    expect(row({ lossReasonKey: "price", closedReason: "10% off" })).toMatchObject({
      closedReason: "Price · 10% off", lossReasonKey: "price",
    });
    expect(row({ closedReason: "achou caro" })).toMatchObject({ closedReason: "achou caro", lossReasonKey: "" });
  });
});
