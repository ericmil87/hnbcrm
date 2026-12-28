import { describe, expect, it } from "vitest";
import { manualTakeoverState, type ManualTakeoverInput } from "./manualTakeover";

const ana = { _id: "m1", name: "Ana Souza", type: "human", status: "active" };
const base: ManualTakeoverInput = {
  aiStatusLoaded: true,
  nativeControls: false,
  isGroup: false,
  hasLead: true,
  relation: undefined,
  canReply: true,
  handoffPending: false,
  paused: false,
  assignee: null,
  currentMemberId: "m1",
};

describe("manualTakeoverState", () => {
  it("IA nativa desligada: oferece assumir", () => {
    expect(manualTakeoverState(base)).toEqual({ kind: "assume" });
  });

  it("com os controles nativos na tela (ou carregando) não muda nada", () => {
    expect(manualTakeoverState({ ...base, nativeControls: true })).toBeNull();
    expect(manualTakeoverState({ ...base, nativeControls: true, paused: true, assignee: ana })).toBeNull();
    expect(manualTakeoverState({ ...base, aiStatusLoaded: false })).toBeNull();
  });

  it("fica de fora em grupo, sem lead, sem inbox:reply, com repasse pendente e em contato que não é cliente", () => {
    expect(manualTakeoverState({ ...base, isGroup: true })).toBeNull();
    expect(manualTakeoverState({ ...base, hasLead: false })).toBeNull();
    expect(manualTakeoverState({ ...base, canReply: false })).toBeNull();
    expect(manualTakeoverState({ ...base, handoffPending: true })).toBeNull();
    expect(manualTakeoverState({ ...base, relation: "personal" })).toBeNull();
    expect(manualTakeoverState({ ...base, relation: "customer" })).toEqual({ kind: "assume" });
  });

  it("pausada com o lead de uma pessoa: assumida, minha ou de colega", () => {
    expect(manualTakeoverState({ ...base, paused: true, assignee: ana })).toEqual({
      kind: "taken",
      mine: true,
      ownerName: "Ana Souza",
    });
    expect(manualTakeoverState({ ...base, paused: true, assignee: ana, currentMemberId: "m2" })).toMatchObject({
      mine: false,
    });
  });

  it("sem a pausa ou sem uma pessoa ativa no lead, o agente de fora não é barrado: segue oferecendo assumir", () => {
    const assume = { kind: "assume" };
    expect(manualTakeoverState({ ...base, assignee: ana })).toEqual(assume);
    expect(manualTakeoverState({ ...base, paused: true })).toEqual(assume);
    expect(manualTakeoverState({ ...base, paused: true, assignee: { ...ana, type: "ai" } })).toEqual(assume);
    expect(manualTakeoverState({ ...base, paused: true, assignee: { ...ana, status: "inactive" } })).toEqual(assume);
    expect(manualTakeoverState({ ...base, paused: true, assignee: { ...ana, removedAt: 1 } })).toEqual(assume);
  });
});
