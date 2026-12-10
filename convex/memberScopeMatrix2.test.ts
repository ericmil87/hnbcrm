/// <reference types="vite/client" />
/**
 * Carteira por responsável — matriz de MUTATIONS por membro. Para cada mutation com gate:
 *  - B (ou B2, o restrito com permissões altas, quando a porta pede leads:full/settings:manage)
 *    sobre o que é de A é recusado com "não encontrado" (nunca "permissão") e a recusa NÃO deixa
 *    rastro: conversas iguais, nenhuma mensagem, atividade, auditoria ou job agendado a mais;
 *  - o dono passa do gate (dá certo, ou cai num erro de negócio que não é o da carteira);
 *  - o gerente passa do gate;
 *  - com o módulo desligado, B passa do gate (zero mudança).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import {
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

type Call = (t: T, s: Seed, m: Who) => Promise<unknown>;
type Case = {
  name: string;
  /** Quem é recusado (padrão B). */
  refused?: (s: Seed) => Who;
  /** Chamada sobre o que é de A (o recusado e o dono usam a mesma). */
  call: Call;
  /** Quem passa do gate sobre o mesmo alvo (padrão A e gerente). */
  allowed?: (s: Seed) => Who[];
  /** Conversas que a recusa não pode ter tocado (padrão a de A). */
  watch?: (s: Seed) => Id<"conversations">[];
  /** Recusa silenciosa (lote): devolve este valor em vez de lançar. */
  silentValue?: unknown;
  /** Preparação extra antes da chamada (no seed já criado). */
  setup?: (t: T, s: Seed) => Promise<void>;
};

