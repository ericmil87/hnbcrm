// Local (self-hosted) voice-note transcription for the WhatsApp channel.
//
// Talks to a Whisper microservice (faster-whisper, deployed alongside the
// wuzapi gateway — see docs/whatsmeow/deploy/whisper/) instead of a paid
// cloud STT API. No "use node" needed: fetch is available in plain actions.
//
// Contract stored on messages.metadata.transcription:
//   { status: "pending" | "done" | "failed", text?, language?, durationSec?,
//     engine: "faster-whisper", error?, at }
//
// Audio without a `messages` row: `internalTranscribeMemberVoice` (a team
// member's voice to the Copilot, same engine routing) and
// `internalTranscribeStoredAudio` (onboarding, local only).
//
// Entry points for messages:
//   - `transcribe`      — public action, user-triggered (permission-checked).
//   - `autoTranscribe`  — internalAction, scheduled through the single port
//     `scheduleAudioTranscription` (lib/mediaEnrichment) right after an audio
//     message is saved — customer audio (ingest) AND team audio (inbox send,
//     REST/MCP send, forward, phone app via the bridge). It is a no-op
//     unless the message's channel config has autoTranscribeAudio set OR the
//     org's AI attendant is active (it needs the transcript to answer what was
//     said). Internal notes, messages deleted by the customer and bridge
//     history imports are never auto-transcribed.

import { canAccessMessage } from "./lib/memberScopeDb";
import { v } from "convex/values";
import { isOffBusiness } from "./lib/contactRelation";
import { withMessageSearchPatch } from "./lib/messageSearch";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  ActionCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";
import { orgAiActive } from "./lib/agentSecurity";
import { IMPORTED_FROM_HISTORY_KEY, attendantActive, shouldTranscribeAudio } from "./lib/mediaEnrichment";
import { scheduleMessageTranslation } from "./lib/translationOps";
import {
  WHISPER_BASE_TIMEOUT_MS,
  estimateVoiceNoteSeconds,
  groqFirstForCustomerAudio,
  isSuspectTranscript,
  isTransientTranscriptionError,
  localProcessingEstimateMs,
  nextTranscriptionRetryDelayMs,
  planTranscriptionRoute,
  transcriptionPendingStaleAfterMs,
  whisperLocalRtf,
  whisperTimeoutMsForSize,
} from "./lib/transcriptionPolicy";
import {
  GROQ_MODELS,
  GROQ_TIMEOUT_COOLDOWN_MS,
  GROQ_TIMEOUT_MS,
  GROQ_TRANSCRIPTIONS_URL,
  GroqFailure,
  LOCAL_BUSY_MAX_WAIT_MS,
  buildGroqForm,
  classifyGroqFailure,
  groqHeaderCooldownMs,
  groqLongAudioSeconds,
  groqTimeoutMsFor,
  parseGroqTranscription,
} from "./lib/groqTranscription";

const ENGINE = "faster-whisper";
const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // mirrors the Whisper service's own limit
// Teto do POST /transcribe (download + inferência + leitura do corpo). Sem ele,
// um Whisper travado segura a action até o limite de 10 min do Convex — e com
// os áudios do time e do celular também transcritos, isso empilha. 120 s é o
// MÍNIMO: o teto cresce com o tamanho do áudio (`whisperTimeoutMsForSize`,
// lib/transcriptionPolicy — o Whisper da VPS roda perto do tempo real e áudio
// de 2+ min estourava os 120 s fixos).
export const WHISPER_TIMEOUT_MS = WHISPER_BASE_TIMEOUT_MS;

type TranscriptionMeta = {
  status: "pending" | "done" | "failed";
  text?: string;
  language?: string;
  durationSec?: number;
  engine: string;
  error?: string;
  at: number;
  /** Falha transitória com nova tentativa automática agendada para este instante. */
  retryAt?: number;
  /** Nº da tentativa automática que gravou este estado (0 = a primeira). */
  attempt?: number;
  /** Início do `runTranscription` (startedAt − createdAt = agendamento + fila do Convex). */
  startedAt?: number;
  /** Duração do POST do motor que respondeu (VPS ou Groq). */
  elapsedMs?: number;
  /** Eco do prompt / alucinação conhecida / vazio (`isSuspectTranscript`): o texto fica só aqui, sem `transcriptText`. */
  suspect?: boolean;
};

type AudioMessageForTranscription = {
  messageId: Id<"messages">;
  organizationId: Id<"organizations">;
  metadata: Record<string, unknown> | undefined;
  storageId: string;
  mimeType: string;
  size: number;
  /** Org com IA ativa + aceite LGPD: o áudio pode ir à Groq (ZDR). Ausente = só local. */
  externalAllowed?: boolean;
  /** Áudio inbound do cliente com o atendente ativo: Groq primeiro (`planTranscriptionRoute`). */
  customerWaiting?: boolean;
};

