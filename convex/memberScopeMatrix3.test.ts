/// <reference types="vite/client" />
/**
 * Carteira por responsável — matriz das BORDAS da conversa: leituras de outros módulos sobre uma
 * conversa (IA, roteamento, follow-up, agendadas, agenda, sugestões), arquivos, grupos, Nova
 * conversa, e os autorizadores INTERNOS das actions que chamariam LLM/HTTP (tradução, visão,
 * transcrição, "Tentar novamente", mídia sob demanda, resumo de grupo, saída do grupo, início de
 * conversa). As actions não rodam aqui: o teste chama a query/mutation interna que elas usam
 * para autorizar, com a identidade do membro (é nela que está o gate).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { START_HIDDEN_CONVERSATION_ERROR } from "./startConversation";
import {
  MARK,
  seedMatrix,
  asMember,
  cancelPendingJobs,
  snapshot,
  expectNotFoundError,
  passesGate,
  type Seed,
  type T,
  type Who,
} from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: T;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const A_MARKERS = [MARK.A.contact, MARK.A.lead, MARK.A.text, MARK.A.group, "SEGREDO-DO-A", "GRUPO-SEGREDO-DO-A"];
function expectNoA(result: unknown, s: Seed) {
  const json = JSON.stringify(result);
  for (const mk of [...A_MARKERS, s.tA.conversationId, s.tA.messageId, s.groupConversationId, s.groupChatId, s.chA]) {
    expect(json, `vazou ${mk}`).not.toContain(mk);
  }
}
async function expectRefused(p: Promise<unknown>) {
  let threw: unknown = null;
  try {
    await p;
  } catch (e) {
    threw = e;
  }
  expect(threw, "deveria ser recusado").not.toBeNull();
  expectNotFoundError(threw);
}

/**
 * Agendamento do lead de A (alvo de scheduling.listForConversation). Insert direto em teste: a
 * leitura só precisa do documento; as portas da agenda não entram neste cenário.
 */
async function seedAppointmentForA(t: T, s: Seed): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.organizationId, name: "Consulta", durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    } as never);
    await ctx.db.insert("schedAppointments", {
      organizationId: s.organizationId, serviceId, serviceName: "Consulta", kind: "normal",
      startTime: now + 86_400_000, endTime: now + 86_400_000 + 1_800_000,
      blockStart: now + 86_400_000, blockEnd: now + 86_400_000 + 1_800_000, localDate: "2026-12-08",
      status: "scheduled", origin: "staff", resources: [], leadId: s.tA.leadId, contactId: s.tA.contactId,
      contactName: MARK.A.contact, createdBy: s.A.memberId, statusChangedAt: now, createdAt: now, updatedAt: now,
    } as never);
  });
}

// ── Leituras por conversa de outros módulos ───────────────────────────────────

