// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  SCOPE_ALL,
  buildMemberScope,
  canSeeConversation,
  conversationVerdictWithoutLead,
  normalizeOwnerIds,
  ownsChannel,
  seesWholeOrg,
  type MemberScope,
} from "./memberScope";

const mid = (s: string) => s as Id<"teamMembers">;
const cid = (s: string) => s as Id<"channelConfigs">;
const lid = (s: string) => s as Id<"leads">;

const A = { _id: mid("mA"), role: "agent" as const, type: "human" as const };
const B = { _id: mid("mB"), role: "agent" as const, type: "human" as const };
const channels = [
  { _id: cid("chA"), ownerMemberIds: [mid("mA")] },
  { _id: cid("chB"), ownerMemberIds: [mid("mB"), mid("mX")] },
  { _id: cid("chNone") },
  { _id: cid("chEmpty"), ownerMemberIds: [] },
];

describe("seesWholeOrg", () => {
  test("admin, gerente e IA veem tudo; agent e papel desconhecido não", () => {
    expect(seesWholeOrg({ role: "admin", type: "human" })).toBe(true);
    expect(seesWholeOrg({ role: "manager", type: "human" })).toBe(true);
    expect(seesWholeOrg({ role: "ai", type: "ai" })).toBe(true);
    expect(seesWholeOrg({ role: "agent", type: "ai" })).toBe(true);
    expect(seesWholeOrg({ role: "agent", type: "human" })).toBe(false);
    expect(seesWholeOrg({ role: "ai", type: "human" })).toBe(false);
    expect(seesWholeOrg({ role: "owner" as never, type: "human" })).toBe(false);
  });
});

describe("buildMemberScope", () => {
  test("módulo desligado: todo mundo é SCOPE_ALL (mesmo objeto)", () => {
    expect(buildMemberScope(A, false, channels)).toBe(SCOPE_ALL);
  });
  test("módulo ligado: admin e gerente continuam vendo tudo", () => {
    expect(buildMemberScope({ ...A, role: "admin" }, true, channels)).toBe(SCOPE_ALL);
    expect(buildMemberScope({ ...A, role: "manager" }, true, channels)).toBe(SCOPE_ALL);
  });
  test("módulo ligado: agent fica com os números de que é responsável", () => {
    const scope = buildMemberScope(A, true, channels);
    expect(scope.all).toBe(false);
    if (scope.all) throw new Error("unreachable");
    expect([...scope.ownedChannelIds]).toEqual(["chA"]);
    expect(scope.memberId).toBe("mA");
  });
  test("agent sem nenhum número: escopo restrito e vazio", () => {
    const scope = buildMemberScope({ ...A, _id: mid("mZ") }, true, channels);
    if (scope.all) throw new Error("unreachable");
    expect(scope.ownedChannelIds.size).toBe(0);
  });
  test("número com dois responsáveis entra para os dois", () => {
    const b = buildMemberScope(B, true, channels);
    const x = buildMemberScope({ ...A, _id: mid("mX") }, true, channels);
    if (b.all || x.all) throw new Error("unreachable");
    expect(b.ownedChannelIds.has("chB")).toBe(true);
    expect(x.ownedChannelIds.has("chB")).toBe(true);
  });
});

describe("canSeeConversation", () => {
  const scopeA = buildMemberScope(A, true, channels) as Extract<MemberScope, { all: false }>;

  test("SCOPE_ALL vê qualquer conversa, inclusive sem número", () => {
    expect(canSeeConversation(SCOPE_ALL, {})).toBe(true);
    expect(conversationVerdictWithoutLead(SCOPE_ALL, { leadId: lid("l1") })).toBe(true);
  });
  test("responsável pelo número vê", () => {
    expect(canSeeConversation(scopeA, { channelConfigId: cid("chA") })).toBe(true);
  });
  test("número de outro membro: não vê", () => {
    expect(canSeeConversation(scopeA, { channelConfigId: cid("chB") })).toBe(false);
  });
  test("fail-closed: conversa sem número, número sem responsável e lista vazia", () => {
    expect(canSeeConversation(scopeA, {})).toBe(false);
    expect(canSeeConversation(scopeA, { channelConfigId: cid("chNone") })).toBe(false);
    expect(canSeeConversation(scopeA, { channelConfigId: cid("chEmpty") })).toBe(false);
  });
  test("conversa atribuída a ele vê, mesmo em número de outro", () => {
    expect(canSeeConversation(scopeA, { channelConfigId: cid("chB"), assignedTo: mid("mA") })).toBe(true);
    expect(canSeeConversation(scopeA, { channelConfigId: cid("chB"), assignedTo: mid("mB") })).toBe(false);
  });
  test("lead atribuído a ele vê; a outro, sem dono ou apagado não", () => {
    const conv = { channelConfigId: cid("chB"), leadId: lid("l1") };
    expect(conversationVerdictWithoutLead(scopeA, conv)).toBe("needs_lead");
    expect(canSeeConversation(scopeA, conv, { assignedTo: mid("mA") })).toBe(true);
    expect(canSeeConversation(scopeA, conv, { assignedTo: mid("mB") })).toBe(false);
    expect(canSeeConversation(scopeA, conv, { assignedTo: undefined })).toBe(false);
    expect(canSeeConversation(scopeA, conv, null)).toBe(false);
    expect(canSeeConversation(scopeA, conv)).toBe(false);
  });
  test("sem lead não pede o lead", () => {
    expect(conversationVerdictWithoutLead(scopeA, { channelConfigId: cid("chB") })).toBe(false);
  });
  test("trocar o responsável do número tira a visão do antigo", () => {
    const after = buildMemberScope(A, true, [{ _id: cid("chA"), ownerMemberIds: [mid("mB")] }]);
    expect(canSeeConversation(after, { channelConfigId: cid("chA") })).toBe(false);
  });
});

describe("ownsChannel / normalizeOwnerIds", () => {
  test("ownsChannel", () => {
    const scopeA = buildMemberScope(A, true, channels);
    expect(ownsChannel(scopeA, cid("chA"))).toBe(true);
    expect(ownsChannel(scopeA, cid("chB"))).toBe(false);
    expect(ownsChannel(scopeA, undefined)).toBe(false);
    expect(ownsChannel(SCOPE_ALL, undefined)).toBe(true);
  });
  test("normalizeOwnerIds tira repetidos e mantém a ordem", () => {
    expect(normalizeOwnerIds(["b", "a", "b", "c", "a"])).toEqual(["b", "a", "c"]);
  });
});
