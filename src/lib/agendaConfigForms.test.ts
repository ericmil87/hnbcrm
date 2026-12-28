import { describe, expect, it } from "vitest";
import type { Doc } from "../../convex/_generated/dataModel";
import { nameKey as serverNameKey } from "../../convex/lib/schedConfigOps";
import {
  changeRequirementKind, generalFromSettings, generalToPatch, newRequirement, newResourceForm, newServiceForm, generalErrors, nameKey, noticeFromMinutes, noticeToMinutes,
  resourceCreateArgs, resourceErrors, resourcePatchArgs, serviceCreateArgs, serviceErrors, serviceFormFrom, servicePatchArgs, stageChoiceGroups, withVariantKeys,
} from "./agendaConfigForms";

const svc = (over: Partial<Doc<"schedServices">> = {}) =>
  ({ _id: "s1", name: "Sessão", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 10, requirements: [{ role: "Sala", kind: "room" }], sortOrder: 0, active: true, ...over }) as unknown as Doc<"schedServices">;

describe("agendaConfigForms", () => {
  it("nameKey é o do servidor", () => {
    for (const s of ["  Sala   Dupla ", "AÇÃO", "Café"]) expect(nameKey(s)).toBe(serverNameKey(s));
  });
  it("antecedência escolhe a unidade", () => {
    expect(noticeFromMinutes(120)).toEqual({ value: "2", unit: "h" });
    expect(noticeFromMinutes(2880)).toEqual({ value: "2", unit: "d" });
    expect(noticeFromMinutes(90)).toEqual({ value: "90", unit: "min" });
    expect(noticeToMinutes({ value: "3", unit: "d" })).toBe(4320);
  });
  it("sala dupla: capacidade 2 vai nos args; profissional é sempre 1", () => {
    const f = { ...newResourceForm("room"), name: "Sala dupla", capacity: "2" };
    expect(resourceErrors(f, [])).toEqual({});
    expect(resourceCreateArgs(f)).toMatchObject({ kind: "room", capacity: 2 });
    expect(resourceErrors({ ...f, capacity: "0" }, []).capacity).toBeDefined();
    expect(resourceErrors({ ...f, capacity: "51" }, []).capacity).toBeDefined();
    expect(resourceErrors({ ...newResourceForm("person"), name: "Ana", capacity: "2" }, []).capacity).toBeDefined();
  });
  it("sala só do mesmo grupo: vai ligada, desliga com null e some quando a capacidade volta a 1", () => {
    const f = { ...newResourceForm("room"), name: "Sala dupla", capacity: "2" };
    expect(resourceCreateArgs(f)).not.toHaveProperty("sharedOnlyWithinParty");
    const on = { ...f, sharedOnlyWithinParty: true };
    expect(resourceCreateArgs(on)).toMatchObject({ sharedOnlyWithinParty: true });
    expect(resourcePatchArgs(on, f)).toEqual({ sharedOnlyWithinParty: true });
    expect(resourcePatchArgs(f, on)).toEqual({ sharedOnlyWithinParty: null });
    expect(resourcePatchArgs({ ...on, capacity: "1" }, on)).toEqual({ capacity: 1 });
    expect(resourceCreateArgs({ ...on, kind: "person", capacity: "1" })).not.toHaveProperty("sharedOnlyWithinParty");
  });
  it("grupo em salas diferentes: desligado não vai na criação; liga com true e desliga com null", () => {
    const f = { ...newServiceForm(), name: "Sessão" };
    expect(serviceCreateArgs(f)).not.toHaveProperty("splitParty");
    expect(serviceCreateArgs({ ...f, splitParty: true })).toMatchObject({ splitParty: true });
    expect(servicePatchArgs(f, { ...f, splitParty: true })).toEqual({ splitParty: null });
  });
  it("nome único e horário inválido", () => {
    const f = { ...newResourceForm("room"), name: "sala 1" };
    expect(resourceErrors(f, [{ _id: "a", name: "Sala 1" }]).name).toMatch(/Já existe/);
    expect(resourceErrors(f, [{ _id: "a", name: "Sala 1" }], "a").name).toBeUndefined();
    f.week[1] = [{ start: "20:00", end: "01:00" }];
    expect(resourceErrors(f, []).week).toMatch(/meia-noite/);
  });
  it("patch de recurso manda só o que mudou e null para desligar o membro", () => {
    const saved = { ...newResourceForm("person"), name: "Ana", teamMemberId: "m1" };
    expect(resourcePatchArgs(saved, saved)).toEqual({});
    expect(resourcePatchArgs({ ...saved, teamMemberId: "" }, saved)).toEqual({ teamMemberId: null });
    expect(resourcePatchArgs({ ...saved, name: "Ana B" }, saved)).toEqual({ name: "Ana B" });
  });
  it("serviço: duração + folgas <= 480, também nas variações", () => {
    const f = { ...newServiceForm(), name: "Sessão", durationMin: "470", bufferAfterMin: "20" };
    expect(serviceErrors(f, []).durationMin).toMatch(/480/);
    const g = { ...newServiceForm(), name: "X", bufferAfterMin: "30", variants: [{ key: "", name: "Longa", durationMin: "460" }] };
    expect(serviceErrors(g, []).variants).toMatch(/480/);
    expect(serviceErrors({ ...newServiceForm(), name: "Ok" }, [])).toEqual({});
  });
  it("serviço: nome repetido, itens repetidos, sem itens", () => {
    const f = { ...newServiceForm(), name: "sessão" };
    expect(serviceErrors(f, [{ _id: "x", name: "Sessão" }]).name).toBeDefined();
    expect(serviceErrors({ ...f, requirements: [] }, []).requirements).toBeDefined();
    const dup = { ...f, requirements: [newRequirement("person"), newRequirement("person").role === "Profissional" ? { ...newRequirement("person") } : newRequirement("person")] };
    expect(serviceErrors(dup, []).requirements).toMatch(/repetir/);
  });
  it("chaves de variação únicas e estáveis", () => {
    const v = withVariantKeys([{ key: "retorno", name: "Retorno", durationMin: "30" }, { key: "", name: "Retorno!", durationMin: "30" }, { key: "", name: "Primeira consulta", durationMin: "60" }]);
    expect(v.map((x) => x.key)).toEqual(["retorno", "retorno-2", "primeira-consult"]);
  });
  it("patch de serviço: só mudanças, null para limpar, booleano no padrão vira null", () => {
    const saved = serviceFormFrom(svc({ maxActivePerContact: 2, clientCanCancel: false, variants: [{ key: "r", name: "Retorno", durationMin: 30 }] }));
    expect(servicePatchArgs(saved, saved)).toEqual({});
    const f = { ...saved, maxActivePerContact: "", clientCanCancel: true, variants: [] };
    expect(servicePatchArgs(f, saved)).toEqual({ maxActivePerContact: null, clientCanCancel: null, variants: null });
    expect(servicePatchArgs({ ...saved, durationMin: "45" }, saved)).toEqual({ durationMin: 45 });
  });
  it("criação manda obrigatórios e só o que foge do padrão", () => {
    const f = { ...newServiceForm(), name: " Corte ", durationMin: "30", publicBookable: true, aiBookable: false };
    const a = serviceCreateArgs(f);
    expect(a).toMatchObject({ name: "Corte", durationMin: 30, publicBookable: true, aiBookable: false });
    expect(a).not.toHaveProperty("clientCanCancel");
    expect(a.requirements).toEqual([{ role: "Profissional", kind: "person" }]);
  });
  it("geral: patch mínimo e etapas sem perda", () => {
    const base = generalFromSettings({ gridMinutes: 30, minNoticeMin: 120, maxAdvanceDays: 60, smart: { mode: "rank", weights: { adjacency: 1, deadGap: 1, openNewResource: 1, earlyFirst: 1, balance: 0, preference: 1 }, minOffer: 3 } });
    expect(generalToPatch(base, base)).toEqual({});
    expect(generalToPatch({ ...base, gridMinutes: "15", onScheduledStageId: "st1" }, base)).toEqual({ gridMinutes: 15, funnel: { onScheduledStageId: "st1" } });
    expect(generalToPatch({ ...base, minNotice: { value: "1", unit: "d" } }, base)).toEqual({ minNoticeMin: 1440 });
    const g = stageChoiceGroups([{ _id: "b", name: "Vendas", stages: [{ _id: "a", name: "Novo" }, { _id: "l", name: "Perdido", isClosedLost: true }] }]);
    expect(g[0].options.map((o) => o.value)).toEqual(["a"]);
  });
  it("trocar o tipo do item zera vagas, exclusivo, escolhas e etiqueta; profissional não ocupa 2 vagas", () => {
    const room = { ...newRequirement("room"), units: "2", exclusive: true, resourceIds: ["r1"], tag: "x" };
    const person = changeRequirementKind(room, "person");
    expect(person).toMatchObject({ kind: "person", units: "", exclusive: false, resourceIds: [], tag: "" });
    const f = { ...newServiceForm(), name: "Sessão", requirements: [{ ...person, units: "2" }] };
    expect(serviceErrors(f, []).requirements).toMatch(/uma pessoa por vez/);
    expect(serviceErrors({ ...f, requirements: [person] }, [])).toEqual({});
  });
  it("sem desfecho: valida 30–720 e 0–23 e manda só o que mudou", () => {
    const base = generalFromSettings({ gridMinutes: 30, minNoticeMin: 120, maxAdvanceDays: 60, smart: { mode: "rank", weights: { adjacency: 1, deadGap: 1, openNewResource: 1, earlyFirst: 1, balance: 0, preference: 1 }, minOffer: 3 }, outcome: { graceMin: 120, noticeHour: 8 } });
    expect(generalToPatch({ ...base, outcomeGraceMin: "60" }, base)).toEqual({ outcome: { graceMin: 60 } });
    expect(generalErrors({ ...base, outcomeGraceMin: "10" }).outcomeGraceMin).toBeDefined();
    expect(generalErrors({ ...base, outcomeNoticeHour: "24" }).outcomeNoticeHour).toBeDefined();
    expect(generalErrors(base)).toEqual({});
  });
  it("prazo do pedido sem resposta: vazio = só vence quando o horário passar; 1–168 horas; `null` limpa", () => {
    const smart = { mode: "rank", weights: { adjacency: 1, deadGap: 1, openNewResource: 1, earlyFirst: 1, balance: 0, preference: 1 }, minOffer: 3 } as const;
    const off = generalFromSettings({ gridMinutes: 30, minNoticeMin: 120, maxAdvanceDays: 60, smart });
    expect(off.holdHours).toBe("");
    expect(generalErrors(off)).toEqual({});
    expect(generalToPatch(off, off)).toEqual({});
    expect(generalToPatch({ ...off, holdMode: "on", holdHours: "24" }, off)).toEqual({ approval: { holdHours: 24 } });
    const on = generalFromSettings({ gridMinutes: 30, minNoticeMin: 120, maxAdvanceDays: 60, smart, approval: { holdHours: 48 } });
    expect(on.holdHours).toBe("48");
    expect(generalToPatch({ ...on, holdHours: "" }, on)).toEqual({ approval: { holdHours: null } });
    expect(generalToPatch(on, on)).toEqual({});
    expect(generalErrors({ ...on, holdHours: "0" }).holdHours).toBeDefined();
    expect(generalErrors({ ...on, holdHours: "169" }).holdHours).toBeDefined();
    expect(generalErrors({ ...on, holdHours: "1.5" }).holdHours).toBeDefined();
    expect(generalErrors({ ...on, holdHours: "168" })).toEqual({});
    // Modo ligado + campo vazio é erro (não desliga); desligar é escolher o modo.
    expect(generalErrors({ ...on, holdHours: "" }).holdHours).toMatch(/obrigatório/);
    expect(generalToPatch({ ...on, holdMode: "off" }, on)).toEqual({ approval: { holdHours: null } });
    expect(generalToPatch({ ...off, holdMode: "on", holdHours: "" }, off)).toEqual({});
  });
});