type Read = {
  name: string;
  call: (t: T, s: Seed, m: Who) => Promise<unknown>;
  /** Formato de "não encontrado" que B recebe. */
  empty: unknown;
  /** O que prova que A vê de fato. */
  seen: (r: unknown, s: Seed) => void;
  setup?: (t: T, s: Seed) => Promise<void>;
};
const NOW_ARG = () => Date.now();
const READS: Read[] = [
  {
    name: "attendant.getConversationAiState",
    call: (t, s, w) => asMember(t, w).query(api.attendant.getConversationAiState, { conversationId: s.tA.conversationId }),
    empty: null,
    seen: (r) => expect(JSON.stringify(r)).toContain("reason"),
    // Contato "pessoal": o estado sai do espelho, sem depender de fila da IA.
    setup: async (t, s) => {
      await t.run(async (ctx) => {
        await ctx.db.patch(s.tA.conversationId, { contactRelation: "personal" });
      });
    },
  },
  {
    name: "conversationRouting.getConversationRouting",
    call: (t, s, w) => asMember(t, w).query(api.conversationRouting.getConversationRouting, { conversationId: s.tA.conversationId }),
    empty: null,
    seen: (r) => expect(JSON.stringify(r)).toContain("Vendas"),
  },
  {
    name: "attendantFollowUp.listForConversation",
    call: (t, s, w) => asMember(t, w).query(api.attendantFollowUp.listForConversation, { conversationId: s.tA.conversationId }),
    empty: [],
    seen: (r) => expect((r as unknown[]).length).toBe(1),
  },
  {
    name: "attendantFollowUp.getForTask",
    call: (t, s, w) => asMember(t, w).query(api.attendantFollowUp.getForTask, { taskId: s.taskA }),
    empty: null,
    seen: (r, s) => expect(JSON.stringify(r)).toContain(s.tA.conversationId),
  },
  {
    name: "scheduledMessages.listPending",
    call: (t, s, w) => asMember(t, w).query(api.scheduledMessages.listPending, { conversationId: s.tA.conversationId }),
    empty: [],
    seen: (r) => expect(JSON.stringify(r)).toContain("AGENDADA-SEGREDO-DO-A"),
  },
  {
    name: "scheduling.listForConversation",
    call: (t, s, w) => asMember(t, w).query(api.scheduling.listForConversation, { conversationId: s.tA.conversationId, now: NOW_ARG() }),
    empty: { upcoming: [], recent: [] },
    seen: (r) => expect((r as { upcoming: unknown[] }).upcoming.length).toBe(1),
    setup: seedAppointmentForA,
  },
  {
    name: "schedulingInterpret.listOpenForConversation",
    call: (t, s, w) =>
      asMember(t, w).query(api.schedulingInterpret.listOpenForConversation, { organizationId: s.organizationId, conversationId: s.tA.conversationId, now: NOW_ARG() }),
    empty: [],
    seen: (r) => expect((r as unknown[]).length).toBe(1),
  },
  {
    name: "files.getFileUrl",
    call: (t, s, w) => asMember(t, w).query(api.files.getFileUrl, { fileId: s.tA.fileId }),
    empty: null,
    seen: (r) => expect(typeof r).toBe("string"),
  },
  {
    name: "files.getFile",
    call: (t, s, w) => asMember(t, w).query(api.files.getFile, { fileId: s.tA.fileId }),
    empty: null,
    seen: (r) => expect(r).not.toBeNull(),
  },
  {
    name: "groupChats.getGroup",
    call: (t, s, w) => asMember(t, w).query(api.groupChats.getGroup, { groupChatId: s.groupChatId }),
    empty: null,
    seen: (r) => expect(JSON.stringify(r)).toContain("GRUPO-SEGREDO-DO-A"),
  },
  {
    name: "groupChats.listGroupMembers",
    call: (t, s, w) => asMember(t, w).query(api.groupChats.listGroupMembers, { groupChatId: s.groupChatId, paginationOpts: { numItems: 10, cursor: null } }),
    empty: { page: [], isDone: true, continueCursor: "" },
    seen: (r) => expect(JSON.stringify(r)).toContain(MARK.A.group),
  },
];

describe("leituras por conversa: B vazio, A vê, chefes veem, desligado = admin", () => {
  for (const r of READS) {
    test(r.name, async () => {
      const s = await seedMatrix(t);
      if (r.setup) await r.setup(t, s);
      const b = await r.call(t, s, s.B);
      expect(b).toEqual(r.empty);
      expectNoA(b, s);
      expect(await r.call(t, s, s.C)).toEqual(r.empty);
      r.seen(await r.call(t, s, s.A), s);
      for (const boss of [s.admin, s.manager]) r.seen(await r.call(t, s, boss), s);

      const off = await seedMatrix(t, { moduleOn: false });
      if (r.setup) await r.setup(t, off);
      r.seen(await r.call(t, off, off.admin), off);
      // Desligado: B recebe o que A (mesmo papel) recebe. Contra o admin não dá para comparar:
      // getGroup já devolvia `selfKey` só para quem tem settings:manage.
      const bOff = await r.call(t, off, off.B);
      r.seen(bOff, off);
      expect(bOff).toEqual(await r.call(t, off, off.A));
    });
  }

  test("resolveGroupMemberNames: B recebe [] sem marcador; desligado = admin", async () => {
    const s = await seedMatrix(t);
    const call = (w: Who, ss: Seed) =>
      asMember(t, w).query(api.groupChats.resolveGroupMemberNames, { groupChatId: ss.groupChatId, jids: ["5511977770001@s.whatsapp.net"] });
    const b = await call(s.B, s);
    expect(b).toEqual([]);
    expectNoA(b, s);
    const a = await call(s.A, s);
    expect(JSON.stringify(a)).toContain(MARK.A.group);
    const off = await seedMatrix(t, { moduleOn: false });
    expect(await call(off.B, off)).toEqual(await call(off.admin, off));
  });
});

