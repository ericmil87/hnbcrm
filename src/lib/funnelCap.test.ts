import { describe, expect, it } from "vitest";
import { funnelCapNotice } from "./funnelCap";

const base = { showArchived: false };

describe("funnelCapNotice", () => {
  it("não mostra enquanto carrega", () => {
    expect(funnelCapNotice({ ...base, loaded: undefined, counts: { count: 300, capped: false } })).toBeNull();
    expect(funnelCapNotice({ ...base, loaded: 200, counts: undefined })).toBeNull();
  });
  it("não mostra em funil pequeno", () => {
    expect(funnelCapNotice({ ...base, loaded: 40, counts: { count: 40, capped: false } })).toBeNull();
  });
  it("não mostra com exatamente 200 leads", () => {
    expect(funnelCapNotice({ ...base, loaded: 200, counts: { count: 200, capped: false } })).toBeNull();
  });
  it("não mostra se a lista não bateu no teto (contagem adiantada)", () => {
    expect(funnelCapNotice({ ...base, loaded: 150, counts: { count: 260, capped: false } })).toBeNull();
  });
  it("mostra o total real acima do teto", () => {
    const n = funnelCapNotice({ ...base, loaded: 200, counts: { count: 340, capped: false } });
    expect(n?.total).toBe(340);
    expect(n?.text).toBe("Mostrando os 200 leads mais recentes de 340. Os mais antigos não aparecem aqui.");
  });
  it("diz 'mais de' quando a contagem estourou o próprio teto", () => {
    const n = funnelCapNotice({ ...base, loaded: 200, counts: { count: 500, capped: true } });
    expect(n?.total).toBeNull();
    expect(n?.text).toContain("de mais de 500.");
  });
  it("não mostra em arquivados (a contagem é só de ativos)", () => {
    expect(funnelCapNotice({ loaded: 200, counts: { count: 900, capped: true }, showArchived: true })).toBeNull();
  });
});