const m = (s: Seed) => s; // legibilidade nas tabelas
const CASES: Case[] = [
  // conversations.ts
  { name: "setConversationArchived", call: (t, s, w) => asMember(t, w).mutation(api.conversations.setConversationArchived, { conversationId: s.tA.conversationId, archived: true }) },
  {
    name: "bulkSetConversationsArchived",
    call: (t, s, w) => asMember(t, w).mutation(api.conversations.bulkSetConversationsArchived, { organizationId: s.organizationId, conversationIds: [s.tA.conversationId], archived: true }),
    silentValue: 0,
  },
  {
    name: "bulkApplyConversationLabel",
    call: (t, s, w) => asMember(t, w).mutation(api.conversations.bulkApplyConversationLabel, { organizationId: s.organizationId, conversationIds: [s.tA.conversationId], labelId: s.labelId }),
    silentValue: 0,
  },
  { name: "toggleConversationLabel", call: (t, s, w) => asMember(t, w).mutation(api.conversations.toggleConversationLabel, { conversationId: s.tA.conversationId, labelId: s.labelId }) },
  { name: "sendMessage (nota interna)", call: (t, s, w) => asMember(t, w).mutation(api.conversations.sendMessage, { conversationId: s.tA.conversationId, content: "nota de teste", isInternal: true }) },
  { name: "sendMessage (ao cliente)", call: (t, s, w) => asMember(t, w).mutation(api.conversations.sendMessage, { conversationId: s.tA.conversationId, content: "resposta de teste" }) },
  {
    name: "forwardMessage (origem de A)",
    // Destino visível a quem chama: B → a dele; A/gerente → a atribuída a A (chB).
    call: (t, s, w) =>
      asMember(t, w).mutation(api.conversations.forwardMessage, {
        messageId: s.tA.messageId,
        targetConversationId: w.memberId === s.B.memberId ? s.tB.conversationId : s.tAssigned.conversationId,
      }),
    watch: (s) => [s.tA.conversationId, s.tB.conversationId, s.tAssigned.conversationId],
  },
  {
    name: "forwardMessage (destino de A)",
    call: (t, s, w) =>
      asMember(t, w).mutation(api.conversations.forwardMessage, {
        messageId: w.memberId === s.B.memberId ? s.tB.messageId : s.tAssigned.messageId,
        targetConversationId: s.tA.conversationId,
      }),
    watch: (s) => [s.tA.conversationId, s.tB.conversationId, s.tAssigned.conversationId],
  },
  {
    name: "createConversation (lead de outro)",
    // A só abre conversa para lead atribuído a ele: usa o lead de tLeadA; B tenta o mesmo lead (de A).
    call: (t, s, w) => asMember(t, w).mutation(api.conversations.createConversation, { organizationId: s.organizationId, leadId: s.tLeadA.leadId, channel: "whatsapp" }),
    refused: (s) => s.C,
    watch: (s) => [s.tLeadA.conversationId],
  },
  { name: "reactToMessage", call: (t, s, w) => asMember(t, w).mutation(api.conversations.reactToMessage, { messageId: s.tA.messageId, emoji: "👍" }) },
  { name: "markConversationRead", call: (t, s, w) => asMember(t, w).mutation(api.conversations.markConversationRead, { conversationId: s.tA.conversationId }) },
  { name: "setAiPaused", call: (t, s, w) => asMember(t, w).mutation(api.conversations.setAiPaused, { conversationId: s.tA.conversationId, paused: true }) },
  { name: "assumeConversation", call: (t, s, w) => asMember(t, w).mutation(api.conversations.assumeConversation, { conversationId: s.tA.conversationId }) },
  { name: "sendTypingState", call: (t, s, w) => asMember(t, w).mutation(api.conversations.sendTypingState, { conversationId: s.tA.conversationId, state: "composing" }) },
  {
    name: "deleteOrphanConversation (leads:full)",
    refused: (s) => s.B2,
    call: (t, s, w) => asMember(t, w).mutation(api.conversations.deleteOrphanConversation, { conversationId: s.tA.conversationId }),
    allowed: (s) => [s.admin],
  },
  // conversationRouting.ts
  { name: "transferConversation", call: (t, s, w) => asMember(t, w).mutation(api.conversationRouting.transferConversation, { conversationId: s.tA.conversationId, toMemberId: s.C.memberId }) },
  { name: "assignConversation", call: (t, s, w) => asMember(t, w).mutation(api.conversationRouting.assignConversation, { conversationId: s.tA.conversationId, memberId: null }) },
  { name: "setConversationUnit", call: (t, s, w) => asMember(t, w).mutation(api.conversationRouting.setConversationUnit, { conversationId: s.tA.conversationId, unitId: null }) },
  { name: "setConversationKind", call: (t, s, w) => asMember(t, w).mutation(api.conversationRouting.setConversationKind, { conversationId: s.tA.conversationId, contactKind: "guest" }) },
  { name: "markConversationOutcome", call: (t, s, w) => asMember(t, w).mutation(api.conversationRouting.markConversationOutcome, { conversationId: s.tA.conversationId, outcome: "not_converted" }) },
  // attendant.ts
  { name: "acceptAiDraft", call: (t, s, w) => asMember(t, w).mutation(api.attendant.acceptAiDraft, { draftMessageId: s.draftA }) },
  { name: "discardAiDraft", call: (t, s, w) => asMember(t, w).mutation(api.attendant.discardAiDraft, { draftMessageId: s.draftA }) },
  { name: "requestAiDraft", call: (t, s, w) => asMember(t, w).mutation(api.attendant.requestAiDraft, { conversationId: s.tA.conversationId }) },
  { name: "returnToAi", call: (t, s, w) => asMember(t, w).mutation(api.attendant.returnToAi, { conversationId: s.tA.conversationId }) },
  // attendantFollowUp.ts
  { name: "runNow", call: (t, s, w) => asMember(t, w).mutation(api.attendantFollowUp.runNow, { followUpId: s.followUpA }) },
  { name: "cancelAuto", call: (t, s, w) => asMember(t, w).mutation(api.attendantFollowUp.cancelAuto, { followUpId: s.followUpA }) },
  // scheduledMessages.ts
  {
    name: "scheduledMessages.schedule",
    call: (t, s, w) => asMember(t, w).mutation(api.scheduledMessages.schedule, { conversationId: s.tA.conversationId, content: "agendada de teste", scheduledAt: Date.now() + 7_200_000 }),
  },
  { name: "scheduledMessages.cancel", call: (t, s, w) => asMember(t, w).mutation(api.scheduledMessages.cancel, { scheduledMessageId: s.scheduledA }) },
  // translation.ts
  { name: "setConversationLanguage", call: (t, s, w) => asMember(t, w).mutation(api.translation.setConversationLanguage, { conversationId: s.tA.conversationId, mode: "off" }) },
  { name: "retryOutbound", call: (t, s, w) => asMember(t, w).mutation(api.translation.retryOutbound, { messageId: s.tA.messageId }) },
  { name: "sendUntranslated", call: (t, s, w) => asMember(t, w).mutation(api.translation.sendUntranslated, { messageId: s.tA.messageId }) },
  // contacts.ts
  {
    name: "setContactRelationByConversation",
    call: (t, s, w) => asMember(t, w).mutation(api.contacts.setContactRelationByConversation, { conversationId: s.tA.conversationId, relation: "personal" }),
  },
  // schedulingInterpret.ts
  {
    name: "answerSuggestion",
    call: (t, s, w) => asMember(t, w).mutation(api.schedulingInterpret.answerSuggestion, { organizationId: s.organizationId, interpretationId: s.interpretationA, accept: false }),
  },
];
void m;