describe("prazo do sinal no formulário geral", () => {
  const base = { gridMinutes: 30, minNoticeMin: 0, maxAdvanceDays: 60 } as never as Parameters<typeof generalFromSettings>[0];
  const saved = generalFromSettings(base);
  const on = { ...saved, depositMode: "on" as const, depositHoldMin: "15", depositRemindMin: "10" };
  it("desligado por padrão e sem patch; ligar, mudar e desligar mandam o grupo inteiro", () => {
    expect(saved.depositMode).toBe("off");
    expect(generalToPatch(saved, saved)).toEqual({});
    expect(generalToPatch(on, saved)).toEqual({ deposit: { holdMin: 15, remindMin: 10, trustClientWord: false } });
    expect(generalToPatch({ ...on, depositRemindMin: "" }, on)).toEqual({ deposit: { holdMin: 15, remindMin: null, trustClientWord: false } });
    expect(generalToPatch({ ...on, depositMode: "off" }, on)).toEqual({ deposit: { holdMin: null, remindMin: null } });
  });
  it("faixa e lembrete antes do prazo", () => {
    expect(generalErrors({ ...on, depositHoldMin: "4" }).depositHoldMin).toMatch(/5 a 720/);
    expect(generalErrors({ ...on, depositRemindMin: "15" }).depositRemindMin).toMatch(/antes do fim/);
    expect(generalErrors(on)).not.toHaveProperty("depositRemindMin");
    expect(generalErrors({ ...on, depositMode: "off", depositHoldMin: "x" })).not.toHaveProperty("depositHoldMin");
  });
});
describe("marcação rápida", () => {
  it("nasce desligada e só vai no patch quando muda", () => {
    const base = generalFromSettings({ gridMinutes: 30, minNoticeMin: 0, maxAdvanceDays: 60 } as never);
    expect(base.quickBooking).toBe(false);
    expect(generalToPatch(base, base)).toEqual({});
    expect(generalToPatch({ ...base, quickBooking: true }, base)).toEqual({ quickBooking: true });
  });
});

