import { describe, expect, it } from "vitest";
import { filterByChannel, funnelLeadSource } from "./funnelLeadSource";

const NOW = Math.floor(Date.now() / 3_600_000) * 3_600_000;
const base = { organizationId: "o1", boardId: "b1", days: null, showArchived: false, now: NOW, numberArgs: {} };

describe("funnelLeadSource", () => {
  it("filtro desligado: getLeads normal", () => {
    const s = funnelLeadSource(base);
    expect(s.useNoContact).toBe(false);
    expect(s.noContactArgs).toBeNull();
    expect(s.leadsArgs).toEqual({ organizationId: "o1", boardId: "b1", archivedOnly: false });
    expect(s.archivedNotice).toBe(false);
    expect(s.clockNotice).toBe(false);
  });

  it("filtro ligado: consulta própria com os dias e a hora cheia", () => {
    const s = funnelLeadSource({ ...base, days: 7 });
    expect(s.useNoContact).toBe(true);
    expect(s.noContactArgs).toEqual({ organizationId: "o1", boardId: "b1", noTeamContactForDays: 7, now: NOW });
  });

  it("número vai só nos args de getLeads", () => {
    const s = funnelLeadSource({ ...base, days: 7, numberArgs: { channelConfigId: "c1" } });
    expect(s.leadsArgs?.channelConfigId).toBe("c1");
    expect(s.noContactArgs).not.toHaveProperty("channelConfigId");
  });

  it("arquivados: filtro não vale, avisa e fica em getLeads", () => {
    const s = funnelLeadSource({ ...base, days: 7, showArchived: true });
    expect(s.useNoContact).toBe(false);
    expect(s.noContactArgs).toBeNull();
    expect(s.leadsArgs?.archivedOnly).toBe(true);
    expect(s.archivedNotice).toBe(true);
    expect(s.clockNotice).toBe(false);
  });

  it("sem funil: nada é consultado e não avisa", () => {
    const s = funnelLeadSource({ ...base, boardId: null, days: 7 });
    expect(s.leadsArgs).toBeNull();
    expect(s.noContactArgs).toBeNull();
    expect(s.clockNotice).toBe(false);
  });

  it("relógio inválido: volta para getLeads sem filtro e avisa", () => {
    for (const now of [NOW + 1, 0, Number.NaN]) {
      const s = funnelLeadSource({ ...base, days: 7, now });
      expect(s.useNoContact).toBe(false);
      expect(s.noContactArgs).toBeNull();
      expect(s.leadsArgs).not.toBeNull();
      expect(s.clockNotice).toBe(true);
    }
  });

  it("relógio inválido sem filtro não avisa", () => {
    expect(funnelLeadSource({ ...base, now: 1 }).clockNotice).toBe(false);
  });
});

describe("filterByChannel", () => {
  const leads = [{ id: 1, channelConfigId: "c1" }, { id: 2, channelConfigId: "c2" }, { id: 3 }];
  it("sem número devolve tudo", () => {
    expect(filterByChannel(leads, undefined)).toBe(leads);
  });
  it("com número fica só o do número", () => {
    expect(filterByChannel(leads, "c1")).toEqual([leads[0]]);
  });
  it("lista ainda não carregada continua undefined", () => {
    expect(filterByChannel(undefined, "c1")).toBeUndefined();
  });
});