describe("listas de borda", () => {
  test("getInboxQueues: contagem por setor do restrito sai só da carteira", async () => {
    const s = await seedMatrix(t);
    const queues = (w: Who, org: Id<"organizations">) => asMember(t, w).query(api.conversationRouting.getInboxQueues, { organizationId: org });
    const dept = (q: unknown) => (q as { departments: Array<{ openCount: number; unreadCount: number }> }).departments[0];
    expect(dept(await queues(s.admin, s.organizationId))).toMatchObject({ openCount: 6, unreadCount: 18 });
    expect(dept(await queues(s.manager, s.organizationId))).toMatchObject({ openCount: 6, unreadCount: 18 });
    // B: tB, tAssigned, tLeadA. A: tA, tAssigned, tLeadA. C: nada.
    expect(dept(await queues(s.B, s.organizationId))).toMatchObject({ openCount: 3, unreadCount: 9 });
    expect(dept(await queues(s.A, s.organizationId))).toMatchObject({ openCount: 3, unreadCount: 9 });
    expect(dept(await queues(s.C, s.organizationId))).toMatchObject({ openCount: 0, unreadCount: 0 });

    const off = await seedMatrix(t, { moduleOn: false });
    expect(await queues(off.B, off.organizationId)).toEqual(await queues(off.admin, off.organizationId));
  });

  test("listGroups / listChannelGroupSettings / listGroupsForContact", async () => {
    const s = await seedMatrix(t);
    const groups = (w: Who, ss: Seed, extra: Record<string, unknown> = {}) =>
      asMember(t, w).query(api.groupChats.listGroups, { organizationId: ss.organizationId, ...extra });
    const b = await groups(s.B, s);
    expect(b).toEqual([]);
    expectNoA(b, s);
    expect(await groups(s.B, s, { channelConfigId: s.chA })).toEqual([]);
    expect(JSON.stringify(await groups(s.A, s))).toContain(s.groupChatId);
    expect(JSON.stringify(await groups(s.admin, s))).toContain(s.groupChatId);
    expect(JSON.stringify(await groups(s.manager, s))).toContain(s.groupChatId);

    const settings = async (w: Who, ss: Seed) =>
      (await asMember(t, w).query(api.groupChats.listChannelGroupSettings, { organizationId: ss.organizationId })).map((r) => r.channelConfigId).sort();
    expect(await settings(s.B, s)).toEqual([s.chB]);
    expect(await settings(s.A, s)).toEqual([s.chA]);
    expect(await settings(s.admin, s)).toEqual([s.chA, s.chB, s.chNone].sort());

    const forContact = (w: Who, ss: Seed) =>
      asMember(t, w).query(api.groupChats.listGroupsForContact, { organizationId: ss.organizationId, contactId: ss.tA.contactId });
    const bc = await forContact(s.B, s);
    expect(bc).toEqual([]);
    expectNoA(bc, s);
    expect(JSON.stringify(await forContact(s.A, s))).toContain(s.groupChatId);
    expect(JSON.stringify(await forContact(s.admin, s))).toContain(s.groupChatId);

    const off = await seedMatrix(t, { moduleOn: false });
    expect(await groups(off.B, off)).toEqual(await groups(off.admin, off));
    expect(await settings(off.B, off)).toEqual(await settings(off.admin, off));
    expect(await forContact(off.B, off)).toEqual(await forContact(off.admin, off));
  });

  test("listSendableWhatsappChannels e previewStartConversation", async () => {
    const s = await seedMatrix(t);
    const channels = async (w: Who, ss: Seed) =>
      (await asMember(t, w).query(api.startConversation.listSendableWhatsappChannels, { organizationId: ss.organizationId })).map((c) => c._id).sort();
    expect(await channels(s.B, s)).toEqual([s.chB]);
    expect(await channels(s.A, s)).toEqual([s.chA]);
    expect(await channels(s.C, s)).toEqual([]);
    expect(await channels(s.admin, s)).toEqual([s.chA, s.chB, s.chNone].sort());

    const preview = (w: Who, ss: Seed) =>
      asMember(t, w).query(api.startConversation.previewStartConversation, { organizationId: ss.organizationId, contactId: ss.tA.contactId });
    // Escopo deste PR: a CONVERSA de A some da prévia de B (contato/lead são da fase de leads).
    const bp = await preview(s.B, s);
    expect(bp.conversation).toBeNull();
    expect(JSON.stringify(bp)).not.toContain(s.tA.conversationId);
    expect((await preview(s.A, s)).conversation?.id).toBe(s.tA.conversationId);
    expect((await preview(s.manager, s)).conversation?.id).toBe(s.tA.conversationId);

    const off = await seedMatrix(t, { moduleOn: false });
    expect(await channels(off.B, off)).toEqual(await channels(off.admin, off));
    expect(await preview(off.B, off)).toEqual(await preview(off.admin, off));
  });
});

// ── Autorizadores internos das actions (LLM/HTTP) ─────────────────────────────