const transcribeResultValidator = v.object({
  status: v.union(v.literal("done"), v.literal("pending"), v.literal("failed"), v.literal("skipped")),
  text: v.optional(v.string()),
  language: v.optional(v.string()),
  durationSec: v.optional(v.number()),
  error: v.optional(v.string()),
});

type TranscribeResult = {
  status: "done" | "pending" | "failed" | "skipped";
  text?: string;
  language?: string;
  durationSec?: number;
  error?: string;
};

// ── Public: user-triggered transcription (e.g. a "Transcrever" button in the inbox) ──
export const transcribe = action({
  args: {
    organizationId: v.id("organizations"),
    messageId: v.id("messages"),
  },
  returns: transcribeResultValidator,
  handler: async (ctx, args): Promise<TranscribeResult> => {
    const message = await ctx.runQuery(internal.transcription.internalGetAudioMessageForMember, {
      organizationId: args.organizationId,
      messageId: args.messageId,
    });
    return await runTranscription(ctx, message);
  },
});

// ── Internal: auto-transcribe, meant to be scheduled right after ingest. Silently
// skips (status "skipped") when the message isn't audio or the org hasn't opted in. ──
//
// Re-tentativa: falha TRANSITÓRIA (timeout, rede, 5xx, VPS sem conseguir baixar
// o áudio) reagenda ESTA action com `attempt + 1` (60 s, depois 5 min —
// `TRANSCRIPTION_RETRY_DELAYS_MS`). É continuação do mesmo job, não um
// agendamento novo: a porta única `scheduleAudioTranscription` continua sendo
// a única que INICIA a transcrição. Cada tentativa relê a elegibilidade.
export const autoTranscribe = internalAction({
  args: { messageId: v.id("messages"), attempt: v.optional(v.number()) },
  returns: transcribeResultValidator,
  handler: async (ctx, args): Promise<TranscribeResult> => {
    const message = await ctx.runQuery(internal.transcription.internalGetAudioMessageIfEligible, {
      messageId: args.messageId,
    });
    if (!message) return { status: "skipped" };
    const attempt = Number.isFinite(args.attempt) ? Math.max(0, Math.floor(args.attempt!)) : 0;
    return await runTranscription(ctx, message, { attempt });
  },
});

function isAbortError(e: unknown): boolean {
  // DOMException nem sempre é `instanceof Error` em todo runtime: olha o nome.
  const name = typeof e === "object" && e !== null ? (e as { name?: unknown }).name : undefined;
  return name === "TimeoutError" || name === "AbortError";
}

// Shared idempotent transcription flow used by both entry points above.
async function runTranscription(
  ctx: ActionCtx,
  message: AudioMessageForTranscription,
  // `auto` presente = caminho automático (re-tenta falha transitória);
  // ausente = clique do usuário (sem re-tentativa: ele vê o erro e decide).
  auto?: { attempt: number }
): Promise<TranscribeResult> {
  const startedAt = Date.now();
  const existing = message.metadata?.transcription as TranscriptionMeta | undefined;
  if (existing?.status === "done") {
    return {
      status: "done",
      text: existing.text,
      language: existing.language,
      durationSec: existing.durationSec,
    };
  }
  if (
    existing?.status === "pending" &&
    Date.now() - existing.at < transcriptionPendingStaleAfterMs(message.size)
  ) {
    return { status: "pending" };
  }

  if (message.size > MAX_AUDIO_BYTES) {
    const error = "Áudio maior que 25MB — não transcrito";
    await ctx.runMutation(internal.transcription.internalSetTranscriptionResult, {
      messageId: message.messageId,
      status: "failed",
      error,
    });
    return { status: "failed", error };
  }

  const serviceUrl = process.env.WHISPER_SERVICE_URL;
  const serviceToken = process.env.WHISPER_SERVICE_TOKEN;
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const groqAllowed = !!groqKey && message.externalAllowed === true;
  if (!serviceUrl && !groqAllowed) {
    const error = "WHISPER_SERVICE_URL não configurado no Convex";
    await ctx.runMutation(internal.transcription.internalSetTranscriptionResult, {
      messageId: message.messageId,
      status: "failed",
      error,
    });
    return { status: "failed", error };
  }

  await ctx.runMutation(internal.transcription.internalSetTranscriptionPending, {
    messageId: message.messageId,
  });

  const audioUrl = await ctx.storage.getUrl(message.storageId as Id<"_storage">);
  if (!audioUrl) {
    const error = "URL do áudio não encontrada no storage";
    await ctx.runMutation(internal.transcription.internalSetTranscriptionResult, {
      messageId: message.messageId,
      status: "failed",
      error,
    });
    return { status: "failed", error };
  }

  const result = await runEngines(ctx, {
    storageId: message.storageId,
    mimeType: message.mimeType,
    size: message.size,
    audioUrl,
    serviceUrl,
    serviceToken,
    groqKey: groqAllowed ? groqKey : undefined,
    startedAt,
    budgetMs: ACTION_BUDGET_MS,
    customerWaiting: message.customerWaiting === true,
    queueMessageId: message.messageId,
  });
  if (result.status === "done") {
    await ctx.runMutation(internal.transcription.internalSetTranscriptionResult, {
      messageId: message.messageId,
      status: "done",
      text: result.text,
      language: result.language,
      durationSec: result.durationSec,
      ...(result.groqModel ? { engine: `groq:${result.groqModel}` } : {}),
      startedAt,
      elapsedMs: result.elapsedMs,
      ...(result.suspect ? { suspect: true } : {}),
    });
    return { status: "done", text: result.text, language: result.language, durationSec: result.durationSec };
  }

  const failure =
    result.status === "failed" ? result : { error: "Nenhum motor de transcrição disponível agora", transient: true };
  const retryDelay = auto ? nextTranscriptionRetryDelayMs(auto.attempt, failure.transient) : null;
  const retryAt = retryDelay !== null ? Date.now() + retryDelay : undefined;
  await ctx.runMutation(internal.transcription.internalSetTranscriptionResult, {
    messageId: message.messageId,
    status: "failed",
    error: failure.error,
    startedAt,
    ...(retryAt !== undefined ? { retryAt } : {}),
    ...(auto ? { attempt: auto.attempt } : {}),
  });
  if (retryDelay !== null && auto) {
    await ctx.scheduler.runAfter(retryDelay, internal.transcription.autoTranscribe, {
      messageId: message.messageId,
      attempt: auto.attempt + 1,
    });
  }
  return { status: "failed", error: failure.error };
}

