// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allowedTargets,
  commitLabel,
  draftScope,
  exceptionWarnings,
  impactName,
  initialDraft,
  MAX_EXCEPTION_DAYS,
  MAX_EXCEPTION_INTERVALS,
  rangesToIntervals,
  reviewSummary,
  scopeKey,
  validateDraft,
  withKind,
  isPeriodPast,
  type ExceptionDraft,
} from "./agendaExceptions";
import { EXCEPTIONS_COPY } from "./agendaExceptionsCopy";

const TODAY = "2026-12-07";
const edit = { canEdit: true, canManage: false };
const manage = { canEdit: true, canManage: true };
const none = { canEdit: false, canManage: false };

const draft = (over: Partial<ExceptionDraft> = {}): ExceptionDraft => ({
  ...initialDraft(TODAY),
  kind: "closed",
  resourceId: "r1",
  ...over,
});

describe("espelho do servidor", () => {
  it("os limites vêm das constantes do servidor", () => {
    expect(MAX_EXCEPTION_DAYS).toBe(60);
    expect(MAX_EXCEPTION_INTERVALS).toBe(6);
  });
  it("as mensagens de data e intervalos são as do servidor", () => {
    const src = readFileSync(join(__dirname, "..", "..", "convex", "lib", "schedExceptionOps.ts"), "utf8");
    expect(src).toContain("A data final precisa ser igual ou depois da inicial.");
    expect(src).toContain("Esse período já passou.");
    expect(src).toContain("Bloquear horário exige um recurso ou um tipo de recurso.");
  });
});

describe("allowedTargets", () => {
  it("edit age só sobre um recurso", () => {
    expect(allowedTargets(edit, "closed")).toEqual(["resource"]);
  });
  it("manage também escolhe tipo e agenda inteira", () => {
    expect(allowedTargets(manage, "closed")).toEqual(["resource", "kind", "org"]);
    expect(allowedTargets(manage, "custom")).toEqual(["resource", "kind", "org"]);
  });
  it("bloquear intervalo nunca vale para a agenda inteira", () => {
    expect(allowedTargets(manage, "block")).toEqual(["resource", "kind"]);
  });
  it("sem permissão não há alvo", () => {
    expect(allowedTargets(none, "closed")).toEqual([]);
  });
});

describe("withKind", () => {
  it("custom, extra e block nascem com um horário; closed não leva horários", () => {
    expect(withKind(draft({ kind: null }), "custom", edit).ranges).toEqual([{ start: "09:00", end: "12:00" }]);
    expect(withKind(draft({ ranges: [{ start: "10:00", end: "11:00" }] }), "block", edit).ranges).toEqual([{ start: "10:00", end: "11:00" }]);
    expect(withKind(draft({ ranges: [{ start: "10:00", end: "11:00" }] }), "closed", edit).ranges).toEqual([]);
  });
  it("trocar para block tira a agenda inteira do alvo", () => {
    expect(withKind(draft({ target: "org" }), "block", manage).target).toBe("resource");
  });
  it("edit nunca fica com alvo de org", () => {
    expect(withKind(draft({ target: "org" }), "closed", edit).target).toBe("resource");
  });
});

