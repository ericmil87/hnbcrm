/**
 * Frente F (F2): ida e volta do wizard não pode inventar mudança. Publicação criada pela
 * REST/MCP com `startAt`/`endAt` fora de 00:00/23:59 (ou `noRepeatWindow` no sequencial),
 * aberta e salva só para renomear, não pode contar como "mudou agenda/conteúdo" — numa
 * publicação ativa isso exigiria permissão total de quem só quis trocar o nome.
 */
import { describe, expect, it } from "vitest";
import { contentPayload, draftFromPost, schedulePayload } from "./wizardState";
import { groupPostEditChanges } from "../../../../convex/lib/groupPostCore";
import type { GroupPostDetailDoc } from "./types";

const TZ = "America/Sao_Paulo";
// 14:30 de 20/11/2026 e 10:15 de 30/11/2026 em São Paulo (UTC-3).
const START = Date.UTC(2026, 10, 20, 17, 30);
const END = Date.UTC(2026, 10, 30, 13, 15);

function post(over: Partial<Record<string, unknown>> = {}): GroupPostDetailDoc {
  return {
    _id: "p1",
    name: "Bom dia",
    status: "active",
    targets: [{ groupChatId: "g1" }, { groupChatId: "g2" }],
    schedule: { timezone: TZ, times: ["12:00"], days: [1, 2, 3, 4, 5], startAt: START, endAt: END },
    content: {
      kind: "library",
      library: { items: [{ text: "Oi" }, { text: "Olá" }, { text: "E aí" }], order: "sequential", noRepeatWindow: 2, cursor: 1 },
    },
    channel: null,
    ...over,
  } as unknown as GroupPostDetailDoc;
}

describe("wizardState: ida e volta", () => {
  it("reaproveita startAt/endAt originais quando a data exibida não mudou", () => {
    const draft = draftFromPost(post());
    const schedule = schedulePayload(draft);
    expect(schedule.startAt).toBe(START);
    expect(schedule.endAt).toBe(END);
  });

  it("data trocada pelo usuário volta a ser 00:00/23:59 do dia escolhido", () => {
    const draft = { ...draftFromPost(post()), startDate: "2026-11-22" };
    const schedule = schedulePayload(draft);
    expect(schedule.startAt).toBe(Date.UTC(2026, 10, 22, 3, 0));
    expect(schedule.endAt).toBe(END);
  });

  it("fuso trocado não reaproveita o instante antigo", () => {
    const draft = { ...draftFromPost(post()), timezone: "UTC" };
    expect(schedulePayload(draft).startAt).toBe(Date.UTC(2026, 10, 20, 0, 0));
  });

  it("salvar sem mexer não conta como mudança no servidor (agenda, conteúdo e grupos)", () => {
    const p = post();
    const draft = draftFromPost(p);
    const changes = groupPostEditChanges(p as never, {
      groupChatIds: [...draft.groupChatIds].reverse(),
      schedule: schedulePayload(draft),
      content: contentPayload(draft) as never,
    });
    expect(changes).toEqual({ targets: false, schedule: false, content: false });
  });
});