type EngineRequest = {
  storageId: string;
  mimeType: string;
  size: number;
  audioUrl: string;
  /** Ausente = Whisper local não configurado. */
  serviceUrl: string | undefined;
  serviceToken: string | undefined;
  /** Presente = Groq PERMITIDA para este áudio (chave + IA ativa com LGPD). */
  groqKey: string | undefined;
  startedAt: number;
  /** Quanto esta chamada pode gastar, contado de `startedAt`. */
  budgetMs: number;
  customerWaiting: boolean;
  /** O teto do local deixa sobrar a janela da Groq (só a voz do membro: orçamento curto). */
  keepGroqWindow?: boolean;
  /** Vocabulário para o Whisper LOCAL (só a voz do membro). A Groq nunca recebe. */
  prompt?: string;
  /** Mensagem que entra na fila estimada do Whisper local; ausente = não entra. */
  queueMessageId?: Id<"messages">;
};

type EngineResult =
  | {
      status: "done";
      text: string;
      language?: string;
      durationSec?: number;
      /** Presente = quem respondeu foi a Groq. */
      groqModel?: string;
      elapsedMs: number;
      suspect: boolean;
    }
  | { status: "failed"; error: string; transient: boolean }
  /** Nenhum motor chegou a rodar (sem local e Groq sem orçamento, ou sem tempo). */
  | { status: "none" };

