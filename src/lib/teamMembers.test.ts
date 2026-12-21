import { describe, expect, it } from "vitest";
import { assignableMembers, filterableMembers, isPendingMember, memberLabel, memberRoleLabel } from "./teamMembers";

const members = [
  { _id: "a", name: "Ana" },
  { _id: "b", name: "Bia", removed: true },
  { _id: "c", name: "Caio", removed: false },
];

describe("assignableMembers", () => {
  it("tira removidos das opções", () => {
    expect(assignableMembers(members).map((m) => m._id)).toEqual(["a", "c"]);
  });

  it("mantém o removido que já está selecionado", () => {
    expect(assignableMembers(members, ["b", null]).map((m) => m._id)).toEqual(["a", "b", "c"]);
  });

  it("aceita lista ainda carregando", () => {
    expect(assignableMembers(undefined)).toEqual([]);
  });
});

describe("filterableMembers", () => {
  const list = [
    { _id: "a", name: "Ana" },
    { _id: "b", name: "Bia", removed: true },
    { _id: "c", name: "Caio", removed: true },
    { _id: "d", name: "Duda", removed: false },
  ];
  const ids = (xs: { _id: string }[]) => xs.map((m) => m._id);

  it("esconde removido sem nada atribuído e não selecionado", () => {
    expect(ids(filterableMembers(list))).toEqual(["a", "d"]);
  });

  it("mostra removido que ainda tem algo atribuído no escopo", () => {
    expect(ids(filterableMembers(list, { inUseIds: ["c", undefined, null, "a"] }))).toEqual(["a", "c", "d"]);
  });

  it("mostra removido que é o filtro selecionado", () => {
    expect(ids(filterableMembers(list, { keepIds: ["b"] }))).toEqual(["a", "b", "d"]);
  });

  it("ignora valores especiais do select e aceita Set", () => {
    expect(ids(filterableMembers(list, { keepIds: ["all", ""], inUseIds: new Set(["b"]) }))).toEqual(["a", "b", "d"]);
  });

  it("aceita lista ainda carregando", () => {
    expect(filterableMembers(undefined, { keepIds: ["b"] })).toEqual([]);
  });
});

describe("memberLabel", () => {
  it("marca quem saiu da org", () => {
    expect(memberLabel(members[1])).toBe("Bia (removido)");
    expect(memberLabel(members[0])).toBe("Ana");
  });
});

describe("isPendingMember", () => {
  it("humano sem conta e não removido é convite pendente", () => {
    expect(isPendingMember({ type: "human" })).toBe(true);
    expect(isPendingMember({ type: "human", userId: "u1" })).toBe(false);
    expect(isPendingMember({ type: "human", removed: true })).toBe(false);
    expect(isPendingMember({ type: "ai" })).toBe(false);
  });

  it("respeita o campo do servidor quando existe", () => {
    expect(isPendingMember({ type: "human", userId: "u1", pending: true })).toBe(true);
  });
});

describe("memberRoleLabel", () => {
  it("IA vence o papel; os demais usam o vocabulário", () => {
    expect(memberRoleLabel({ type: "ai", role: "agent" })).toBe("IA");
    expect(memberRoleLabel({ type: "human", role: "admin" })).toBe("Administrador");
    expect(memberRoleLabel({ type: "human", role: "manager" })).toBe("Gerente");
    expect(memberRoleLabel({ type: "human", role: "agent" })).toBe("Atendente");
    expect(memberRoleLabel({})).toBe("Atendente");
  });
});
