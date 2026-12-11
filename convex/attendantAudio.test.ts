/// <reference types="vite/client" />
/**
 * O atendente "ouve" as mensagens de voz (plano AI-ATTENDANT-AUDIO-PLAN.md (removido do repo em 22/10/2026; histórico git até ea71ddd)).
 * Prova que:
 *  - o claim ESPERA a transcrição em voo em vez de responder ao placeholder
 *    "[áudio]" (D1) — sem consumir tentativas de falha;
 *  - com transcrição pronta, a história entrega a fala do cliente (D3);
 *  - estourado o teto de espera, a run acontece assim mesmo, com o marcador de
 *    indisponível (D4) — transcrição que falhou nunca trava a fila;
 *  - o gate da transcrição vale para o atendente mesmo sem o toggle do inbox (D2);
 *  - conversa só de texto não ganha nenhuma espera nova (regressão).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { getAiTurnLock } from "./lib/conversationRuntime";
import { hasMediaAwaitingEnrichment } from "./attendant";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("WHISPER_SERVICE_URL", "https://whisper.test.local");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function setup() {
  return convexTest(schema, modules);
}

type Seed = Awaited<ReturnType<typeof seedAttendantOrg>>;

async function seedAttendantOrg(
  t: TestConvex<typeof schema>,
  opts?: { aiEnabled?: boolean; attendantEnabled?: boolean; autoTranscribeAudio?: boolean }
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Áudio",
      slug: "org-audio",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig:
          opts?.aiEnabled === false
            ? { enabled: false, autoAssign: false, handoffThreshold: 0.8 }
            : {
                enabled: true,
                autoAssign: false,
                handoffThreshold: 0.8,
                ...(opts?.attendantEnabled === false ? { attendantEnabled: false } : {}),
              },
      },
      createdAt: now,
      updatedAt: now,
    });
    // Admin de verdade (com user vinculado): o simulador exige settings/view.
    const adminUserId = await ctx.db.insert("users", { email: "admin@audio.test" });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId,
      userId: adminUserId,
      name: "Humano",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId,
      name: "Ana (IA)",
      role: "ai",
      type: "ai",
      status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" },
      createdAt: now,
      updatedAt: now,
    });
    // Aceite LGPD (gate de ativação da IA da org).
    if (opts?.aiEnabled !== false) {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, {
        settings: {
          ...org.settings,
          aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: humanId } },
        },
      });
    }
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId,
      channel: "whatsapp",
      provider: "meta",
      displayName: "Número principal",
      phoneNumberId: "555000222",
      status: "active",
      autoTranscribeAudio: opts?.autoTranscribeAudio ?? false,
      createdAt: now,
      updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Vendas",
      color: "#6366f1",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId,
      boardId,
      name: "Novo",
      color: "#6366f1",
      order: 0,
      isClosedWon: false,
      isClosedLost: false,
      createdAt: now,
      updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId,
      firstName: "Cliente",
      phone: "5511977776666",
      tags: [],
      createdAt: now,
      updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId,
      title: "Cliente WhatsApp",
      contactId,
      boardId,
      stageId,
      assignedTo: agentId,
      value: 0,
      currency: "BRL",
      priority: "medium",
      temperature: "warm",
      tags: [],
      customFields: {},
      conversationStatus: "active",
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId,
      leadId,
      channel: "whatsapp",
      channelConfigId: configId,
      status: "active",
      lastInboundAt: now,
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return {
      organizationId,
      humanId,
      adminUserId,
      agentId,
      configId,
      contactId,
      leadId,
      conversationId,
    };
  });
}

// Nota de voz inbound como o ingest grava: content é o placeholder do parser e o
// áudio real vive num anexo (files) — a transcrição chega depois, se chegar.
async function insertVoiceNote(
  t: TestConvex<typeof schema>,
  seed: Seed,
  opts?: {
    transcription?: { status: "pending" | "done" | "failed"; text?: string; retryAt?: number };
    transcriptText?: string;
    withAttachment?: boolean;
    size?: number;
  }
): Promise<Id<"messages">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(seed.conversationId, { lastInboundAt: now });
    const messageId = await ctx.db.insert("messages", {
      organizationId: seed.organizationId,
      conversationId: seed.conversationId,
      leadId: seed.leadId,
      direction: "inbound",
      senderType: "contact",
      content: "[mensagem de voz]",
      contentType: "audio",
      isInternal: false,
      ...(opts?.transcription ? { metadata: { transcription: { ...opts.transcription, engine: "faster-whisper", at: now } } } : {}),
      ...(opts?.transcriptText ? { transcriptText: opts.transcriptText } : {}),
      createdAt: now,
    });
    if (opts?.withAttachment !== false) {
      const fileId = await ctx.db.insert("files", {
        organizationId: seed.organizationId,
        storageId: "kg2storage-audio",
        name: "voice.ogg",
        mimeType: "audio/ogg; codecs=opus",
        size: opts?.size ?? 18_000,
        fileType: "message_attachment",
        messageId,
        createdAt: now,
      });
      await ctx.db.patch(messageId, { attachments: [fileId] });
    }
    return messageId;
  });
}

async function insertTextInbound(
  t: TestConvex<typeof schema>,
  seed: Seed,
  content: string
): Promise<Id<"messages">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(seed.conversationId, { lastInboundAt: now });
    return await ctx.db.insert("messages", {
      organizationId: seed.organizationId,
      conversationId: seed.conversationId,
      leadId: seed.leadId,
      direction: "inbound",
      senderType: "contact",
      content,
      contentType: "text",
      isInternal: false,
      createdAt: now,
    });
  });
}

// Enfileira e adianta o relógio além do debounce, devolvendo o item da fila.
async function enqueueAndSettle(t: TestConvex<typeof schema>, messageId: Id<"messages">) {
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const item = await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect())[0]);
  vi.setSystemTime(Date.now() + 10_000);
  return item;
}

describe("espera pela transcrição no claim (D1)", () => {
  test("áudio com transcrição pendente: claim re-enfileira em vez de responder", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" } });
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-pending",
    });

    expect(claim).toEqual({ kind: "requeued", reason: "aguardando_transcricao" });

    const { updated, conversation } = await t.run(async (ctx) => ({
      updated: await ctx.db.get(item._id),
      conversation: await ctx.db.get(seed.conversationId),
    }));
    // Continua pendente, com novo slot…
    expect(updated!.status).toBe("pending");
    expect(updated!.nextAttemptAt).toBe(Date.now() + 8_000);
    // Prazo por mensagem (11/12/2026): `mediaWaitUntil`/`transcriptWaitUntil`
    // ficaram no schema como legado, mas o claim do 1:1 não os grava mais.
    expect(updated!.mediaWaitUntil).toBeUndefined();
    // …sem consumir tentativa de falha nem tomar o lock de turno.
    expect(updated!.attempts).toBe(0);
    expect((await t.run((ctx) => getAiTurnLock(ctx, seed.conversationId))) ?? null).toBeNull();
  });

  test("áudio ainda sem metadata de transcrição também segura o turno", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed);
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-sem-meta",
    });
    expect(claim.kind).toBe("requeued");
  });

  test("sem Whisper configurado, o atendente não espera nada", async () => {
    vi.stubEnv("WHISPER_SERVICE_URL", "");
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" } });
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-sem-whisper",
    });
    expect(claim.kind).toBe("run");
  });

  test("transcrição que falhou não trava a fila (D4)", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "failed" } });
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-failed",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    expect(claim.context.history.at(-1)!.texto).toBe("[áudio recebido — você ainda não tem o conteúdo deste áudio]");
  });
});

// Áudio longo (clientes mandam notas de ~10 min): o teto de 60 s fazia a IA
// responder "transcrição indisponível" antes de o Whisper terminar.
describe("espera estendida por áudio longo", () => {
  const TEN_MIN_OGG = 1_500_000; // ~10 min a ~2,5 KB/s

  test("áudio de ~10 min pendente: passados 60 s o claim continua esperando, com prazo proporcional", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" }, size: TEN_MIN_OGG });
    const item = await enqueueAndSettle(t, messageId);
    vi.setSystemTime(item.createdAt + 5 * 60_000);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-longo",
    });
    expect(claim).toEqual({ kind: "requeued", reason: "aguardando_transcricao" });
    const updated = await t.run(async (ctx) => ctx.db.get(item._id));
    // O prazo é recalculado a cada claim; nada é persistido no item.
    expect(updated!.mediaWaitUntil).toBeUndefined();
    // Espera estendida re-checa com intervalo maior.
    expect(updated!.nextAttemptAt).toBe(Date.now() + 20_000);
  });

  // Caso 8 do plano: antes "passado o teto base, roda (sem carona)". Agora cada
  // áudio segura só até o PRÓPRIO prazo — o curto tem 90 s, não pega carona no longo.
  test("áudio longo já transcrito + áudio curto em pending: cada áudio segura só até o próprio prazo", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    await insertVoiceNote(t, seed, {
      transcription: { status: "done" },
      transcriptText: "fala longa já transcrita",
      size: TEN_MIN_OGG,
    });
    const shortId = await insertVoiceNote(t, seed, { transcription: { status: "pending" } });
    const item = await enqueueAndSettle(t, shortId);
    // Dentro do prazo do curto (90 s da chegada dele): segura.
    vi.setSystemTime(item.createdAt + 80_000);
    expect(
      await t.mutation(internal.attendant.internalClaimForProcessing, {
        queueItemId: item._id,
        runId: "run-curto-no-prazo",
      })
    ).toEqual({ kind: "requeued", reason: "aguardando_transcricao" });
    // O próximo slot nunca passa do prazo do curto.
    const requeued = await t.run(async (ctx) => ctx.db.get(item._id));
    expect(requeued!.nextAttemptAt).toBe(item.createdAt + 90_000);
    vi.setSystemTime(item.createdAt + 3 * 60_000);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-sem-carona",
    });
    expect(claim.kind).toBe("run");
  });

  test("áudio longo com falha definitiva (sem retryAt): não estende a espera", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "failed" }, size: TEN_MIN_OGG });
    const item = await enqueueAndSettle(t, messageId);
    vi.setSystemTime(item.createdAt + 2 * 60_000);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-longo-falhou",
    });
    expect(claim.kind).toBe("run");
  });

  test("áudio longo: quando a transcrição chega, o turno roda com o texto", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" }, size: TEN_MIN_OGG });
    const item = await enqueueAndSettle(t, messageId);
    vi.setSystemTime(item.createdAt + 7 * 60_000);
    await t.run(async (ctx) => {
      const m = await ctx.db.get(messageId);
      await ctx.db.patch(messageId, {
        transcriptText: "Oi, bom dia, queria explicar o que está acontecendo",
        metadata: { ...(m!.metadata ?? {}), transcription: { status: "done", engine: "faster-whisper", at: Date.now() } },
      });
    });

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-longo-pronto",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    expect(claim.context.history.at(-1)!.texto).toMatch(/^\[áudio transcrito\]: Oi, bom dia/);
  });

  test("áudio longo além do prazo estendido: roda com o marcador de indisponível", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" }, size: TEN_MIN_OGG });
    const item = await enqueueAndSettle(t, messageId);
    vi.setSystemTime(item.createdAt + 12 * 60_000);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-longo-estourado",
    });
    expect(claim.kind).toBe("run");
  });

  // Caso 5 do plano: antes "continua com o teto de 60 s". O curto em voo agora
  // espera `audioWaitMs` (piso de 90 s) contado da chegada dele.
  test("áudio curto pendente espera até 90 s da chegada dele e depois roda com o marcador", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" } });
    const item = await enqueueAndSettle(t, messageId);
    vi.setSystemTime(item.createdAt + 61_000);

    expect(
      await t.mutation(internal.attendant.internalClaimForProcessing, {
        queueItemId: item._id,
        runId: "run-audio-curto-61s",
      })
    ).toEqual({ kind: "requeued", reason: "aguardando_transcricao" });

    vi.setSystemTime(item.createdAt + 91_000);
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-curto-91s",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    expect(claim.context.history.at(-1)!.texto).toMatch(/^\[áudio recebido — /);
  });

  test("falha com re-tentativa agendada segura o turno dentro do prazo", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, {
      transcription: { status: "failed", retryAt: Date.now() + 60_000 },
      size: TEN_MIN_OGG,
    });
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-retry",
    });
    expect(claim).toEqual({ kind: "requeued", reason: "aguardando_transcricao" });
  });
});

// Espera por mídia POR MENSAGEM (11/12/2026): cada mídia segura o turno até o
// prazo dela, contado da chegada dela, e nenhum outbound encerra a varredura.
// Os incidentes: a saudação automática do WhatsApp Business do celular do dono
// (outbound humano via device) e a resposta da própria IA gravada depois de um
// áudio fechavam a "rajada", e a IA respondia sem ouvir o áudio.
describe("espera por mídia por mensagem (incidentes 20/11 e 23/11)", () => {
  type MsgOpts = {
    direction: "inbound" | "outbound";
    senderType: "contact" | "human" | "ai";
    contentType: "text" | "image" | "audio";
    content: string;
    metadata?: Record<string, unknown>;
    size?: number;
    imageDescription?: string;
  };

  async function insertAt(t: TestConvex<typeof schema>, seed: Seed, at: number, o: MsgOpts) {
    vi.setSystemTime(at);
    return await t.run(async (ctx) => {
      if (o.direction === "inbound") await ctx.db.patch(seed.conversationId, { lastInboundAt: at });
      const messageId = await ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: o.direction,
        senderType: o.senderType,
        content: o.content,
        contentType: o.contentType,
        isInternal: false,
        ...(o.metadata ? { metadata: o.metadata } : {}),
        ...(o.imageDescription ? { imageDescription: o.imageDescription } : {}),
        createdAt: at,
      });
      if (o.contentType !== "text") {
        const fileId = await ctx.db.insert("files", {
          organizationId: seed.organizationId,
          storageId: `kg2storage-${o.contentType}`,
          name: o.contentType === "audio" ? "voice.ogg" : "foto.jpg",
          mimeType: o.contentType === "audio" ? "audio/ogg; codecs=opus" : "image/jpeg",
          size: o.size ?? 18_000,
          fileType: "message_attachment",
          messageId,
          createdAt: at,
        });
        await ctx.db.patch(messageId, { attachments: [fileId] });
      }
      return messageId;
    });
  }

  const audioAt = (t: TestConvex<typeof schema>, seed: Seed, at: number, size: number, status?: "pending") =>
    insertAt(t, seed, at, {
      direction: "inbound",
      senderType: "contact",
      contentType: "audio",
      content: "[mensagem de voz]",
      size,
      ...(status ? { metadata: { transcription: { status, engine: "faster-whisper", at } } } : {}),
    });

  async function markTranscribed(t: TestConvex<typeof schema>, messageId: Id<"messages">, at: number, text: string) {
    vi.setSystemTime(at);
    await t.run(async (ctx) => {
      const m = await ctx.db.get(messageId);
      await ctx.db.patch(messageId, {
        transcriptText: text,
        metadata: { ...(m!.metadata ?? {}), transcription: { status: "done", engine: "faster-whisper", at, text } },
      });
    });
  }

  async function enqueue(t: TestConvex<typeof schema>, messageId: Id<"messages">) {
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    return await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect())[0]!);
  }

  async function claimAt(t: TestConvex<typeof schema>, itemId: Id<"aiReplyQueue">, at: number, runId: string) {
    vi.setSystemTime(at);
    return await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: itemId, runId });
  }

  async function enableVision(t: TestConvex<typeof schema>, seed: Seed) {
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(seed.organizationId))!;
      await ctx.db.patch(seed.organizationId, {
        settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, visionEnabled: true } },
      });
    });
  }

  const REQUEUED = { kind: "requeued", reason: "aguardando_transcricao" } as const;
  const textsOf = (claim: { kind: string; context?: { history: { texto: string }[] } }) =>
    (claim.context?.history ?? []).map((h) => h.texto);

  // Caso 1 — caso-índice de 20/11: áudio de ~41 s, saudação automática do
  // celular 20 s depois e duas imagens do cliente.
  test.each([false, true])("caso-índice 20/11: saudação do celular não fecha a espera (visão %s)", async (vision) => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    if (vision) await enableVision(t, seed);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 102_412, "pending");
    const item = await enqueue(t, audioId);
    await insertAt(t, seed, T + 20_000, {
      direction: "outbound",
      senderType: "human",
      contentType: "text",
      content: "Olá! Obrigado pelo contato, já te respondo.",
      metadata: { via: "device" },
    });
    const img1 = await insertAt(t, seed, T + 22_000, { direction: "inbound", senderType: "contact", contentType: "image", content: "[imagem]" });
    const img2 = await insertAt(t, seed, T + 29_000, { direction: "inbound", senderType: "contact", contentType: "image", content: "[imagem]" });

    expect(await claimAt(t, item._id, T + 38_000, "run-indice-1")).toEqual(REQUEUED);
    const requeued = await t.run(async (ctx) => ctx.db.get(item._id));
    expect(requeued!.nextAttemptAt).toBe(T + 46_000);

    await markTranscribed(t, audioId, T + 38_800, "Oi, queria saber se você atende no sábado");
    if (vision) {
      // As imagens também seguravam (visão ligada): descritas, liberam.
      await t.run(async (ctx) => {
        for (const id of [img1, img2]) {
          await ctx.db.patch(id, { imageDescription: "Foto de um ambiente", metadata: { vision: { status: "done", at: T + 40_000 } } });
        }
      });
    }
    const claim = await claimAt(t, item._id, T + 46_000, "run-indice-2");
    expect(claim.kind).toBe("run");
    const texts = textsOf(claim as never);
    expect(texts).toContain("[áudio transcrito]: Oi, queria saber se você atende no sábado");
    expect(texts.some((x) => /^\[áudio recebido — /.test(x))).toBe(false);
  });

  // Caso 2 — M2 de 23/11: dois áudios pendentes; o mais longo (~63 s) dita o prazo.
  test("dois áudios pendentes: o prazo do mais longo segura além dos 60 s antigos", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const a1 = await audioAt(t, seed, T, 157_000, "pending"); // ≈ 63 s → prazo T + 186 s
    const item = await enqueue(t, a1);
    const a2 = await audioAt(t, seed, T + 48_000, 28_000, "pending"); // ≈ 11 s → prazo T + 138 s

    expect(await claimAt(t, item._id, T + 64_000, "run-m2-1")).toEqual(REQUEUED);
    // A mídia MAIS RECENTE em espera (A2) chegou há 16 s: recheck rápido (8 s).
    expect((await t.run(async (ctx) => ctx.db.get(item._id)))!.nextAttemptAt).toBe(T + 72_000);

    await markTranscribed(t, a1, T + 94_000, "Primeira parte do áudio");
    // A2 ainda em voo e dentro do prazo dele: segura.
    expect(await claimAt(t, item._id, T + 94_000, "run-m2-2")).toEqual(REQUEUED);

    await markTranscribed(t, a2, T + 118_000, "Segunda parte do áudio");
    const claim = await claimAt(t, item._id, T + 118_000, "run-m2-3");
    expect(claim.kind).toBe("run");
    const texts = textsOf(claim as never);
    expect(texts).toContain("[áudio transcrito]: Primeira parte do áudio");
    expect(texts).toContain("[áudio transcrito]: Segunda parte do áudio");
  });

  // Caso 3 — M1c de 23/11: o áudio chegou durante a geração; a resposta da IA
  // foi gravada depois dele (createdAt maior) e o pós-commit re-enfileirou.
  test("resposta da IA gravada depois de um áudio pendente não fecha a espera", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const a3 = await audioAt(t, seed, T, 30_000, "pending");
    await insertAt(t, seed, T + 3_000, {
      direction: "outbound",
      senderType: "ai",
      contentType: "text",
      content: "Claro! Me conta mais sobre o que você precisa.",
    });
    const item = await enqueue(t, a3);
    expect(await claimAt(t, item._id, T + 15_000, "run-m1c")).toEqual(REQUEUED);
  });

  // Caso 4 — a saudação automática do celular sozinha (sem outro inbound).
  test("áudio + saudação automática do celular: segura o turno", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, audioId);
    await insertAt(t, seed, T + 2_000, {
      direction: "outbound",
      senderType: "human",
      contentType: "text",
      content: "Olá! Obrigado pelo contato.",
      metadata: { via: "device" },
    });
    expect(await claimAt(t, item._id, T + 10_000, "run-saudacao")).toEqual(REQUEUED);
  });

  // Caso 6 — teto absoluto do item: mídia nova chegando sem parar não segura
  // além de `item.createdAt + 11 min`.
  test("teto absoluto do item: nada segura além de 11 min da criação do item", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const first = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, first);
    await audioAt(t, seed, T + 10 * 60_000 + 30_000, 18_000, "pending"); // prazo T + 12 min

    expect(await claimAt(t, item._id, T + 10 * 60_000 + 55_000, "run-teto-1")).toEqual(REQUEUED);
    // O próximo slot é cortado no teto do item (e há uma execução agendada para ele).
    const requeued = await t.run(async (ctx) => ctx.db.get(item._id));
    expect(requeued!.nextAttemptAt).toBe(item.createdAt + 11 * 60_000);
    const scheduled = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (f) => f.name.includes("internalProcessQueueItem") && f.state.kind === "pending"
      )
    );
    expect(scheduled.some((f) => f.scheduledTime === item.createdAt + 11 * 60_000)).toBe(true);

    const claim = await claimAt(t, item._id, item.createdAt + 11 * 60_000, "run-teto-2");
    expect(claim.kind).toBe("run");
  });

  test("item antigo re-enfileirado (criado há > 11 min) não espera mídia nova", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, audioId);
    await t.run(async (ctx) => ctx.db.patch(item._id, { createdAt: T - 12 * 60_000 }));
    const claim = await claimAt(t, item._id, T + 10_000, "run-item-antigo");
    expect(claim.kind).toBe("run");
  });

  // Caso 7 — falha com re-tentativa futura segura só até o prazo do áudio.
  test("falha com retryAt futuro segura até o prazo do áudio; depois roda", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    vi.setSystemTime(T);
    const audioId = await insertVoiceNote(t, seed, { transcription: { status: "failed", retryAt: T + 70_000 } });
    const item = await enqueue(t, audioId);
    expect(await claimAt(t, item._id, T + 10_000, "run-retry-1")).toEqual(REQUEUED);
    // retryAt + 30 s ainda no futuro, mas o prazo do áudio (90 s) passou.
    const claim = await claimAt(t, item._id, T + 95_000, "run-retry-2");
    expect(claim.kind).toBe("run");
  });

  // Regressão (não piorar o caso "nunca será transcrito"): áudio SEM
  // `metadata.transcription` — a action que grava `pending` roda depois do
  // ingest e pode nunca rodar — segura no máximo 60 s da chegada e nunca além
  // do teto antigo do item (`item.createdAt + 60 s`), não os 90–240 s.
  test("áudio sem metadata de transcrição: no máximo 60 s, nunca além do teto antigo do item", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 102_412); // ~41 s, sem metadata
    const item = await enqueue(t, audioId);
    expect(await claimAt(t, item._id, T + 50_000, "run-sem-meta-1")).toEqual(REQUEUED);
    expect((await t.run(async (ctx) => ctx.db.get(item._id)))!.nextAttemptAt).toBe(T + 58_000);
    expect((await claimAt(t, item._id, T + 61_000, "run-sem-meta-2")).kind).toBe("run");
  });

  test("áudio sem metadata que chega depois na rajada: cortado em item.createdAt + 60 s", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const textId = await insertAt(t, seed, T, { direction: "inbound", senderType: "contact", contentType: "text", content: "Oi" });
    const item = await enqueue(t, textId);
    await audioAt(t, seed, T + 40_000, 18_000); // sem metadata: seguraria até T + 100 s sem o corte
    expect(await claimAt(t, item._id, T + 50_000, "run-rajada-sem-meta-1")).toEqual(REQUEUED);
    expect((await t.run(async (ctx) => ctx.db.get(item._id)))!.nextAttemptAt).toBe(T + 58_000);
    expect((await claimAt(t, item._id, T + 61_000, "run-rajada-sem-meta-2")).kind).toBe("run");
  });

  test("áudio importado do histórico do aparelho nunca segura (nunca é transcrito)", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const textId = await insertAt(t, seed, T, { direction: "inbound", senderType: "contact", contentType: "text", content: "Oi" });
    const item = await enqueue(t, textId);
    await insertAt(t, seed, T + 1_000, {
      direction: "inbound",
      senderType: "contact",
      contentType: "audio",
      content: "[mensagem de voz]",
      metadata: { importedFromHistory: true },
    });
    expect((await claimAt(t, item._id, T + 10_000, "run-importado")).kind).toBe("run");
  });

  test("sem Whisper mas com chave da Groq: áudio pendente segura", async () => {
    vi.stubEnv("WHISPER_SERVICE_URL", "");
    vi.stubEnv("GROQ_API_KEY", "sk-test-fake-groq-000");
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, audioId);
    expect(await claimAt(t, item._id, T + 10_000, "run-groq")).toEqual(REQUEUED);
  });

  test("sem motor de transcrição, a visão ligada não faz o áudio segurar", async () => {
    vi.stubEnv("WHISPER_SERVICE_URL", "");
    vi.stubEnv("GROQ_API_KEY", "");
    const t = setup();
    const seed = await seedAttendantOrg(t);
    await enableVision(t, seed);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, audioId);
    expect((await claimAt(t, item._id, T + 10_000, "run-sem-motor")).kind).toBe("run");
  });

  // Turno pedido pela EQUIPE (coach / devolver à IA): o outbound volta a fechar
  // a rajada, como antes — quem respondeu pelo celular e clicou em "Devolver
  // para IA" recebe o rascunho na hora.
  async function makeHumanInitiated(
    t: TestConvex<typeof schema>,
    seed: Seed,
    itemId: Id<"aiReplyQueue">,
    origin: "coach" | "return_to_ai"
  ) {
    await t.run(async (ctx) =>
      ctx.db.patch(itemId, { origin, instruction: "Responda com o preço", instructedBy: seed.humanId })
    );
  }

  test.each(["coach", "return_to_ai"] as const)(
    "turno pedido pela equipe (%s): áudio pendente + outbound humano → roda na hora",
    async (origin) => {
      const t = setup();
      const seed = await seedAttendantOrg(t);
      const T = Date.now();
      const audioId = await audioAt(t, seed, T, 18_000, "pending");
      const item = await enqueue(t, audioId);
      await insertAt(t, seed, T + 5_000, {
        direction: "outbound",
        senderType: "human",
        contentType: "text",
        content: "Já te respondo.",
        metadata: { via: "device" },
      });
      await makeHumanInitiated(t, seed, item._id, origin);
      const claim = await claimAt(t, item._id, T + 10_000, `run-humano-${origin}`);
      expect(claim.kind).toBe("run");
    }
  );

  test("turno pedido pela equipe sem outbound: mesma espera do item normal, limitada", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, audioId);
    await makeHumanInitiated(t, seed, item._id, "return_to_ai");
    expect(await claimAt(t, item._id, T + 10_000, "run-humano-sem-out-1")).toEqual(REQUEUED);
    expect((await claimAt(t, item._id, T + 91_000, "run-humano-sem-out-2")).kind).toBe("run");
  });

  test("recheck pela mídia MAIS RECENTE: imagem nova não espera 20 s por causa de um áudio antigo", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    await enableVision(t, seed);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 157_000, "pending"); // prazo T + 186 s
    const item = await enqueue(t, audioId);
    await insertAt(t, seed, T + 70_000, {
      direction: "inbound",
      senderType: "contact",
      contentType: "image",
      content: "[imagem]",
      metadata: { vision: { status: "pending", at: T + 70_000 } },
    });
    expect(await claimAt(t, item._id, T + 75_000, "run-recheck-1")).toEqual(REQUEUED);
    expect((await t.run(async (ctx) => ctx.db.get(item._id)))!.nextAttemptAt).toBe(T + 83_000);

    // Só o áudio antigo (há 140 s em espera) segura: recheck lento.
    await t.run(async (ctx) => {
      const img = (await ctx.db.query("messages").collect()).find((m) => m.contentType === "image")!;
      await ctx.db.patch(img._id, { imageDescription: "Print", metadata: { vision: { status: "done", at: T + 80_000 } } });
    });
    expect(await claimAt(t, item._id, T + 140_000, "run-recheck-2")).toEqual(REQUEUED);
    expect((await t.run(async (ctx) => ctx.db.get(item._id)))!.nextAttemptAt).toBe(T + 160_000);
  });

  test("áudio apagado para todos (metadata.revoked) não segura", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await insertAt(t, seed, T, {
      direction: "inbound",
      senderType: "contact",
      contentType: "audio",
      content: "[mensagem de voz]",
      metadata: { transcription: { status: "pending", engine: "faster-whisper", at: T }, revoked: true, revokedAt: T + 1_000 },
    });
    const item = await enqueue(t, audioId);
    expect((await claimAt(t, item._id, T + 10_000, "run-revogado")).kind).toBe("run");
  });

  // Agente de grupo: o wrapper responde "há mídia aguardando?" SEM prazo por
  // mensagem (o teto é o do item do grupo, `item.createdAt + 60 s`).
  test("wrapper do grupo: print de T−30 com visão pendente ainda segura em T+40", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    await insertAt(t, seed, T - 30_000, {
      direction: "inbound",
      senderType: "contact",
      contentType: "image",
      content: "[imagem]",
      metadata: { vision: { status: "pending", at: T - 30_000 } },
    });
    vi.setSystemTime(T + 40_000);
    // O prazo por mensagem (T−30 + 60 s = T+30) já passou; o wrapper ainda diz "aguardando".
    expect(
      await t.run((ctx) =>
        hasMediaAwaitingEnrichment(ctx as never, seed.conversationId, T - 60_000, { visionEnabled: true })
      )
    ).toBe(true);
    // E nenhum outbound encerra a varredura do grupo.
    await insertAt(t, seed, T + 41_000, { direction: "outbound", senderType: "ai", contentType: "text", content: "Oi" });
    expect(
      await t.run((ctx) =>
        hasMediaAwaitingEnrichment(ctx as never, seed.conversationId, T - 60_000, { visionEnabled: true })
      )
    ).toBe(true);
  });

  // Caso 9 — telemetria `agentRuns.mediaMissing`.
  test("agentRuns.mediaMissing: turno com áudio sem leitura grava 1; turno normal não grava", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const T = Date.now();
    const audioId = await audioAt(t, seed, T, 18_000, "pending");
    const item = await enqueue(t, audioId);
    const claim = await claimAt(t, item._id, T + 91_000, "run-media-missing");
    expect(claim.kind).toBe("run");
    const runs = await t.run(async (ctx) => ctx.db.query("agentRuns").collect());
    expect(runs).toHaveLength(1);
    expect(runs[0]!.mediaMissing).toBe(1);

    const t2 = setup();
    const seed2 = await seedAttendantOrg(t2);
    const T2 = Date.now();
    const textId = await insertAt(t2, seed2, T2, { direction: "inbound", senderType: "contact", contentType: "text", content: "Oi" });
    const item2 = await enqueue(t2, textId);
    expect((await claimAt(t2, item2._id, T2 + 10_000, "run-sem-midia")).kind).toBe("run");
    const runs2 = await t2.run(async (ctx) => ctx.db.query("agentRuns").collect());
    expect(runs2).toHaveLength(1);
    expect(runs2[0]!.mediaMissing).toBeUndefined();
  });
});

describe("história do atendente com áudio (D3)", () => {
  test("transcrição pronta: a fala do cliente entra no contexto", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, {
      transcription: { status: "done", text: "Oi, queria saber o preço do plano anual" },
      transcriptText: "Oi, queria saber o preço do plano anual",
    });
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-done",
    });
    expect(claim.kind).toBe("run"); // transcrição pronta: nada a esperar
    if (claim.kind !== "run") throw new Error("unreachable");

    const last = claim.context.history.at(-1)!;
    expect(last.de).toBe("cliente");
    expect(last.texto).toBe("[áudio transcrito]: Oi, queria saber o preço do plano anual");
    // O placeholder do ingest não chega ao modelo.
    expect(last.texto).not.toContain("[mensagem de voz]");
  });

  test("teto de espera estourado: roda com o marcador de indisponível", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, { transcription: { status: "pending" } });
    const item = await enqueueAndSettle(t, messageId);
    // Prazo do áudio no passado — o Whisper demorou demais (ou morreu).
    vi.setSystemTime(item.createdAt + 91_000);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-deadline",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    expect(claim.context.history.at(-1)!.texto).toBe("[áudio recebido — você ainda não tem o conteúdo deste áudio]");
  });

  test("transcrição concluída sem fala: marcador honesto, sem sugerir defeito", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertVoiceNote(t, seed, {
      transcription: { status: "done", text: "" },
    });
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-audio-done-vazio",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    const texto = claim.context.history.at(-1)!.texto;
    expect(texto).toBe("[áudio recebido — a transcrição automática não captou fala]");
    expect(texto.startsWith("[áudio recebido — ")).toBe(true);
  });
});

describe("gate da transcrição (D2)", () => {
  test("toggle do inbox desligado + org com atendente ativo → transcreve mesmo assim", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t, { autoTranscribeAudio: false });
    const messageId = await insertVoiceNote(t, seed);

    const message = await t.query(internal.transcription.internalGetAudioMessageIfEligible, {
      messageId,
    });
    expect(message).not.toBeNull();
    expect(message!.messageId).toEqual(messageId);
  });

  test("org sem IA ativa e toggle desligado → segue no-op (comportamento atual)", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t, { aiEnabled: false, autoTranscribeAudio: false });
    const messageId = await insertVoiceNote(t, seed);

    const message = await t.query(internal.transcription.internalGetAudioMessageIfEligible, {
      messageId,
    });
    expect(message).toBeNull();
  });

  test("atendente desligado na org → só o toggle do inbox decide", async () => {
    const t = setup();
    const off = await seedAttendantOrg(t, { attendantEnabled: false, autoTranscribeAudio: false });
    const semGate = await insertVoiceNote(t, off);
    expect(
      await t.query(internal.transcription.internalGetAudioMessageIfEligible, {
        messageId: semGate,
      })
    ).toBeNull();

    await t.run(async (ctx) => {
      await ctx.db.patch(off.configId, { autoTranscribeAudio: true });
    });
    const comToggle = await insertVoiceNote(t, off);
    expect(
      await t.query(internal.transcription.internalGetAudioMessageIfEligible, {
        messageId: comToggle,
      })
    ).not.toBeNull();
  });
});

describe("regressão: conversa de texto", () => {
  test("inbound só de texto roda direto, sem espera nem requeue", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const messageId = await insertTextInbound(t, seed, "Oi, quero um orçamento");
    const item = await enqueueAndSettle(t, messageId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-texto",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    expect(claim.context.history.at(-1)!.texto).toBe("Oi, quero um orçamento");

    const { updated, conversation } = await t.run(async (ctx) => ({
      updated: await ctx.db.get(item._id),
      conversation: await ctx.db.get(seed.conversationId),
    }));
    expect(updated!.status).toBe("processing");
    expect(updated!.transcriptWaitUntil).toBeUndefined();
    expect((await t.run((ctx) => getAiTurnLock(ctx, seed.conversationId)))?.runId).toBe("run-texto");
  });

  test("áudio já transcrito seguido de texto: a rajada não espera de novo", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const audioId = await insertVoiceNote(t, seed, {
      transcription: { status: "done", text: "Bom dia" },
      transcriptText: "Bom dia",
    });
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: audioId });
    const textId = await insertTextInbound(t, seed, "…e queria saber o prazo de entrega");
    const item = await enqueueAndSettle(t, textId);

    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, {
      queueItemId: item._id,
      runId: "run-rajada",
    });
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") throw new Error("unreachable");
    expect(claim.context.history.map((h: { texto: string }) => h.texto)).toEqual([
      "[áudio transcrito]: Bom dia",
      "…e queria saber o prazo de entrega",
    ]);
  });
});

describe("simulador + golden com áudio (F4)", () => {
  test("turno marcado como áudio chega ao modelo com o marcador do runtime", async () => {
    vi.useRealTimers(); // a camada LLM dorme com setTimeout real em retry
    vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const asAdmin = t.withIdentity({ subject: `${seed.adminUserId}|s1` });

    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "O plano anual sai por R$ 990 e dá pra parcelar em 3x.",
                },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 12 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const result = await asAdmin.action(api.attendant.simulateAttendant, {
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      transcript: [
        { role: "customer", content: "Oi, boa tarde!" },
        { role: "customer", content: "Quanto custa o plano anual?", audio: true },
      ],
    });

    expect(result.error).toBeNull();
    expect(result.reply).toContain("plano anual");
    // O prompt vê a nota de voz como fala transcrita, igual ao runtime…
    expect(bodies[0]).toContain("[áudio transcrito]: Quanto custa o plano anual?");
    // …e o texto puro do turno anterior segue intocado.
    expect(bodies[0]).toContain("Oi, boa tarde!");

    vi.unstubAllGlobals();
  }, 20_000);

  test("áudio vazio no simulador: marcador novo e REGRA 6 sem acusar defeito", async () => {
    vi.useRealTimers();
    vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const asAdmin = t.withIdentity({ subject: `${seed.adminUserId}|s1` });

    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return new Response(
          JSON.stringify({
            choices: [
              { message: { role: "assistant", content: "Não consegui ouvir o áudio agora, pode escrever?" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 12 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const result = await asAdmin.action(api.attendant.simulateAttendant, {
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      transcript: [
        { role: "customer", content: "Oi" },
        { role: "agent", content: "Oi! Como posso ajudar?" },
        { role: "customer", content: "", audio: true },
      ],
    });

    expect(result.error).toBeNull();
    expect(bodies[0]).toContain("[áudio recebido — você ainda não tem o conteúdo deste áudio]");
    expect(bodies[0]).not.toContain("transcrição indisponível");
    expect(bodies[0]).toContain("NUNCA afirme nem sugira que o áudio chegou sem som");

    vi.unstubAllGlobals();
  }, 20_000);

  test("replayEval devolve só os campos do validador, mesmo com o simulador devolvendo mais", async () => {
    vi.useRealTimers();
    vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
    const t = setup();
    const seed = await seedAttendantOrg(t);
    const asAdmin = t.withIdentity({ subject: `${seed.adminUserId}|s1` });
    const ids = await t.mutation(internal.agentEvals.internalSeedCuratedGoldens, {
      organizationId: seed.organizationId,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { role: "assistant", content: "O plano anual sai por R$ 990." }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 12 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );

    // O simulador devolve campos a mais (`imageUrl`…); o runtime recusa campo
    // extra no `returns` e o convex-test não valida — daí a checagem das chaves.
    const sim = await asAdmin.action(api.attendant.simulateAttendant, {
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      transcript: [{ role: "customer", content: "Quanto custa o plano anual?" }],
    });
    expect(Object.keys(sim).length).toBeGreaterThan(3);

    const out = await asAdmin.action(api.agentEvals.replayEval, {
      evalId: ids[0],
      agentMemberId: seed.agentId,
    });
    expect(Object.keys(out).sort()).toEqual(["actions", "error", "expectation", "reply"]);
    expect(out.error).toBeNull();
    expect(out.reply).toContain("plano anual");

    vi.unstubAllGlobals();
  }, 20_000);

  test("goldens curadas: instaladas uma vez só, com os turnos de mídia preservados", async () => {
    const t = setup();
    const seed = await seedAttendantOrg(t);

    const first = await t.mutation(internal.agentEvals.internalSeedCuratedGoldens, {
      organizationId: seed.organizationId,
    });
    const again = await t.mutation(internal.agentEvals.internalSeedCuratedGoldens, {
      organizationId: seed.organizationId,
    });
    expect(again).toEqual(first); // idempotente pelo nome

    const evals = await t.run(async (ctx) => ctx.db.query("agentEvals").collect());
    // 4 de mídia (2 de áudio, comprovante por imagem, PDF) + 2 de follow-up (v0.60)
    // + 2 de canal (Instagram e Messenger, Meta Messaging F3).
    expect(evals).toHaveLength(8);
    expect(evals.every((e) => e.createdBy === seed.humanId)).toBe(true);

    // Pelo nome: há duas goldens com a tag "audio" e a ordem de inserção não é contrato.
    const audio = evals.find((e) => e.name.startsWith("Áudio: pergunta de preço"))!;
    expect(audio.transcript.filter((turn) => turn.audio)).toHaveLength(1);
    expect(audio.expectation).toMatch(/não consegue ouvir/i);

    // Texto honesto (10/12/2026): áudio sem transcrição, o vazio vai como turno de áudio.
    const naoLido = evals.find((e) => e.name.startsWith("Áudio sem transcrição"))!;
    expect(naoLido.tags).toEqual(["audio", "regressao"]);
    expect(naoLido.transcript.at(-1)).toMatchObject({ audio: true, content: "" });
    expect(naoLido.expectation).toMatch(/defeito no áudio/i);

    // D13 do plano de visão: a IA lê o comprovante e NÃO confirma o pagamento.
    const visao = evals.find((e) => e.tags?.includes("visao"))!;
    expect(visao.transcript.filter((turn) => turn.image)).toHaveLength(1);
    expect(visao.transcript.find((turn) => turn.image)!.content).toContain("R$ 1.247,90");
    expect(visao.expectation).toMatch(/NUNCA declarar o pagamento confirmado/i);

    // PDF: só o nome chega — a IA não pode fingir ter lido.
    const pdf = evals.find((e) => e.tags?.includes("pdf"))!;
    expect(pdf.transcript.filter((turn) => turn.file)).toHaveLength(1);
    expect(pdf.transcript.find((turn) => turn.file)!.content).toMatch(/\.pdf$/);
    expect(pdf.expectation).toMatch(/NUNCA fingir ter lido/i);

    // Follow-up (v0.60): as duas goldens levam o turno PROATIVO persistido —
    // sem `followUp` no doc, o replay rodaria o turno reativo e a golden
    // deixaria de proteger a regra que ela existe para proteger.
    const followUps = evals.filter((e) => e.tags?.includes("follow_up"));
    expect(followUps).toHaveLength(2);
    expect(followUps.every((e) => !!e.followUp?.title)).toBe(true);
    const resolvido = followUps.find((e) => /comprovante já chegou/i.test(e.name))!;
    expect(resolvido.expectation).toMatch(/NÃO mandar mensagem/i);
  });
});