type Authz = { name: string; call: (t: T, s: Seed, m: Who) => Promise<unknown>; refused?: (s: Seed) => Who; allowed?: (s: Seed) => Who[] };
const AUTHZ: Authz[] = [
  {
    // translation.translateMessage
    name: "translation.internalGetTranslationContextForMember",
    call: (t, s, w) => asMember(t, w).query(internal.translation.internalGetTranslationContextForMember, { messageId: s.tA.messageId }),
  },
  {
    // translation.preview
    name: "translation.internalGetPreviewContext",
    call: (t, s, w) => asMember(t, w).query(internal.translation.internalGetPreviewContext, { conversationId: s.tA.conversationId }),
  },
  {
    // vision.describeImage
    name: "vision.internalGetImageMessageForMember",
    call: (t, s, w) => asMember(t, w).query(internal.vision.internalGetImageMessageForMember, { organizationId: s.organizationId, messageId: s.tA.imageMessageId }),
  },
  {
    // transcription.transcribe
    name: "transcription.internalGetAudioMessageForMember",
    call: (t, s, w) => asMember(t, w).query(internal.transcription.internalGetAudioMessageForMember, { organizationId: s.organizationId, messageId: s.tA.messageId }),
  },
  {
    // groupChats.downloadDeferredMedia
    name: "groupChats.internalAuthorizeGroupAccess (messageId)",
    call: (t, s, w) =>
      asMember(t, w).query(internal.groupChats.internalAuthorizeGroupAccess, { organizationId: s.organizationId, category: "inbox", level: "reply", messageId: s.groupMessageId }),
  },
  {
    // groupChats.downloadDeferredMedia sobre mensagem de conversa direta
    name: "groupChats.internalAuthorizeGroupAccess (messageId direto)",
    call: (t, s, w) =>
      asMember(t, w).query(internal.groupChats.internalAuthorizeGroupAccess, { organizationId: s.organizationId, category: "inbox", level: "reply", messageId: s.tA.imageMessageId }),
  },
  {
    // groupChats.leaveGroup (settings:manage)
    name: "groupChats.internalAuthorizeGroupAccess (groupChatId)",
    refused: (s) => s.B2,
    allowed: (s) => [s.admin],
    call: (t, s, w) =>
      asMember(t, w).query(internal.groupChats.internalAuthorizeGroupAccess, { organizationId: s.organizationId, category: "settings", level: "manage", groupChatId: s.groupChatId }),
  },
  {
    // groupChats.summarizeGroup
    name: "groupChats.internalAssertCanSummarize",
    call: (t, s, w) => asMember(t, w).query(internal.groupChats.internalAssertCanSummarize, { groupChatId: s.groupChatId, now: Date.now(), hours: 24 }),
  },
  {
    // startConversation.startConversation / checkWhatsappNumber (contexto)
    name: "startConversation.internalStartContext (número de A)",
    call: (t, s, w) => asMember(t, w).query(internal.startConversation.internalStartContext, { organizationId: s.organizationId, channelConfigId: s.chA, contactId: s.tA.contactId }),
  },
];