/** Liga a IA da org e cria uma tarefa de atendente IA no lead de A (alvo de adoptTask). */
async function setupAdopt(t: T, s: Seed): Promise<Id<"tasks">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const org = (await ctx.db.get(s.organizationId))!;
    await ctx.db.patch(s.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: s.admin.memberId } },
      },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId: s.organizationId, name: "Atendente IA", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" }, createdAt: now, updatedAt: now,
    });
    return await ctx.db.insert("tasks", {
      organizationId: s.organizationId, title: "Follow-up IA", type: "task", status: "pending", priority: "medium",
      leadId: s.tA.leadId, assignedTo: agentId, createdBy: s.admin.memberId, dueDate: now + 7_200_000, createdAt: now, updatedAt: now,
    });
  });
}

async function runRefusal(c: Case, s: Seed) {
  const refused = c.refused ? c.refused(s) : s.B;
  const watch = c.watch ? c.watch(s) : [s.tA.conversationId];
  const before = await snapshot(t, watch);
  if (c.silentValue !== undefined) {
    expect(await c.call(t, s, refused)).toEqual(c.silentValue);
  } else {
    let threw: unknown = null;
    try {
      await c.call(t, s, refused);
    } catch (e) {
      threw = e;
    }
    expect(threw, `${c.name}: o restrito deveria ser recusado`).not.toBeNull();
    expectNotFoundError(threw);
  }
  expect(await snapshot(t, watch), `${c.name}: a recusa deixou rastro`).toEqual(before);
}

describe("mutations: restrito recusado sem rastro; dono e gerente passam", () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const s = await seedMatrix(t);
      if (c.setup) await c.setup(t, s);
      await runRefusal(c, s);
      const allowed = c.allowed ? c.allowed(s) : [s.A, s.manager];
      for (const who of allowed) await passesGate(c.call(t, s, who));
      await cancelPendingJobs(t);
    });
  }

  test("deleteOrphanConversation: B2 (restrito, leads:full) passa do gate na conversa do número dele", async () => {
    const s = await seedMatrix(t);
    await passesGate(asMember(t, s.B2).mutation(api.conversations.deleteOrphanConversation, { conversationId: s.tB.conversationId }));
    await cancelPendingJobs(t);
  });

  test("adoptTask: B recusado sem rastro (follow-up não nasce); A e gerente passam", async () => {
    const s = await seedMatrix(t);
    const taskId = await setupAdopt(t, s);
    const followUps = async () => await t.run(async (ctx) => (await ctx.db.query("aiFollowUps").collect()).length);
    const n0 = await followUps();
    await runRefusal({ name: "adoptTask", call: (t, _s, w) => asMember(t, w).mutation(api.attendantFollowUp.adoptTask, { taskId }) }, s);
    expect(await followUps()).toBe(n0);
    const r = await passesGate(asMember(t, s.A).mutation(api.attendantFollowUp.adoptTask, { taskId }));
    expect(r.ok && (r.value as { ok: boolean }).ok, JSON.stringify(r)).toBe(true);
    await cancelPendingJobs(t);
  });
});