describe("validateDraft", () => {
  it("sem tipo, pede o tipo", () => {
    expect(validateDraft(draft({ kind: null }), TODAY, edit).kind).toBeTruthy();
  });
  it("fechar um recurso: válido", () => {
    expect(validateDraft(draft(), TODAY, edit)).toEqual({});
  });
  it("recurso, tipo e org pedem a escolha", () => {
    expect(validateDraft(draft({ resourceId: "" }), TODAY, edit).target).toBe(EXCEPTIONS_COPY.errors.resource);
    expect(validateDraft(draft({ target: "kind", resourceKind: "" }), TODAY, manage).target).toBe(EXCEPTIONS_COPY.errors.resourceKind);
    expect(validateDraft(draft({ target: "org" }), TODAY, manage)).toEqual({});
  });
  it("edit não fecha a agenda inteira nem um tipo", () => {
    expect(validateDraft(draft({ target: "org" }), TODAY, edit).target).toBeTruthy();
    expect(validateDraft(draft({ target: "kind", resourceKind: "room" }), TODAY, edit).target).toBeTruthy();
  });
  it("bloquear a agenda inteira é recusado com a frase do servidor", () => {
    const d = draft({ kind: "block", target: "org", ranges: [{ start: "10:00", end: "11:00" }] });
    expect(validateDraft(d, TODAY, manage).target).toBe(EXCEPTIONS_COPY.errors.blockNeedsResource);
  });
  it("datas: inválida, fora de ordem, acima de 60 dias e já passada", () => {
    expect(validateDraft(draft({ from: "", to: "" }), TODAY, edit).dates).toBe(EXCEPTIONS_COPY.errors.dates);
    expect(validateDraft(draft({ from: "2026-12-10", to: "2026-12-09" }), TODAY, edit).dates).toBe(EXCEPTIONS_COPY.errors.order);
    expect(validateDraft(draft({ from: "2026-12-07", to: "2027-02-06" }), TODAY, edit).dates).toBeDefined();
    expect(validateDraft(draft({ from: "2026-12-01", to: "2026-12-06" }), TODAY, edit).dates).toBe(EXCEPTIONS_COPY.errors.past);
  });
  it("exatamente 60 dias passa; 61 não", () => {
    expect(validateDraft(draft({ from: "2026-12-07", to: "2027-02-04" }), TODAY, edit).dates).toBeUndefined();
    expect(validateDraft(draft({ from: "2026-12-07", to: "2027-02-05" }), TODAY, edit).dates).toBe("Escolha no máximo 60 dias por vez.");
  });
  it("o servidor aceita início no passado se o fim não passou: a tela não inventa regra", () => {
    expect(validateDraft(draft({ from: "2026-12-01", to: "2026-12-07" }), TODAY, edit).dates).toBeUndefined();
  });
  it("horários: obrigatórios fora de closed, de 1 a 6, em ordem e sem sobrepor", () => {
    const base = draft({ kind: "custom" });
    expect(validateDraft({ ...base, ranges: [] }, TODAY, edit).ranges).toBeTruthy();
    expect(validateDraft({ ...base, ranges: [{ start: "", end: "12:00" }] }, TODAY, edit).ranges).toBe(EXCEPTIONS_COPY.errors.time);
    expect(validateDraft({ ...base, ranges: [{ start: "12:00", end: "09:00" }] }, TODAY, edit).ranges).toContain("O fim do turno");
    expect(
      validateDraft({ ...base, ranges: [{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }] }, TODAY, edit).ranges
    ).toContain("não podem se sobrepor");
    const seven = Array.from({ length: 7 }, (_, i) => ({ start: `${String(i * 3).padStart(2, "0")}:00`, end: `${String(i * 3 + 1).padStart(2, "0")}:00` }));
    expect(validateDraft({ ...base, ranges: seven }, TODAY, edit).ranges).toBeTruthy();
    expect(validateDraft({ ...base, ranges: [{ start: "09:00", end: "12:00" }, { start: "14:00", end: "18:00" }] }, TODAY, edit)).toEqual({});
  });
  it("closed ignora horários", () => {
    expect(validateDraft(draft({ ranges: [{ start: "", end: "" }] }), TODAY, edit)).toEqual({});
  });
});

describe("draftScope", () => {
  it("fechar um recurso: sem kind de exceção especial nem horários", () => {
    expect(draftScope(draft(), TODAY, edit)).toEqual({ resourceId: "r1", fromLocalDate: TODAY, toLocalDate: TODAY, kind: "closed" });
  });
  it("horário especial leva minutos", () => {
    const d = draft({ kind: "custom", from: "2026-12-12", to: "2026-12-12", ranges: [{ start: "09:00", end: "12:00" }] });
    expect(draftScope(d, TODAY, edit)).toEqual({
      resourceId: "r1",
      fromLocalDate: "2026-12-12",
      toLocalDate: "2026-12-12",
      kind: "custom",
      intervals: [{ startMin: 540, endMin: 720 }],
    });
  });
  it("tipo de recurso vai sem resourceId", () => {
    const s = draftScope(draft({ target: "kind", resourceKind: "room" }), TODAY, manage);
    expect(s).toMatchObject({ resourceKind: "room" });
    expect(s).not.toHaveProperty("resourceId");
  });
  it("agenda inteira vai sem recurso e sem tipo", () => {
    const s = draftScope(draft({ target: "org" }), TODAY, manage);
    expect(s).not.toHaveProperty("resourceId");
    expect(s).not.toHaveProperty("resourceKind");
  });
  it("formulário inválido = null", () => {
    expect(draftScope(draft({ resourceId: "" }), TODAY, edit)).toBeNull();
  });
});

describe("scopeKey", () => {
  it("muda com qualquer parte do escopo", () => {
    const a = draftScope(draft(), TODAY, edit)!;
    const b = draftScope(draft({ to: "2026-12-08" }), TODAY, edit)!;
    const c = draftScope(draft({ kind: "block", ranges: [{ start: "10:00", end: "11:00" }] }), TODAY, edit)!;
    expect(new Set([scopeKey(a), scopeKey(b), scopeKey(c)]).size).toBe(3);
    expect(scopeKey(a)).toBe(scopeKey({ ...a, toLocalDate: undefined }));
  });
});

