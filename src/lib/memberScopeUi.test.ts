import { describe, expect, it } from "vitest";
import {
  MAX_CHANNEL_OWNERS,
  MEMBER_SCOPE_COPY,
  accountOptionWithOwners,
  canEditChannelOwners,
  funnelNumberArgs,
  funnelNumberOptions,
  showFunnelNumberFilter,
  channelOwnerNotice,
  isOwnerCandidate,
  ownerCandidates,
  ownerNamesByChannel,
  ownerNamesSummary,
  ownersToSave,
  resolveOwners,
  sameOwnerSet,
  showNoOwnedNumberEmpty,
  toggleOwner,
  type ScopeMemberRow,
} from "./memberScopeUi";

const members: ScopeMemberRow[] = [
  { _id: "a", name: "Ana", type: "human", role: "agent", status: "active" },
  { _id: "b", name: "Bruno", type: "human", role: "manager", status: "active" },
  { _id: "c", name: "Célia", type: "human", role: "agent", status: "active" },
  { _id: "ia", name: "Assistente", type: "ai", role: "agent", status: "active" },
  { _id: "r", name: "Rui", type: "human", role: "agent", status: "active", removed: true },
  { _id: "x", name: "Xavier", type: "human", role: "agent", status: "inactive" },
];

describe("quem edita os responsáveis", () => {
  it("só administrador ou gerente com settings:manage", () => {
    expect(canEditChannelOwners("admin", true)).toBe(true);
    expect(canEditChannelOwners("manager", true)).toBe(true);
    expect(canEditChannelOwners("agent", true)).toBe(false);
    expect(canEditChannelOwners("admin", false)).toBe(false);
    expect(canEditChannelOwners(null, true)).toBe(false);
  });
});

describe("candidatos", () => {
  it("só humanos ativos, sem removidos, em ordem alfabética", () => {
    expect(ownerCandidates(members).map((m) => m._id)).toEqual(["a", "b", "c"]);
    expect(isOwnerCandidate(members[3])).toBe(false);
  });

  it("busca ignora acento e caixa", () => {
    expect(ownerCandidates(members, "celia").map((m) => m._id)).toEqual(["c"]);
    expect(ownerCandidates(members, "  BRU ").map((m) => m._id)).toEqual(["b"]);
    expect(ownerCandidates(undefined, "a")).toEqual([]);
  });
});