describe("mutations com o módulo desligado: B passa do gate (zero mudança)", () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const s = await seedMatrix(t, { moduleOn: false });
      if (c.setup) await c.setup(t, s);
      const who = c.refused ? c.refused(s) : s.B;
      const r = await passesGate(c.call(t, s, who));
      if (c.silentValue !== undefined) expect(r).toEqual({ ok: true, value: 1 });
      await cancelPendingJobs(t);
    });
  }

  test("adoptTask", async () => {
    const s = await seedMatrix(t, { moduleOn: false });
    const taskId = await setupAdopt(t, s);
    const r = await passesGate(asMember(t, s.B).mutation(api.attendantFollowUp.adoptTask, { taskId }));
    expect(r.ok && (r.value as { ok: boolean }).ok, JSON.stringify(r)).toBe(true);
    await cancelPendingJobs(t);
  });
});

describe("bordas da mensagem (ids de outra conversa dentro de uma conversa visível)", () => {
  test("citação: B responde na conversa dele citando mensagem de A → citação descartada, texto de A não entra", async () => {
    const s = await seedMatrix(t);
    const id = await asMember(t, s.B).mutation(api.conversations.sendMessage, {
      conversationId: s.tB.conversationId, content: "nota", isInternal: true, replyToMessageId: s.tA.messageId,
    });
    const stored = await t.run(async (ctx) => await ctx.db.get(id as Id<"messages">));
    expect(JSON.stringify(stored)).not.toContain("SEGREDO-DO-A");
    expect(JSON.stringify(stored)).not.toContain(s.tA.messageId);
    await cancelPendingJobs(t);
  });

  test("lote misto: B arquiva [de A, dele] → só a dele muda", async () => {
    const s = await seedMatrix(t);
    const before = await snapshot(t, [s.tA.conversationId]);
    const n = await asMember(t, s.B).mutation(api.conversations.bulkSetConversationsArchived, {
      organizationId: s.organizationId, conversationIds: [s.tA.conversationId, s.tB.conversationId], archived: true,
    });
    expect(n).toBe(1);
    expect((await snapshot(t, [s.tA.conversationId])).conversations).toEqual(before.conversations);
    const nl = await asMember(t, s.B).mutation(api.conversations.bulkApplyConversationLabel, {
      organizationId: s.organizationId, conversationIds: [s.tA.conversationId, s.tB.conversationId], labelId: s.labelId,
    });
    expect(nl).toBe(1);
    expect((await t.run(async (ctx) => await ctx.db.get(s.tA.conversationId)))!.labelIds).toBeUndefined();
  });

  test("anexo: B envia na conversa dele com o fileId do anexo de A → não pode ganhar o arquivo de A", async () => {
    const s = await seedMatrix(t);
    // B não vê o arquivo antes.
    expect(await asMember(t, s.B).query(api.files.getFileUrl, { fileId: s.tA.fileId })).toBeNull();
    const fileBefore = await t.run(async (ctx) => await ctx.db.get(s.tA.fileId));
    try {
      await asMember(t, s.B).mutation(api.conversations.sendMessage, {
        conversationId: s.tB.conversationId, content: "veja", isInternal: true, contentType: "image", attachments: [s.tA.fileId],
      });
    } catch {
      // Recusar é uma resposta válida; o que importa é o estado depois.
    }
    // O arquivo continua ligado à mensagem de A e B continua sem acesso a ele.
    expect.soft(await t.run(async (ctx) => await ctx.db.get(s.tA.fileId))).toEqual(fileBefore);
    expect.soft(await asMember(t, s.B).query(api.files.getFileUrl, { fileId: s.tA.fileId })).toBeNull();
    expect.soft(JSON.stringify(await asMember(t, s.B).query(api.conversations.getMessages, { conversationId: s.tB.conversationId }))).not.toContain(s.tA.fileId);
    // E A não perde o anexo da conversa dele.
    expect.soft(await asMember(t, s.A).query(api.files.getFileUrl, { fileId: s.tA.fileId })).not.toBeNull();
    await cancelPendingJobs(t);
  });
});
