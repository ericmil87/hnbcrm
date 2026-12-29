import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import { creditedMember, effectiveChannelOwner, type CreditMember } from "./teamCredit";

const id = (s: string) => s as Id<"teamMembers">;
const NUMBER = "numero-1" as Id<"channelConfigs">;
const OTHER_NUMBER = "numero-2" as Id<"channelConfigs">;

const member = (name: string, role: CreditMember["role"], extra: Partial<CreditMember> = {}): CreditMember => ({
  _id: id(name), role, type: role === "ai" ? "ai" : "human", status: "active", ...extra,
});
const members: CreditMember[] = [
  member("adm1", "admin"), member("adm2", "admin"), member("adm3", "admin"), member("adm4", "admin"), member("adm5", "admin"),
  member("ger", "manager"),
  member("at1", "agent"), member("at2", "agent"),
  member("ocupado", "agent", { status: "busy" }),
  member("saiu", "agent", { removedAt: 1 }),
  member("legado", "agent", { status: "inactive" }),
  member("robo", "ai"),
];

describe("effectiveChannelOwner", () => {
  test.each<[string, string[] | undefined, string]>([
    ["sem lista de donos", undefined, "none"],
    ["lista vazia", [], "none"],
    ["um dono", ["at1"], "at1"],
    ["um dono admin", ["adm1"], "adm1"],
    ["dono ocupado segue ativo", ["ocupado"], "ocupado"],
    ["o mesmo dono repetido", ["at1", "at1"], "at1"],
    ["2 admins + 1 atendente", ["adm1", "adm2", "at1"], "at1"],
    ["gerente + atendente", ["ger", "at1"], "at1"],
    ["5 admins", ["adm1", "adm2", "adm3", "adm4", "adm5"], "shared"],
    ["admin + gerente", ["adm1", "ger"], "shared"],
    ["2 atendentes", ["at1", "at2"], "shared"],
    ["admin + 2 atendentes", ["adm1", "at1", "at2"], "shared"],
    ["removido não conta: sobra um", ["at1", "saiu", "legado"], "at1"],
    ["removido não conta: sobra o admin", ["adm1", "saiu"], "adm1"],
    ["só removidos", ["saiu", "legado"], "none"],
    ["só IA", ["robo"], "none"],
    ["IA + atendente", ["robo", "at1"], "at1"],
    ["dono que não é membro da conta", ["de-fora"], "none"],
  ])("%s", (_name, owners, expected) => {
    expect(effectiveChannelOwner(owners?.map(id), members)).toBe(expected);
  });
});

describe("creditedMember", () => {
  test.each<[string, { assignedTo?: string; number?: Id<"channelConfigs"> }, string[], string]>([
    ["responsável humano vence o dono do número", { assignedTo: "at2", number: NUMBER }, ["at1"], "at2"],
    ["responsável removido continua com o crédito", { assignedTo: "saiu", number: NUMBER }, ["at1"], "saiu"],
    ["responsável sem número", { assignedTo: "at2" }, [], "at2"],
    ["sem responsável: dono do número", { number: NUMBER }, ["at1"], "at1"],
    ["responsável IA cai no dono do número", { assignedTo: "robo", number: NUMBER }, ["adm1", "adm2", "at1"], "at1"],
    ["responsável IA sem número", { assignedTo: "robo" }, ["at1"], "none"],
    ["responsável que não existe mais cai no número", { assignedTo: "apagado", number: NUMBER }, ["at1"], "at1"],
    ["número compartilhado", { number: NUMBER }, ["adm1", "adm2", "adm3", "adm4", "adm5"], "shared"],
    ["número sem dono", { number: NUMBER }, [], "none"],
    ["número que não está no mapa", { number: OTHER_NUMBER }, ["at1"], "none"],
    ["sem responsável e sem número", {}, ["at1"], "none"],
  ])("%s", (_name, lead, owners, expected) => {
    expect(
      creditedMember(
        { assignedTo: lead.assignedTo ? id(lead.assignedTo) : undefined, channelConfigId: lead.number },
        new Map([[NUMBER, owners.map(id)]]),
        members
      )
    ).toBe(expected);
  });
});