describe("rascunho", () => {
  it("marca, desmarca e respeita o teto", () => {
    expect(toggleOwner([], "a")).toEqual({ next: ["a"], limited: false });
    expect(toggleOwner(["a"], "a")).toEqual({ next: [], limited: false });
    const full = Array.from({ length: MAX_CHANNEL_OWNERS }, (_, i) => `m${i}`);
    expect(toggleOwner(full, "z")).toEqual({ next: full, limited: true });
    expect(toggleOwner(full, "m0").next).toHaveLength(MAX_CHANNEL_OWNERS - 1);
  });

  it("salva só candidatos válidos, sem repetidos", () => {
    expect(ownersToSave(["a", "r", "ia", "a", "zz", "c"], members)).toEqual(["a", "c"]);
  });

  it("mesmo conjunto em outra ordem", () => {
    expect(sameOwnerSet(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameOwnerSet(["a"], ["a", "b"])).toBe(false);
  });

  it("resolve na ordem gravada e ignora id desconhecido", () => {
    expect(resolveOwners(["c", "zz", "a"], members).map((m) => m._id)).toEqual(["c", "a"]);
    expect(resolveOwners(undefined, members)).toEqual([]);
  });
});

describe("avisos e rótulos", () => {
  it("aviso do número", () => {
    expect(channelOwnerNotice(false, 0)).toBe("module_off");
    expect(channelOwnerNotice(false, 2)).toBe("module_off");
    expect(channelOwnerNotice(true, 0)).toBe("no_owner");
    expect(channelOwnerNotice(true, 1)).toBeNull();
  });

  it("resumo dos nomes", () => {
    expect(ownerNamesSummary([])).toBe("");
    expect(ownerNamesSummary(["Ana"])).toBe("Ana");
    expect(ownerNamesSummary(["Ana", "Bruno"])).toBe("Ana e Bruno");
    expect(ownerNamesSummary(["Ana", "Bruno", "Célia", "Davi"])).toBe("Ana, Bruno e mais 2");
  });

  it("opção do filtro de conta", () => {
    expect(accountOptionWithOwners("Vendas", ["Ana"])).toBe("Vendas · Ana");
    expect(accountOptionWithOwners("Vendas", [])).toBe("Vendas");
  });

  it("nomes por número: vazio com o módulo desligado; removido não aparece", () => {
    const configs = [
      { _id: "n1", ownerMemberIds: ["a", "r"] },
      { _id: "n2", ownerMemberIds: [] },
      { _id: "n3" },
    ];
    expect(ownerNamesByChannel(false, configs, members).size).toBe(0);
    const map = ownerNamesByChannel(true, configs, members);
    expect(map.get("n1")).toEqual(["Ana"]);
    expect(map.has("n2")).toBe(false);
    expect(map.has("n3")).toBe(false);
  });
});

describe("estado vazio do atendente restrito", () => {
  it("só com módulo ligado, papel restrito e nenhum número visível já carregado", () => {
    expect(showNoOwnedNumberEmpty({ moduleOn: true, role: "agent", visibleChannelCount: 0 })).toBe(true);
    expect(showNoOwnedNumberEmpty({ moduleOn: true, role: "agent", visibleChannelCount: 1 })).toBe(false);
    expect(showNoOwnedNumberEmpty({ moduleOn: true, role: "agent", visibleChannelCount: undefined })).toBe(false);
    expect(showNoOwnedNumberEmpty({ moduleOn: false, role: "agent", visibleChannelCount: 0 })).toBe(false);
    expect(showNoOwnedNumberEmpty({ moduleOn: true, role: "admin", visibleChannelCount: 0 })).toBe(false);
    expect(showNoOwnedNumberEmpty({ moduleOn: true, role: "manager", visibleChannelCount: 0 })).toBe(false);
    expect(showNoOwnedNumberEmpty({ moduleOn: true, role: null, visibleChannelCount: 0 })).toBe(false);
  });
});

describe("textos", () => {
  it("genéricos: sem tipo de negócio", () => {
    const all = Object.values(MEMBER_SCOPE_COPY).join(" ").toLowerCase();
    for (const banned of ["corretor", "imobili", "imóve", "imove"]) expect(all).not.toContain(banned);
  });
});

describe("estado vazio do atendente", () => {
  it("vale também para quem só tem número desativado", () => {
    expect(MEMBER_SCOPE_COPY.emptyInboxTitle).toBe("Nenhum número ativo na sua carteira");
    expect(MEMBER_SCOPE_COPY.emptyInboxTitle.toLowerCase()).not.toContain("não é responsável");
  });
});

describe("filtro Número do Funil", () => {
  it("só com módulo ligado, papel que vê tudo e settings:view", () => {
    const on = { moduleOn: true, role: "admin", canViewSettings: true };
    expect(showFunnelNumberFilter(on)).toBe(true);
    expect(showFunnelNumberFilter({ ...on, role: "manager" })).toBe(true);
    expect(showFunnelNumberFilter({ ...on, moduleOn: false })).toBe(false);
    expect(showFunnelNumberFilter({ ...on, role: "agent" })).toBe(false);
    expect(showFunnelNumberFilter({ ...on, role: null })).toBe(false);
    expect(showFunnelNumberFilter({ ...on, canViewSettings: false })).toBe(false);
  });

  it("opções: todos os números e cada número com responsáveis", () => {
    const accounts = [
      { _id: "n1", channel: "whatsapp" as const, label: "Vendas", handle: null },
      { _id: "n2", channel: "whatsapp" as const, label: "Suporte", handle: null },
    ];
    const opts = funnelNumberOptions(accounts, new Map([["n1", ["Ana", "Bruno"]]]));
    expect(opts[0]).toEqual({ value: "all", label: "Todos os números" });
    expect(opts[1]).toEqual({ value: "n1", label: "Vendas · Ana e Bruno" });
    expect(opts[2]).toEqual({ value: "n2", label: "Suporte" });
  });

  it("args: sem número não há chave nenhuma", () => {
    expect(funnelNumberArgs("all")).toEqual({});
    expect("channelConfigId" in funnelNumberArgs("all")).toBe(false);
    expect(funnelNumberArgs("n1")).toEqual({ channelConfigId: "n1" });
  });
});

describe("funnelNumberForQuery", () => {
  it("só manda o número depois que a lista carregou e para quem vê o filtro", async () => {
    const { funnelNumberForQuery } = await import("./memberScopeUi");
    expect(funnelNumberForQuery(true, true, "xyz")).toBe("all");
    expect(funnelNumberForQuery(false, false, "abc")).toBe("all");
    expect(funnelNumberForQuery(true, false, "abc")).toBe("abc");
    expect(funnelNumberForQuery(true, false, "all")).toBe("all");
  });
});
