import { describe, expect, it } from "vitest";
import {
  heldInOtherConversation,
  manualTakeoverState,
  releaseSuccessMessage,
  type ManualTakeoverInput,
} from "./manualTakeover";

const ana = { _id: "m1", name: "Ana Souza", type: "human", status: "active" };
const base: ManualTakeoverInput = {
  aiStatusLoaded: true,
  nativeControls: false,
  isGroup: false,
  hasLead: true,
  relation: undefined,
  canReply: true,
  handoffPending: false,
  aiPausedUntil: undefined,
  assignee: null,
  currentMemberId: "m1",
  heldElsewhere: false,
};
const held = Number.MAX_SAFE_INTEGER;

describe("manualTakeoverState", () => {
  it("IA nativa desligada: oferece assumir", () => {
    expect(manualTakeoverState(base)).toEqual({ kind: "assume" });
  });

  it("com os controles nativos na tela (ou carregando) não muda nada", () => {
    expect(manualTakeoverState({ ...base, nativeControls: true })).toBeNull();
    expect(manualTakeoverState({ ...base, nativeControls: true, aiPausedUntil: held, assignee: ana })).toBeNull();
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
    expect(manualTakeoverState({ ...base, aiPausedUntil: held, assignee: ana })).toEqual({
      kind: "taken",
      mine: true,
      ownerName: "Ana Souza",
      heldElsewhere: false,
    });
    expect(manualTakeoverState({ ...base, aiPausedUntil: held, assignee: ana, currentMemberId: "m2" })).toMatchObject({
      mine: false,
    });
  });

  it("sem a pausa ou sem uma pessoa ativa no lead, o agente de fora não é barrado: segue oferecendo assumir", () => {
    const assume = { kind: "assume" };
    expect(manualTakeoverState({ ...base, assignee: ana })).toEqual(assume);
    expect(manualTakeoverState({ ...base, aiPausedUntil: held })).toEqual(assume);
    expect(manualTakeoverState({ ...base, aiPausedUntil: held, assignee: { ...ana, type: "ai" } })).toEqual(assume);
    expect(manualTakeoverState({ ...base, aiPausedUntil: held, assignee: { ...ana, status: "inactive" } })).toEqual(assume);
    expect(manualTakeoverState({ ...base, aiPausedUntil: held, assignee: { ...ana, removedAt: 1 } })).toEqual(assume);
  });

  it("pausa com prazo não barra o agente: não aparece como assumida", () => {
    const soon = Date.now() + 60_000;
    expect(manualTakeoverState({ ...base, aiPausedUntil: soon, assignee: ana })).toEqual({ kind: "assume" });
  });

  it("assumida em outra conversa: não oferece só 'assumir', nem promete liberação", () => {
    expect(manualTakeoverState({ ...base, assignee: ana, heldElsewhere: true })).toEqual({
      kind: "heldElsewhere",
      mine: true,
      ownerName: "Ana Souza",
    });
    expect(manualTakeoverState({ ...base, aiPausedUntil: held, assignee: ana, heldElsewhere: true })).toMatchObject({
      kind: "taken",
      heldElsewhere: true,
    });
    expect(releaseSuccessMessage(true)).toBe("Outra conversa deste cliente continua assumida");
    expect(releaseSuccessMessage(false)).toBe("Conversa liberada para a IA");
  });

  it("sem pessoa no lead a outra conversa não importa; com pessoa, espera a resposta", () => {
    expect(manualTakeoverState({ ...base, heldElsewhere: undefined })).toEqual({ kind: "assume" });
    expect(manualTakeoverState({ ...base, assignee: ana, heldElsewhere: undefined })).toBeNull();
  });
});

describe("heldInOtherConversation", () => {
  const held = Number.MAX_SAFE_INTEGER;
  it("só conta outra 1 a 1, não arquivada, com pausa sem prazo", () => {
    expect(heldInOtherConversation([{ _id: "a", aiPausedUntil: held }], "a")).toBe(false);
    expect(
      heldInOtherConversation(
        [
          { _id: "b", kind: "group", aiPausedUntil: held },
          { _id: "c", archivedAt: 1, aiPausedUntil: held },
          { _id: "d", aiPausedUntil: Date.now() + 60_000 },
          { _id: "e" },
        ],
        "a"
      )
    ).toBe(false);
    expect(heldInOtherConversation([{ _id: "b", kind: "direct", aiPausedUntil: held }], "a")).toBe(true);
  });
});
