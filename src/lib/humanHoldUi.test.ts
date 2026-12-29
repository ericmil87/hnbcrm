import { describe, expect, it } from "vitest";
import {
  holdListLabel,
  holdSentence,
  holdTriggerLabel,
  humanHoldOf,
  resumeNotice,
  type HumanHoldFields,
} from "./humanHoldUi";
import { replyHoldFromValue, replyHoldOptions, replyHoldToValue } from "./replyHold";
import { formatTime } from "./format";

const NOW = Date.UTC(2026, 11, 28, 18, 0);
const UNTIL = NOW + 30 * 60_000;
const hora = formatTime(UNTIL);
const fromPhone: HumanHoldFields = {
  aiPausedUntil: UNTIL,
  aiPauseInfo: { source: "human_reply", via: "device", at: NOW },
};
const fromApp: HumanHoldFields = {
  aiPausedUntil: UNTIL,
  aiPauseInfo: { source: "human_reply", via: "app", at: NOW },
  aiPauseByName: "Ana",
};

describe("rótulos da espera por origem", () => {
  it("celular", () => {
    const hold = humanHoldOf(fromPhone, NOW)!;
    expect(holdSentence(hold)).toBe(`IA pausada até ${hora} porque alguém respondeu pelo celular`);
    expect(holdTriggerLabel(hold)).toBe(`IA pausada · até ${hora}`);
    expect(holdListLabel(hold)).toBe(`IA pausada até ${hora}`);
  });

  it("app, com e sem o nome", () => {
    expect(holdSentence(humanHoldOf(fromApp, NOW)!)).toBe(`IA pausada até ${hora} porque Ana respondeu`);
    expect(holdSentence(humanHoldOf({ ...fromApp, aiPauseByName: undefined }, NOW)!)).toBe(
      `IA pausada até ${hora} porque alguém da equipe respondeu`,
    );
  });

  it("até alguém devolver", () => {
    const hold = humanHoldOf({ ...fromPhone, aiPausedUntil: Number.MAX_SAFE_INTEGER }, NOW)!;
    expect(hold.indefinite).toBe(true);
    expect(hold.canResume).toBe(true);
    expect(holdSentence(hold)).toBe("IA pausada até alguém devolver");
    expect(holdTriggerLabel(hold)).toBe("IA pausada · até devolver");
    expect(holdListLabel(hold)).toBe("IA pausada até alguém devolver");
  });
});

describe("quando não há espera", () => {
  it("sem aiPauseInfo (opção desligada, Assumir, repasse)", () => {
    expect(humanHoldOf({}, NOW)).toBeNull();
    expect(humanHoldOf({ aiPausedUntil: UNTIL }, NOW)).toBeNull();
    expect(humanHoldOf({ aiPausedUntil: Number.MAX_SAFE_INTEGER }, NOW)).toBeNull();
  });

  it("vencida, ou com a pausa já desfeita", () => {
    expect(humanHoldOf(fromPhone, UNTIL)).toBeNull();
    expect(humanHoldOf({ ...fromPhone, aiPausedUntil: undefined }, NOW)).toBeNull();
    // Prazo da pessoa vencido por baixo de uma pausa de agente que segue viva.
    expect(
      humanHoldOf(
        {
          aiPausedUntil: Number.MAX_SAFE_INTEGER,
          aiPausedByAgentId: "agent",
          aiPauseInfo: { source: "human_reply", via: "device", at: NOW, heldUntil: UNTIL },
        },
        UNTIL + 1,
      ),
    ).toBeNull();
  });
});

describe("Voltar agora", () => {
  it("não se aplica com heldUntil ou pausa de agente", () => {
    const layered = humanHoldOf(
      {
        aiPausedUntil: Number.MAX_SAFE_INTEGER,
        aiPauseInfo: { source: "human_reply", via: "device", at: NOW, heldUntil: UNTIL },
      },
      NOW,
    )!;
    expect(layered.until).toBe(UNTIL);
    expect(layered.canResume).toBe(false);
    expect(humanHoldOf({ ...fromPhone, aiPausedByAgentId: "agent" }, NOW)!.canResume).toBe(false);
    expect(humanHoldOf(fromPhone, NOW)!.canResume).toBe(true);
  });

  it("toast por retorno", () => {
    const text = (pending: "queued" | "at_opening" | "none", held = false, mode?: string) =>
      resumeNotice({ pending, leadHeldByPerson: held }, mode).text;
    expect(text("queued")).toBe("A IA vai responder a mensagem pendente");
    expect(text("queued", false, "suggest")).toBe("A IA vai sugerir uma resposta para a mensagem pendente");
    expect(text("at_opening")).toBe("A IA vai responder quando o atendimento abrir");
    expect(text("none")).toBe("IA liberada nesta conversa");
    for (const pending of ["queued", "at_opening", "none"] as const) {
      const notice = resumeNotice({ pending, leadHeldByPerson: true });
      expect(notice.kind).toBe("info");
      expect(notice.text).toBe(
        "Espera encerrada, mas o lead está com uma pessoa: o Atendente não responde enquanto for assim",
      );
    }
  });

  it("toast diz por que a IA não vai responder", () => {
    const blocked = (blockedReason: string) =>
      resumeNotice({ pending: "none", leadHeldByPerson: false, willReply: false, blockedReason });
    const prefix = "Espera encerrada. A IA não vai responder";
    expect(blocked("opt_out")).toEqual({ kind: "info", text: `${prefix} porque o cliente pediu para não receber mensagens` });
    expect(blocked("handoff_pendente").text).toBe(`${prefix} porque há um pedido de ajuda esperando alguém da equipe`);
    expect(blocked("janela_24h").text).toBe(`${prefix} porque a janela de resposta do canal fechou`);
    expect(blocked("too_old").text).toBe(`${prefix} porque a mensagem é antiga`);
    expect(blocked("teto_hora").text).toBe(`${prefix}: limite de respostas por hora atingido`);
  });
});

describe("opções da configuração", () => {
  it("vai e volta, com valor desconhecido como 'não esperar'", () => {
    for (const option of replyHoldOptions()) {
      expect(replyHoldToValue(replyHoldFromValue(option.value))).toBe(option.value);
    }
    expect(replyHoldFromValue("off")).toBeNull();
    expect(replyHoldToValue(undefined)).toBe("off");
    expect(replyHoldToValue(45)).toBe("off");
  });
});