// Único ponto que escolhe o motor (`planTranscriptionRoute`) e o chama: o áudio
// de conversa (`runTranscription`) e a voz do membro
// (`internalTranscribeMemberVoice`) passam por aqui.
async function runEngines(ctx: ActionCtx, req: EngineRequest): Promise<EngineResult> {
  const { serviceUrl, serviceToken, groqKey, audioUrl, startedAt, budgetMs } = req;
  const groqAllowed = groqKey !== undefined;
  const estimatedSeconds = estimateVoiceNoteSeconds(req.size);
  const snapshot: { localQueueWaitMs: number; localOverheadMs?: number } = serviceUrl
    ? await ctx.runQuery(internal.transcriptionRouting.internalRoutingSnapshot, { now: startedAt })
    : { localQueueWaitMs: Number.POSITIVE_INFINITY };
  const route = serviceUrl
    ? planTranscriptionRoute({
        estimatedSeconds,
        groqAvailable: groqAllowed,
        localQueueWaitMs: snapshot.localQueueWaitMs,
        longAudioSeconds: groqLongAudioSeconds(process.env.GROQ_LONG_AUDIO_SECONDS),
        busyMaxWaitMs: LOCAL_BUSY_MAX_WAIT_MS,
        customerWaiting: req.customerWaiting,
        groqFirstForCustomer: groqFirstForCustomerAudio(process.env.GROQ_CUSTOMER_AUDIO),
      })
    : (["groq"] as const);

  // Groq depois de outro motor: só se ainda couber na action (2 modelos × 60 s + folga).
  const groqFitsBudget = () => Date.now() - startedAt <= budgetMs - 2 * GROQ_TIMEOUT_MS - 15_000;
  let groqTried = false;
  const groqDone = (groq: Extract<Awaited<ReturnType<typeof transcribeWithGroq>>, { status: "done" }>): EngineResult => ({
    status: "done",
    text: groq.text,
    language: groq.language,
    durationSec: groq.durationSec,
    groqModel: groq.model,
    elapsedMs: groq.elapsedMs,
    suspect: isSuspectTranscript(groq.text, groq.durationSec ?? estimatedSeconds),
  });

  let lastFailure: { error: string; transient: boolean } | null = null;
  for (const engine of route) {
    if (engine === "groq") {
      if (!groqFitsBudget()) continue;
      groqTried = true;
      const groq = await transcribeWithGroq(ctx, req, estimatedSeconds, groqKey!);
      if (groq.status === "done") return groqDone(groq);
      if (groq.status === "failed") lastFailure = { error: groq.error, transient: groq.transient };
      continue; // "skipped" (orçamento/cooldown) ou falha → próximo motor
    }

    // Whisper local (serial na VPS): registra na fila estimada, com teto que
    // cabe no que sobra do orçamento da action.
    const remainingMs = budgetMs - (Date.now() - startedAt);
    let timeoutMs = Math.min(whisperTimeoutMsForSize(req.size), remainingMs);
    if (req.keepGroqWindow && groqAllowed && !groqTried) {
      // Um local travado não pode gastar a vez da Groq (a mesma conta de `groqFitsBudget`, com 5 s de sobra).
      const beforeGroq = remainingMs - 2 * GROQ_TIMEOUT_MS - 15_000 - 5_000;
      timeoutMs = Math.min(timeoutMs, Math.max(LOCAL_MIN_TIMEOUT_MS, beforeGroq));
    }
    if (timeoutMs < 30_000) break;
    const messageId = req.queueMessageId;
    const localStart: { solo: boolean } | null = messageId
      ? await ctx.runMutation(internal.transcriptionRouting.internalLocalStart, {
          messageId,
          estMs: localProcessingEstimateMs(
            req.size,
            whisperLocalRtf(process.env.WHISPER_LOCAL_RTF),
            snapshot.localOverheadMs
          ),
        })
      : null;
    let result: Awaited<ReturnType<typeof callWhisper>> | undefined;
    const localStartedAt = Date.now();
    let localElapsedMs = 0;
    try {
      result = await callWhisper(serviceUrl!, serviceToken, audioUrl, { timeoutMs, prompt: req.prompt });
    } finally {
      localElapsedMs = Date.now() - localStartedAt;
      // Só POST bem-sucedido E sem fila na frente (`solo`) alimenta a média do
      // custo fixo: timeout/erro distorceriam, e a espera atrás de outro job já
      // é contada pela fila (`localQueueWaitMs`) — amostrá-la de novo inflaria
      // a média até todo áudio parecer "local ocupado".
      if (messageId) {
        await ctx.runMutation(internal.transcriptionRouting.internalLocalFinish, {
          messageId,
          ...(result?.status === "done" && localStart?.solo
            ? { elapsedMs: localElapsedMs, estimatedSeconds, solo: true }
            : {}),
        });
      }
    }
    if (result.status === "done") {
      // Eco do `initial_prompt`, alucinação conhecida ou vazio: com a Groq
      // permitida e ainda não tentada, ela tem a palavra (uma vez).
      const suspect = isSuspectTranscript(result.text, result.durationSec ?? estimatedSeconds);
      if (suspect && groqAllowed && !groqTried && groqFitsBudget()) {
        groqTried = true;
        const groq = await transcribeWithGroq(ctx, req, estimatedSeconds, groqKey!);
        if (groq.status === "done") return groqDone(groq);
      }
      return { ...result, elapsedMs: localElapsedMs, suspect };
    }
    lastFailure = { error: result.error, transient: result.transient };
  }

  return lastFailure ? { status: "failed", ...lastFailure } : { status: "none" };
}

/** Piso do teto do local quando ele é encurtado para guardar a janela da Groq. */
const LOCAL_MIN_TIMEOUT_MS = 60_000;

/** Folga de 30 s abaixo do limite de 10 min de uma action do Convex. */
const ACTION_BUDGET_MS = 570_000;

/**
 * Groq (OpenAI-compatível): tenta os modelos em ordem (turbo → v3), cada um
 * só se o orçamento da janela couber (`internalReserveGroq`, 85% dos limites
 * oficiais, respeita cooldown/retry-after). Chave recusada ou sem crédito
 * param a cadeia (vale para a conta toda); 429 de um modelo passa ao próximo.
 * Cada chamada registra o resultado (orçamento, falhas seguidas, alerta).
 */
async function transcribeWithGroq(
  ctx: ActionCtx,
  audio: { storageId: string; mimeType: string },
  estimatedSeconds: number,
  apiKey: string
): Promise<
  | { status: "done"; text: string; language?: string; durationSec?: number; model: string; elapsedMs: number }
  | { status: "failed"; error: string; transient: boolean }
  | { status: "skipped" }
