import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  IGNORED_CHAT_SEND_ERROR,
  canIgnore,
  ignoredPhoneCandidates,
  maskPhoneLast4,
  policyOf,
  privateContactsEnabled,
  type PrivateContactsPolicy,
} from "./ignoredChats";

const id = (s: string) => s as Id<"teamMembers">;
const owner = { _id: id("owner"), role: "agent", type: "human" } as const;
const other = { _id: id("other"), role: "agent", type: "human" } as const;
const admin = { _id: id("admin"), role: "admin", type: "human" } as const;
const manager = { _id: id("mgr"), role: "manager", type: "human" } as const;
const ai = { _id: id("ai"), role: "ai", type: "ai" } as const;
const aiAsAgent = { _id: id("ai2"), role: "agent", type: "ai" } as const;
const removed = { _id: id("owner"), role: "agent", type: "human", removedAt: 1 } as const;
const inactive = { _id: id("owner"), role: "agent", type: "human", status: "inactive" } as const;
const withOwner = { ownerMemberIds: [id("owner")] };
const noOwners = { ownerMemberIds: [] as Id<"teamMembers">[] };
const pol = (whoCan: PrivateContactsPolicy["whoCan"]): PrivateContactsPolicy => ({ whoCan, adminSees: "countAndLast4" });

describe("canIgnore: tabela política x papel", () => {
  const cases: Array<[string, PrivateContactsPolicy["whoCan"], object, object, boolean]> = [
    // [rótulo, política, membro, número, esperado]
    ["owner: responsável", "owner", owner, withOwner, true],
    ["owner: atendente que não é responsável", "owner", other, withOwner, false],
    ["owner: número sem responsável, atendente", "owner", owner, noOwners, false],
    ["owner: admin", "owner", admin, withOwner, true],
    ["owner: gerente em número sem responsável", "owner", manager, noOwners, true],
    ["anyAgent: atendente qualquer", "anyAgent", other, withOwner, true],
    ["anyAgent: número sem responsável", "anyAgent", other, noOwners, true],
    ["anyAgent: admin", "anyAgent", admin, noOwners, true],
    ["managers: responsável não pode", "managers", owner, withOwner, false],
    ["managers: atendente", "managers", other, withOwner, false],
    ["managers: gerente", "managers", manager, withOwner, true],
    ["managers: admin", "managers", admin, noOwners, true],
  ];
  test.each(cases)("%s", (_l, whoCan, member, channel, expected) => {
    expect(canIgnore(member as never, pol(whoCan), channel)).toBe(expected);
  });

  test.each(["owner", "anyAgent", "managers"] as const)("IA nunca marca (%s)", (whoCan) => {
    expect(canIgnore(ai, pol(whoCan), withOwner)).toBe(false);
    expect(canIgnore(aiAsAgent, pol(whoCan), { ownerMemberIds: [id("ai2")] })).toBe(false);
    expect(canIgnore({ ...admin, type: "ai" }, pol(whoCan), withOwner)).toBe(false);
  });

  test.each(["owner", "anyAgent", "managers"] as const)("membro removido nunca marca (%s)", (whoCan) => {
    expect(canIgnore(removed, pol(whoCan), withOwner)).toBe(false);
    expect(canIgnore(inactive, pol(whoCan), withOwner)).toBe(false);
    expect(canIgnore({ ...admin, removedAt: 5 }, pol(whoCan), withOwner)).toBe(false);
  });

  test("papel desconhecido e número sem lista: fail-closed", () => {
    expect(canIgnore({ _id: id("x"), role: "viewer" }, pol("anyAgent"), withOwner)).toBe(false);
    expect(canIgnore(owner, pol("owner"), {})).toBe(false);
  });
});

describe("policyOf / privateContactsEnabled", () => {
  test("padrões quando ausente", () => {
    expect(policyOf(null)).toEqual({ whoCan: "owner", adminSees: "countAndLast4" });
    expect(policyOf({ settings: {} } as never)).toEqual({ whoCan: "owner", adminSees: "countAndLast4" });
  });
  test("parcial e completo", () => {
    expect(policyOf({ settings: { privateContacts: { whoCan: "managers" } } } as never)).toEqual({
      whoCan: "managers",
      adminSees: "countAndLast4",
    });
    expect(policyOf({ settings: { privateContacts: { whoCan: "anyAgent", adminSees: "countOnly" } } } as never)).toEqual({
      whoCan: "anyAgent",
      adminSees: "countOnly",
    });
  });
  test("módulo desligado por padrão", () => {
    expect(privateContactsEnabled(null)).toBe(false);
    expect(privateContactsEnabled({ settings: { modules: {} } } as never)).toBe(false);
    expect(privateContactsEnabled({ settings: { modules: { privateContacts: true } } } as never)).toBe(true);
  });
});

describe("ignoredPhoneCandidates", () => {
  test("celular BR com 9: devolve também a grafia sem o 9", () => {
    expect(ignoredPhoneCandidates("5585988887777")).toEqual(["5585988887777", "558588887777"]);
  });
  test("celular BR sem o 9: devolve também a grafia com o 9", () => {
    expect(ignoredPhoneCandidates("558588887777")).toEqual(["558588887777", "5585988887777"]);
  });
  test("só dígitos: máscara e símbolos saem", () => {
    expect(ignoredPhoneCandidates("+55 (85) 98888-7777")[0]).toBe("5585988887777");
  });
  test("fora do Brasil e vazio", () => {
    expect(ignoredPhoneCandidates("14155550123")).toEqual(["14155550123"]);
    expect(ignoredPhoneCandidates("")).toEqual([]);
  });
});

describe("maskPhoneLast4", () => {
  test("nunca mais que os 4 últimos dígitos", () => {
    expect(maskPhoneLast4("5585988884321")).toBe("••• 4321");
    expect(maskPhoneLast4("+55 85 98888-4321")).toBe("••• 4321");
    expect(maskPhoneLast4("5585988884321")).not.toContain("8888");
  });
  test("curto demais", () => {
    expect(maskPhoneLast4("123")).toBe("•••");
    expect(maskPhoneLast4("")).toBe("•••");
  });
});

test("texto da recusa de envio", () => {
  expect(IGNORED_CHAT_SEND_ERROR).toBe("Este número está fora do CRM neste WhatsApp.");
});