describe("textos", () => {
  it("rangesToIntervals", () => {
    expect(rangesToIntervals([{ start: "09:00", end: "12:30" }])).toEqual([{ startMin: 540, endMin: 750 }]);
    expect(rangesToIntervals([{ start: "", end: "12:30" }])).toBeNull();
  });
  it("commitLabel segue a prévia", () => {
    expect(commitLabel({ total: 0, moved: 0, unplaced: 0 })).toBe("Gravar exceção");
    expect(commitLabel({ total: 2, moved: 2, unplaced: 0 })).toBe("Gravar e mover 2");
    expect(commitLabel({ total: 3, moved: 1, unplaced: 2 })).toBe("Gravar mesmo assim");
  });
  it("reviewSummary: tipo, escopo, período e horários", () => {
    const d = draft({ kind: "custom", from: "2026-12-12", to: "2026-12-12", ranges: [{ start: "09:00", end: "12:00" }] });
    expect(reviewSummary(d, [{ _id: "r1", name: "Dra. Ana" }])).toBe("Horário especial · Dra. Ana · sáb, 12/12 · 09:00–12:00");
  });
  it("impactName põe 'todas as salas' em minúsculas na frase", () => {
    expect(impactName("Todas as salas", "kind")).toBe("todas as salas");
    expect(impactName("Sala 1", "resource")).toBe("Sala 1");
  });
  it("nenhum texto usa o verbo Agendar", () => {
    expect(JSON.stringify(EXCEPTIONS_COPY)).not.toMatch(/\bagend(ar|e)\b/i);
  });
});

describe("exceptionWarnings", () => {
  const res = [{ _id: "r1", name: "Sala 1" }];
  const row = (kind: string, over: Record<string, unknown> = {}) => ({ localDate: "2026-12-12", kind, scopeType: "resource", resourceId: "r1", ...over }) as never;
  const custom = draft({ kind: "custom", from: "2026-12-12", to: "2026-12-12", ranges: [{ start: "09:00", end: "12:00" }] });
  it("custom onde já há custom: os horários se somam", () => {
    expect(exceptionWarnings(custom, [row("custom")], res)).toEqual([EXCEPTIONS_COPY.warnings.customExists]);
  });
  it("custom ou extra em dia fechado no mesmo nível: não vale", () => {
    expect(exceptionWarnings(custom, [row("closed")], res)).toEqual(["Este dia está fechado para Sala 1: o horário novo não vale enquanto o fechamento existir."]);
    expect(exceptionWarnings({ ...custom, kind: "extra" }, [row("closed")], res)).toHaveLength(1);
  });
  it("outro recurso, outro dia, outro nível ou outro tipo: sem aviso", () => {
    expect(exceptionWarnings(custom, [row("custom", { resourceId: "r2" })], res)).toEqual([]);
    expect(exceptionWarnings(custom, [row("custom", { localDate: "2026-12-13" })], res)).toEqual([]);
    expect(exceptionWarnings(custom, [row("closed", { scopeType: "org", resourceId: undefined })], res)).toEqual([]);
    expect(exceptionWarnings({ ...custom, kind: "extra" }, [row("custom")], res)).toEqual([]);
    expect(exceptionWarnings({ ...custom, kind: "closed" }, [row("custom")], res)).toEqual([]);
  });
  it("o nível de cima junta agenda inteira e tipo: custom para 'Todas as salas' com 'Toda a agenda' fechada, e o inverso", () => {
    const kindDraft = { ...custom, target: "kind" as const, resourceKind: "room" as const, resourceId: "" };
    const orgClosed = row("closed", { scopeType: "org", resourceId: undefined });
    expect(exceptionWarnings(kindDraft, [orgClosed], res)).toEqual(["Este dia está fechado para Todas as salas: o horário novo não vale enquanto o fechamento existir."]);
    const orgDraft = { ...custom, target: "org" as const, resourceId: "" };
    const kindClosed = row("closed", { scopeType: "kind", resourceId: undefined, resourceKind: "room" });
    expect(exceptionWarnings(orgDraft, [kindClosed], res)).toHaveLength(1);
    // Tipo diferente não interage, e linha de um recurso não conta para o nível de cima.
    expect(exceptionWarnings(kindDraft, [row("closed", { scopeType: "kind", resourceId: undefined, resourceKind: "person" })], res)).toEqual([]);
    expect(exceptionWarnings(kindDraft, [row("closed")], res)).toEqual([]);
  });
  it("custom sobre dia extra existente também soma", () => {
    expect(exceptionWarnings(custom, [row("extra")], res)).toEqual([EXCEPTIONS_COPY.warnings.extraExists]);
    expect(exceptionWarnings({ ...custom, kind: "extra" }, [row("extra")], res)).toEqual([]);
  });
  it("período com vários dias cita as datas que já têm exceção", () => {
    const multi = { ...custom, to: "2026-12-14" };
    const w = exceptionWarnings(multi, [row("custom", { localDate: "2026-12-12" }), row("custom", { localDate: "2026-12-14" }), row("custom", { localDate: "2026-12-20" })], res);
    expect(w).toEqual([`${EXCEPTIONS_COPY.warnings.customExists} Dias: sáb, 12/12 e seg, 14/12.`]);
  });
  it("vale para o período inteiro", () => {
    expect(exceptionWarnings({ ...custom, to: "2026-12-14" }, [row("custom", { localDate: "2026-12-13" })], res)).toHaveLength(1);
  });
});

describe("isPeriodPast", () => {
  it("reconhece a recusa do servidor", async () => {
    const { ConvexError } = await import("convex/values");
    expect(isPeriodPast(new ConvexError("Esse período já passou."))).toBe(true);
    expect(isPeriodPast(new ConvexError("outra"))).toBe(false);
    expect(isPeriodPast(new Error("Esse período já passou."))).toBe(false);
  });
});
