import { describe, expect, it } from "vitest";
import { NOW, ago, fakeId, memberSnapshot, person, row } from "@/test/teamFixture";
import {
  elapsedText,
  firstReplyMeasured,
  groupTeamRows,
  isDocumentId,
  leadHref,
  loadVsMedian,
  parseBucket,
  parseSnapshotNow,
  sheetMedian,
} from "./teamSnapshotView";

describe("groupTeamRows", () => {
  it("espera mais longa primeiro; sem ninguém esperando, a ordem do servidor", () => {
    const rows = [
      person("Caio"),
      person("Bia", { waitsMin: [20, 30] }),
      person("Davi"),
      person("Ana", { waitsMin: [190] }),
    ];
    expect(groupTeamRows(rows).people.map((r) => r.name)).toEqual(["Ana", "Bia", "Caio", "Davi"]);
  });

  it("separa sem responsável, quem saiu, número compartilhado e a IA", () => {
    const groups = groupTeamRows([
      row("ai", { kind: "ai" }),
      row("shared", { kind: "shared" }),
      person("Wagner", { kind: "removed" }),
      person("Ana"),
      row("none", { kind: "none" }),
    ]);
    expect(groups.people.map((r) => r.name)).toEqual(["Ana"]);
    expect(groups.unowned.map((r) => r.kind)).toEqual(["none", "removed", "shared"]);
    expect(groups.ai.map((r) => r.key)).toEqual(["ai"]);
  });
});

describe("loadVsMedian", () => {
  it.each([
    [8, "below"],
    [10, "near"],
    [12, "near"],
    [13, "above"],
    [17, "almost_double"],
    [22, "almost_double"],
    [23, "more_than_double"],
  ] as const)("%i contra mediana 10: %s", (open, level) => {
    expect(loadVsMedian(open, 10)).toBe(level);
  });
  it("sem mediana, ou mediana zero, não compara", () => {
    expect(loadVsMedian(10, null)).toBeNull();
    expect(loadVsMedian(10, undefined)).toBeNull();
    expect(loadVsMedian(10, 0)).toBeNull();
  });
});

describe("elapsedText", () => {
  it("minutos, horas e, a partir de 48 h, dias", () => {
    expect(elapsedText(NOW - 5_000, NOW)).toBe("agora");
    expect(elapsedText(ago(12), NOW)).toBe("há 12 min");
    expect(elapsedText(ago(200), NOW)).toBe("há 3 h 20 min");
    expect(elapsedText(ago(48 * 60), NOW)).toBe("há 2 dias");
  });
});

describe("endereços", () => {
  it("instante só vale em minuto cheio, no passado e com até 12 h", () => {
    expect(parseSnapshotNow(String(NOW), NOW + 1)).toBe(NOW);
    for (const bad of [null, "", "abc", String(NOW + 1), String(NOW + 60_000), String(ago(12 * 60 + 1))]) {
      expect(parseSnapshotNow(bad, NOW)).toBeNull();
    }
  });

  it("balde desconhecido cai em aberto", () => {
    expect(parseBucket("tasks")).toBe("tasks");
    expect(parseBucket("tudo")).toBe("open");
    expect(parseBucket(null)).toBe("open");
  });

  it("reconhece a forma de um id", () => {
    expect(isDocumentId(fakeId("ana"))).toBe(true);
    for (const bad of [undefined, "", "agora", "../../admin"]) expect(isDocumentId(bad)).toBe(false);
  });

  it("a linha abre a conversa quando há uma; senão, o lead", () => {
    type Item = Parameters<typeof leadHref>[0];
    expect(leadHref({ leadId: "l1", conversationId: "c1" } as Item)).toBe("/app/entrada?conversation=c1");
    expect(leadHref({ leadId: "l1", conversationId: null } as Item)).toBe("/app/pipeline?lead=l1");
  });
});

describe("mediana e medição da foto", () => {
  const median = { open: 10, stalled: 0, noContact: 0, noFirstReply: 0, waiting: 0, overdueTasks: 0 };
  it("a mediana é a da própria ficha; quem saiu não se compara", () => {
    expect(sheetMedian(memberSnapshot(person("Ana"), { median }))).toBe(median);
    expect(sheetMedian(memberSnapshot(person("Ana"), { median: null }))).toBeNull();
    expect(sheetMedian(memberSnapshot(person("Ana")))).toBeNull();
    expect(sheetMedian(memberSnapshot(person("Ana", { kind: "removed" }), { median }))).toBeNull();
  });
  it("sem o campo do servidor, o número vale como está", () => {
    expect(firstReplyMeasured({})).toBe(true);
    expect(firstReplyMeasured({ noFirstReplyMeasured: true })).toBe(true);
    expect(firstReplyMeasured({ noFirstReplyMeasured: false })).toBe(false);
  });
});