> {
  // Teto proporcional (áudio curto de cliente não espera 60 s por uma Groq fora do ar).
  const timeoutMs = groqTimeoutMsFor(estimatedSeconds);
  let blob: Blob | null = null;
  let lastError: { error: string; transient: boolean } | null = null;
  for (const model of GROQ_MODELS) {
    const reservation = await ctx.runMutation(internal.transcriptionRouting.internalReserveGroq, {
      model,
      audioSec: estimatedSeconds,
    });
    if (!reservation.ok) continue;
    const reservedSec = reservation.billedSec ?? 0;
    blob = blob ?? (await ctx.storage.get(audio.storageId as Id<"_storage">));
    if (!blob) {
      await ctx.runMutation(internal.transcriptionRouting.internalRecordGroqResult, {
        model,
        reservedSec,
        ok: false,
      });
      return { status: "failed", error: "Áudio não encontrado no storage", transient: false };
    }
    let failure: GroqFailure;
    const postStartedAt = Date.now();
    try {
      const response = await fetch(GROQ_TRANSCRIPTIONS_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: buildGroqForm(blob, audio.mimeType, model),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        const parsed = parseGroqTranscription(await response.json());
        const elapsedMs = Date.now() - postStartedAt;
        const headerCooldownMs = groqHeaderCooldownMs(response.headers);
        await ctx.runMutation(internal.transcriptionRouting.internalRecordGroqResult, {
          model,
          reservedSec,
          ok: true,
          ...(parsed.durationSec !== undefined ? { actualSec: parsed.durationSec } : {}),
          ...(headerCooldownMs !== null ? { cooldownMs: headerCooldownMs } : {}),
        });
        return { status: "done", text: parsed.text, language: parsed.language, durationSec: parsed.durationSec, model, elapsedMs };
      }
      const bodyText = await response.text().catch(() => "");
      failure = classifyGroqFailure(response.status, bodyText, response.headers);
    } catch (e) {
      failure = isAbortError(e)
        ? // Cooldown curto (todos os modelos, `internalRecordGroqResult`): numa
          // lentidão da Groq, só o 1º áudio paga o teto antes do local.
          { kind: "timeout", cooldownMs: GROQ_TIMEOUT_COOLDOWN_MS, message: `Groq não respondeu em ${Math.round(timeoutMs / 1000)}s` }
        : { kind: "network", cooldownMs: 15_000, message: "Falha de rede ao chamar a Groq" };
    }
    await ctx.runMutation(internal.transcriptionRouting.internalRecordGroqResult, {
      model,
      reservedSec,
      ok: false,
      failure: {
        kind: failure.kind,
        message: failure.message.slice(0, 200),
        ...(failure.status !== undefined ? { status: failure.status } : {}),
        ...(failure.cooldownMs !== undefined ? { cooldownMs: failure.cooldownMs } : {}),
      },
    });
    lastError = {
      error: `Groq: ${failure.message}`.slice(0, 240),
      transient: failure.kind !== "bad_request",
    };
    // Chave/cota valem para a conta toda; request inválido, timeout e rede não
    // melhoram trocando de modelo. Só 429/5xx de um modelo passam ao próximo.
    if (failure.kind !== "rate_limit" && failure.kind !== "server") break;
  }
  return lastError ? { status: "failed", ...lastError } : { status: "skipped" };
}

/**
 * The Whisper service call (POST `{url}` → `{text, language, duration_sec}`),
 * shared by `runEngines` above and the onboarding
 * (`internalTranscribeStoredAudio`). Never throws.
 */
/** v0.78.1: vocabulary hint (Whisper `initial_prompt`), clipped; only the member's voice to the bot sends one. */
export const WHISPER_PROMPT_MAX_CHARS = 400;

async function callWhisper(
  serviceUrl: string,
  serviceToken: string | undefined,
  audioUrl: string,
  opts: { prompt?: string; timeoutMs?: number } = {}
): Promise<
  | { status: "done"; text: string; language?: string; durationSec?: number }
  | { status: "failed"; error: string; transient: boolean }