describe("autorizadores internos com a identidade do membro", () => {
  for (const a of AUTHZ) {
    test(a.name, async () => {
      const s = await seedMatrix(t);
      await expectRefused(a.call(t, s, a.refused ? a.refused(s) : s.B));
      for (const w of a.allowed ? a.allowed(s) : [s.A, s.manager, s.admin]) await passesGate(a.call(t, s, w));
      const off = await seedMatrix(t, { moduleOn: false });
      await passesGate(a.call(t, off, a.refused ? a.refused(off) : off.B));
    });
  }

  test("messageRetry.internalPrepareRetry (retryFailedMessage): B = not_found sem rastro; A não", async () => {
    const s = await seedMatrix(t);
    const before = await snapshot(t, [s.tA.conversationId]);
    const b = (await asMember(t, s.B).mutation(internal.messageRetry.internalPrepareRetry, { messageId: s.tA.messageId })) as { ok: boolean; reason?: string };
    expect(b).toMatchObject({ ok: false, reason: "not_found" });
    expect(await snapshot(t, [s.tA.conversationId])).toEqual(before);
    for (const w of [s.A, s.manager]) {
      const r = (await asMember(t, w).mutation(internal.messageRetry.internalPrepareRetry, { messageId: s.tA.messageId })) as { reason?: string };
      expect(r.reason).not.toBe("not_found");
    }
    const off = await seedMatrix(t, { moduleOn: false });
    const bOff = (await asMember(t, off.B).mutation(internal.messageRetry.internalPrepareRetry, { messageId: off.tA.messageId })) as { reason?: string };
    expect(bOff.reason).not.toBe("not_found");
    await cancelPendingJobs(t);
  });

  test("startConversation.internalStartConversation: número alheio recusado; pelo número de B nasce lead e conversa de B sem tocar a de A; A inicia", async () => {
    const s = await seedMatrix(t);
    const start = (w: Who, ss: Seed, channelConfigId: Id<"channelConfigs">) =>
      asMember(t, w).mutation(internal.startConversation.internalStartConversation, { organizationId: ss.organizationId, channelConfigId, contactId: ss.tA.contactId });

    await expectRefused(start(s.B, s, s.chA));

    // Etapa 2 (lead por número): B pelo número DELE não reabre a conversa de A; ganha lead e
    // conversa próprios, e a conversa de A fica intocada.
    const before = await snapshot(t, [s.tA.conversationId]);
    const own = await passesGate(start(s.B, s, s.chB));
    expect(own.ok, JSON.stringify(own)).toBe(true);
    const ownValue = (own as { value: { conversationId: string; leadId: string } }).value;
    expect(ownValue.conversationId).not.toBe(s.tA.conversationId);
    expect(ownValue.leadId).not.toBe(s.tA.leadId);
    const after = await snapshot(t, [s.tA.conversationId]);
    expect(after.conversations).toEqual(before.conversations);
    expect(after.messages).toEqual(before.messages);
    expect(after.runtime).toEqual(before.runtime);

    const r = await passesGate(start(s.A, s, s.chA));
    expect(r.ok && (r.value as { conversationId: string }).conversationId, JSON.stringify(r)).toBe(s.tA.conversationId);
    await passesGate(start(s.manager, s, s.chB));

    const off = await seedMatrix(t, { moduleOn: false });
    await passesGate(start(off.B, off, off.chB));
    await cancelPendingJobs(t);
  });
});

// ── Mutations de grupo ────────────────────────────────────────────────────────

type GroupMut = { name: string; refused: (s: Seed) => Who; allowed: (s: Seed) => Who[]; call: (t: T, s: Seed, w: Who) => Promise<unknown> };
const GROUP_MUTS: GroupMut[] = [
  {
    name: "groupChats.setMonitored (settings:manage)",
    refused: (s) => s.B2,
    allowed: (s) => [s.admin],
    call: (t, s, w) => asMember(t, w).mutation(api.groupChats.setMonitored, { groupChatId: s.groupChatId, monitored: false }),
  },
  {
    name: "groupChats.setAiPolicy (settings:manage)",
    refused: (s) => s.B2,
    allowed: (s) => [s.admin],
    call: (t, s, w) => asMember(t, w).mutation(api.groupChats.setAiPolicy, { groupChatId: s.groupChatId, mode: "off", replyMode: "inherit" }),
  },
  {
    name: "groupChats.setGroupMediaPolicy (settings:manage)",
    refused: (s) => s.B2,
    allowed: (s) => [s.admin],
    call: (t, s, w) => asMember(t, w).mutation(api.groupChats.setGroupMediaPolicy, { organizationId: s.organizationId, groupChatId: s.groupChatId, policy: { image: "inherit", audio: "inherit", video: "inherit", document: "inherit" } }),
  },
  {
    name: "groupChats.createLeadFromMember",
    refused: (s) => s.B,
    allowed: (s) => [s.A, s.manager],
    call: (t, s, w) => asMember(t, w).mutation(api.groupChats.createLeadFromMember, { groupChatId: s.groupChatId, participantKey: "5511977770001" }),
  },
];

describe("mutations de grupo: restrito recusado sem rastro", () => {
  for (const g of GROUP_MUTS) {
    test(g.name, async () => {
      const s = await seedMatrix(t);
      const group0 = await t.run(async (ctx) => await ctx.db.get(s.groupChatId));
      const before = await snapshot(t, [s.groupConversationId]);
      const leads0 = await t.run(async (ctx) => (await ctx.db.query("leads").collect()).length);
      await expectRefused(g.call(t, s, g.refused(s)));
      expect(await t.run(async (ctx) => await ctx.db.get(s.groupChatId))).toEqual(group0);
      expect(await snapshot(t, [s.groupConversationId])).toEqual(before);
      expect(await t.run(async (ctx) => (await ctx.db.query("leads").collect()).length)).toBe(leads0);
      for (const w of g.allowed(s)) await passesGate(g.call(t, s, w));

      const off = await seedMatrix(t, { moduleOn: false });
      await passesGate(g.call(t, off, g.refused(off)));
      await cancelPendingJobs(t);
    });
  }
});
