import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { TEAM_FORBIDDEN } from "../../../../convex/team";
import { MEMBER_REPORT_FORBIDDEN } from "../../../../convex/lib/teamCredit";
import { resolveLabels } from "../../../../convex/lib/orgLabels";
import { FORBIDDEN_MESSAGES, formatWait, snapshotCut, statusOf } from "./data";

describe("statusOf", () => {
  it("as recusas são as mesmas do servidor", () => {
    expect(FORBIDDEN_MESSAGES).toEqual([TEAM_FORBIDDEN, MEMBER_REPORT_FORBIDDEN]);
  });

  it("recusa e null = sem permissão; outra falha = erro", () => {
    const failed = (error: Error) => statusOf({ status: "error", data: undefined, error });
    expect(failed(new ConvexError(TEAM_FORBIDDEN))).toBe("forbidden");
    expect(failed(new ConvexError("Período inválido."))).toBe("error");
    expect(failed(new Error("rede"))).toBe("error");
    expect(statusOf({ status: "ready", data: null, error: null })).toBe("forbidden");
    expect(statusOf({ status: "ready", data: 0, error: null })).toBe("ready");
  });
});

it("espera longa vira dias", () => {
  expect(formatWait(190 * 60_000)).toBe("3 h 10 min");
  expect(formatWait(5 * 86_400_000 + 1)).toBe("5 dias");
});

it("um aviso por tipo de corte, só do que o cartão usa", () => {
  const labels = resolveLabels({ industry: "imobiliaria" });
  const cut = { leads: true, contacts: false, people: false, waiting: true, waitingOld: true, tasks: true };
  const notice = snapshotCut(cut, labels, ["leads", "waiting", "waitingOld"]) ?? "";
  expect(notice.match(/dá para contar de uma vez/g)).toHaveLength(2);
  expect(notice).not.toContain("tarefas");
  expect(snapshotCut(cut, labels, ["people"])).toBeUndefined();
});