> {
  const timeoutMs = opts.timeoutMs ?? WHISPER_TIMEOUT_MS;
  try {
    const response = await fetch(`${serviceUrl.replace(/\/$/, "")}/transcribe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(serviceToken ? { Authorization: `Bearer ${serviceToken}` } : {}),
      },
      body: JSON.stringify({
        url: audioUrl,
        ...(opts.prompt ? { prompt: opts.prompt.slice(0, WHISPER_PROMPT_MAX_CHARS) } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    // O timeout também cobre a leitura do corpo: esse abort NÃO pode virar
    // `{}` (gravaria "done" com texto vazio) — sobe para o catch de falha.
    const body: any = await response.json().catch((e) => {
      if (isAbortError(e)) throw e;
      return {};
    });
    if (!response.ok) {
      const error = String(body?.detail ?? body?.error ?? `Whisper service error (HTTP ${response.status})`);
      return { status: "failed", error, transient: isTransientTranscriptionError(error, response.status) };
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const language = typeof body.language === "string" ? body.language : undefined;
    const durationSec = typeof body.duration_sec === "number" ? body.duration_sec : undefined;
    return { status: "done", text, language, durationSec };
  } catch (e) {
    const error = isAbortError(e)
      ? `Serviço Whisper não respondeu em ${Math.round(timeoutMs / 1000)}s`
      : e instanceof Error
        ? e.message
        : "Falha ao chamar o serviço Whisper";
    // Exceção de rede = transitória; o NOSSO timeout não (o job continua
    // rodando no Whisper — re-enviar só dobraria a fila).
    return { status: "failed", error, transient: !isAbortError(e) };
  }
}

/**
 * Áudio já no storage, sem linha em `messages`, SÓ no Whisper local. Único
 * chamador: o onboarding conversacional (`lib/onboardingTurn.ts`). A voz do
 * membro ao Copiloto NÃO passa por aqui: `internalTranscribeMemberVoice`
 * (guard `memberVoicePort.test.ts`). The caller owns the blob.
 */
export const internalTranscribeStoredAudio = internalAction({
  args: { storageId: v.id("_storage"), size: v.number() },
  returns: v.object({ status: v.union(v.literal("done"), v.literal("failed")), text: v.optional(v.string()), error: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    if (args.size > MAX_AUDIO_BYTES) return { status: "failed" as const, error: "Áudio maior que 25MB" };
    const serviceUrl = process.env.WHISPER_SERVICE_URL;
    if (!serviceUrl) return { status: "failed" as const, error: "WHISPER_SERVICE_URL não configurado no Convex" };
    const audioUrl = await ctx.storage.getUrl(args.storageId);
    if (!audioUrl) return { status: "failed" as const, error: "URL do áudio não encontrada no storage" };
    const result = await callWhisper(serviceUrl, process.env.WHISPER_SERVICE_TOKEN, audioUrl);
    return result.status === "done" ? { status: "done" as const, text: result.text } : { status: "failed" as const, error: result.error };
  },
});

// ── Voz do membro ao Copiloto ──

/**
 * Orçamento da porta: quem chama ainda precisa rodar o turno do Copiloto na
 * mesma action (10 min). 5 min cabem o local (teto proporcional) e a reserva.
 */
export const MEMBER_VOICE_BUDGET_MS = 300_000;

const memberVoiceResultValidator = v.object({
  status: v.union(
    v.literal("done"),
    v.literal("empty"),
    v.literal("too_large"),
    v.literal("not_found"),
    v.literal("unavailable"),
    v.literal("failed")
  ),
  text: v.optional(v.string()),
  /** "faster-whisper" ou "groq:<modelo>". */
  engine: v.optional(v.string()),
});

type MemberVoiceResult = {
  status: "done" | "empty" | "too_large" | "not_found" | "unavailable" | "failed";
  text?: string;
  engine?: string;
};

export const internalGetMemberVoiceContext = internalQuery({
  args: { organizationId: v.id("organizations"), storageId: v.id("_storage") },
  returns: v.union(v.null(), v.object({ externalAllowed: v.boolean(), mimeType: v.string() })),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    const blob = await ctx.db.system.get(args.storageId);
    if (!blob) return null;
    // Blob temporário (Telegram) não tem linha em `files`; se tiver, é da org.
    const rows = await ctx.db
      .query("files")
      .withIndex("by_storage_id", (q) => q.eq("storageId", args.storageId))
      .take(20);
    if (rows.some((f) => f.organizationId !== args.organizationId)) return null;
    return { externalAllowed: orgAiActive(org), mimeType: blob.contentType ?? "audio/ogg" };
  },
});

/**
 * Porta única da voz de um MEMBRO ao Copiloto (Telegram e painel). Mesmo roteamento
 * do áudio de conversa (`runEngines`): Groq só com `GROQ_API_KEY` + IA ativa com
 * LGPD + orçamento; local de reserva. Não depende de `autoTranscribeAudio`.
 * Ninguém aqui é "cliente esperando". `prompt` só chega ao Whisper local.
 *
 * Quem chama PROVA antes que o membro é de `organizationId` e é dono do blob
 * (apagar é com ele). Nunca lança e nunca loga áudio, texto nem URL.
 */
export const internalTranscribeMemberVoice = internalAction({
  args: {
    organizationId: v.id("organizations"),
    storageId: v.id("_storage"),
    size: v.number(),
    prompt: v.optional(v.string()),
  },
  returns: memberVoiceResultValidator,
  handler: async (ctx, args): Promise<MemberVoiceResult> => {
    const startedAt = Date.now();
    try {
      if (args.size > MAX_AUDIO_BYTES) return { status: "too_large" };
      const context: { externalAllowed: boolean; mimeType: string } | null = await ctx.runQuery(
        internal.transcription.internalGetMemberVoiceContext,
        { organizationId: args.organizationId, storageId: args.storageId }
      );
      if (!context) return { status: "not_found" };
      const serviceUrl = process.env.WHISPER_SERVICE_URL;
      const groqKey = context.externalAllowed ? process.env.GROQ_API_KEY?.trim() || undefined : undefined;
      if (!serviceUrl && !groqKey) return { status: "unavailable" };
      const audioUrl = await ctx.storage.getUrl(args.storageId);
      if (!audioUrl) return { status: "not_found" };

      const result = await runEngines(ctx, {
        storageId: args.storageId,
        mimeType: context.mimeType,
        size: args.size,
        audioUrl,
        serviceUrl,
        serviceToken: process.env.WHISPER_SERVICE_TOKEN,
        groqKey,
        startedAt,
        budgetMs: MEMBER_VOICE_BUDGET_MS,
        customerWaiting: false,
        keepGroqWindow: true,
        prompt: args.prompt,
      });
      if (result.status === "none") return { status: "unavailable" };
      if (result.status === "failed") return { status: "failed" };
      const engine = result.groqModel ? `groq:${result.groqModel}` : ENGINE;
      const text = result.text.trim();
      // Suspeito = eco do vocabulário ou alucinação de silêncio: não é o que a pessoa disse.
      return text && !result.suspect ? { status: "done", text, engine } : { status: "empty", engine };
    } catch {
      // Sem a mensagem do erro: ela pode carregar a URL do áudio.
      console.warn("[transcription] voz do membro: falha inesperada");
      return { status: "failed" };
    }
  },
});

// ── Internal queries ──

const audioMessageResultValidator = v.object({
  messageId: v.id("messages"),
  organizationId: v.id("organizations"),
  metadata: v.optional(v.record(v.string(), v.any())),
  storageId: v.string(),
  mimeType: v.string(),
  size: v.number(),
  externalAllowed: v.optional(v.boolean()),
  customerWaiting: v.optional(v.boolean()),
});

// Permission-checked lookup for the user-triggered `transcribe` action.
export const internalGetAudioMessageForMember = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    messageId: v.id("messages"),
  },
  returns: audioMessageResultValidator,
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "view_own");

    const message = await ctx.db.get(args.messageId);
    if (!message) throw new Error("Mensagem não encontrada");
    if (message.organizationId !== args.organizationId) {
      throw new Error("Mensagem não pertence a esta organização");
    }
    // Carteira: sem acesso à conversa = mesma resposta de mensagem inexistente.
    if (!(await canAccessMessage(ctx, member, message))) throw new Error("Mensagem não encontrada");
    if (message.contentType !== "audio") {
      throw new Error("Mensagem não é uma nota de voz");
    }
    const fileId = message.attachments?.[0];
    if (!fileId) throw new Error("Mensagem de áudio sem anexo");
    const file = await ctx.db.get(fileId);
    if (!file) throw new Error("Arquivo de áudio não encontrado");

    return {
      messageId: message._id,
      organizationId: message.organizationId,
      metadata: message.metadata,
      storageId: file.storageId,
      mimeType: file.mimeType,
      size: file.size,
      // Contato fora do comercial (team/personal/…): o clique manual
      // transcreve, mas só no Whisper local — nunca vai à Groq.
      externalAllowed:
        orgAiActive(await ctx.db.get(message.organizationId)) &&
        !isOffBusiness((await ctx.db.get(message.conversationId))?.contactRelation),
    };
  },
});

// Unauthenticated lookup for the ingest pipeline's `autoTranscribe`. Returns
// null (a clean skip) unless the message is audio AND either the channel config
// has autoTranscribeAudio enabled OR the org's AI attendant needs to hear it —
// so it's safe to call unconditionally.
export const internalGetAudioMessageIfEligible = internalQuery({
  args: { messageId: v.id("messages") },
  returns: v.union(audioMessageResultValidator, v.null()),
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message || message.contentType !== "audio") return null;
    // Nota interna com áudio não vai ao Whisper; apagada pelo cliente também
    // não; e áudio velho importado do histórico do aparelho nunca é
    // transcrito em lote (o botão "Transcrever" continua disponível).
    if (message.direction === "internal" || message.isInternal) return null;
    if (message.metadata?.deletedByCustomer === true) return null;
    if (message.metadata?.[IMPORTED_FROM_HISTORY_KEY] === true) return null;

    const fileId = message.attachments?.[0];
    if (!fileId) return null;
    const file = await ctx.db.get(fileId);
    if (!file) return null;

    const conversation = await ctx.db.get(message.conversationId);
    const config = conversation?.channelConfigId
      ? await ctx.db.get(conversation.channelConfigId)
      : null;
    // Gate compartilhado com o passe de visão (lib/mediaEnrichment): o
    // atendente IA tem ouvidos próprios (D2 do plano de áudio) — org com IA
    // ativa e atendente não desligado transcreve mesmo sem o toggle de
    // conveniência do inbox, senão ele responderia "não consigo ouvir áudio".
    const org = await ctx.db.get(message.organizationId);
    if (!shouldTranscribeAudio(org, config)) return null;
    // PR1: contato fora do comercial nunca é transcrito automaticamente (a
    // porta `scheduleAudioTranscription` já barra; isto cobre a re-tentativa).
    if (isOffBusiness(conversation?.contactRelation)) return null;

    return {
      messageId: message._id,
      organizationId: message.organizationId,
      metadata: message.metadata,
      storageId: file.storageId,
      mimeType: file.mimeType,
      size: file.size,
      // Groq (externa) só com IA ativa + aceite LGPD da org — o toggle de
      // transcrição do canal sozinho continua 100% local.
      externalAllowed: orgAiActive(org),
      // Alguém espera este texto: o atendente vai responder a este áudio do
      // cliente. Só muda a ORDEM dos motores; a Groq continua presa a
      // `externalAllowed` (attendantActive já exige orgAiActive). Áudio do time
      // segue local primeiro.
      // Só conversa 1:1: em grupo monitorado ninguém espera o texto (o ingest
      // de grupo também grava `senderType:"contact"`) e cada nota de voz
      // gastaria a cota diária compartilhada da Groq.
      customerWaiting:
        message.direction === "inbound" &&
        message.senderType === "contact" &&
        conversation?.kind !== "group" &&
        attendantActive(org),
    };
  },
});

// ── Internal mutations: persist transcription state onto messages.metadata ──

export const internalSetTranscriptionPending = internalMutation({
  args: { messageId: v.id("messages") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    if (!message || message.metadata?.deletedByCustomer === true) return null;
    const transcription: TranscriptionMeta = { status: "pending", engine: ENGINE, at: Date.now() };
    await ctx.db.patch(args.messageId, {
      metadata: { ...(message.metadata ?? {}), transcription },
    });
    return null;
  },
});

export const internalSetTranscriptionResult = internalMutation({
  args: {
    messageId: v.id("messages"),
    status: v.union(v.literal("done"), v.literal("failed")),
    text: v.optional(v.string()),
    language: v.optional(v.string()),
    durationSec: v.optional(v.number()),
    error: v.optional(v.string()),
    retryAt: v.optional(v.number()),
    attempt: v.optional(v.number()),
    /** Motor que transcreveu ("groq:<modelo>"); ausente = Whisper local. */
    engine: v.optional(v.string()),
    /** Início do `runTranscription` (telemetria R6). */
    startedAt: v.optional(v.number()),
    /** Duração do POST do motor que respondeu (telemetria R6). */
    elapsedMs: v.optional(v.number()),
    /** Transcrição suspeita (R5): grava o texto para auditoria, sem espelhar em `transcriptText`. */
    suspect: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Apagada pelo cliente (Meta Messaging F2): resultado tardio é descartado.
    const message = await ctx.db.get(args.messageId);
    if (!message || message.metadata?.deletedByCustomer === true) return null;
    const transcription: TranscriptionMeta = {
      status: args.status,
      engine: args.engine ?? ENGINE,
      at: Date.now(),
      ...(args.text !== undefined ? { text: args.text } : {}),
      ...(args.language !== undefined ? { language: args.language } : {}),
      ...(args.durationSec !== undefined ? { durationSec: args.durationSec } : {}),
      ...(args.error !== undefined ? { error: args.error } : {}),
      ...(args.retryAt !== undefined ? { retryAt: args.retryAt } : {}),
      ...(args.attempt !== undefined ? { attempt: args.attempt } : {}),
      ...(args.startedAt !== undefined ? { startedAt: args.startedAt } : {}),
      ...(args.elapsedMs !== undefined ? { elapsedMs: args.elapsedMs } : {}),
      ...(args.suspect === true ? { suspect: true } : {}),
    };
    const suspect = args.suspect === true;
    await ctx.db.patch(
      args.messageId,
      withMessageSearchPatch(message, {
        metadata: { ...(message.metadata ?? {}), transcription },
        // Espelha o texto num campo de topo para o search index (busca do inbox).
        // Suspeita não espelha (e apaga um espelho antigo): o atendente, a
        // busca e os avisos leem `transcriptText`.
        ...(args.status === "done" && args.text && !suspect ? { transcriptText: args.text } : {}),
        ...(args.status === "done" && suspect && message.transcriptText !== undefined ? { transcriptText: undefined } : {}),
      })
    );
    // Tradução automática (F1): a transcrição de um áudio do CLIENTE é
    // traduzida para a equipe, com o idioma do Whisper como dica. No-op sem o
    // módulo (o gate fica na porta).
    if (args.status === "done" && args.text && !suspect && message.direction === "inbound") {
      await scheduleMessageTranslation(ctx, {
        messageId: args.messageId,
        role: "inbound",
        text: args.text,
        ...(args.language ? { hintLang: args.language } : {}),
      });
    }
    return null;
  },
});

// Backfill único: espelha transcrições já concluídas (metadata.transcription.text)
// para o campo pesquisável transcriptText. Idempotente — pode rodar mais de uma vez.
export const internalBackfillTranscriptText = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const messages = await ctx.db.query("messages").collect();
    let patched = 0;
    for (const message of messages) {
      const transcription = message.metadata?.transcription as TranscriptionMeta | undefined;
      if (
        transcription?.status === "done" &&
        transcription.text &&
        transcription.suspect !== true &&
        message.transcriptText !== transcription.text
      ) {
        await ctx.db.patch(
          message._id,
          withMessageSearchPatch(message, { transcriptText: transcription.text })
        );
        patched++;
      }
    }
    return patched;
  },
});
