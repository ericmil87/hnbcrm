/**
 * Política PURA da transcrição automática de nota de voz (convex/transcription.ts):
 * teto do POST ao Whisper proporcional ao tamanho do áudio e re-tentativa de
 * falhas TRANSITÓRIAS.
 *
 * Medido em PROD (org cliente, 10–13/11/2026, 404 áudios transcritos): o
 * Whisper da VPS roda perto do tempo real (128 s de áudio levaram 119 s), e as
 * notas de voz chegam a ~2,5 KB/s de ogg/opus. Com o teto fixo de 120 s, todo
 * áudio acima de ~2 min falhava ("Serviço Whisper não respondeu em 120s" — 3
 * de 4 falhas, todos ~410 KB ≈ 2,7 min). A 4ª foi a VPS sem rede para baixar o
 * áudio do storage ("Network is unreachable"), que não tinha 2ª tentativa.
 */

/** Teto mínimo (e o de antes): áudio curto continua com 120 s. */
export const WHISPER_BASE_TIMEOUT_MS = 120_000;
/** Teto máximo: abaixo do limite de 10 min de uma action do Convex, com folga. */
export const WHISPER_MAX_TIMEOUT_MS = 540_000;
/** Bytes por segundo de uma nota de voz ogg/opus do WhatsApp (medido: ~2,5 KB/s). */
const VOICE_NOTE_BYTES_PER_SEC = 2_500;
/** Margem fixa (download do storage + fila do serviço) e fator sobre a duração. */
const TIMEOUT_FIXED_MS = 60_000;
const TIMEOUT_PER_AUDIO_SEC_MS = 1_500;

/** Teto do POST /transcribe para um áudio deste tamanho. */
export function whisperTimeoutMsForSize(sizeBytes: number): number {
  const size = Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0;
  const estimatedSec = size / VOICE_NOTE_BYTES_PER_SEC;
  const wanted = TIMEOUT_FIXED_MS + estimatedSec * TIMEOUT_PER_AUDIO_SEC_MS;
  return Math.round(Math.min(WHISPER_MAX_TIMEOUT_MS, Math.max(WHISPER_BASE_TIMEOUT_MS, wanted)));
}

/**
 * Até quando um `pending` é considerado em voo (não duplica a chamada). Antes
 * era 2 min fixos — com o teto proporcional, um clique em "Transcrever" no
 * meio de um áudio longo dispararia uma 2ª inferência no mesmo Whisper. A
 * folga de 135 s cobre duas tentativas na Groq (2 × 60 s + 15 s) antes do local.
 */
export function transcriptionPendingStaleAfterMs(sizeBytes: number): number {
  return whisperTimeoutMsForSize(sizeBytes) + 135_000;
}

/** Atrasos das re-tentativas automáticas (1ª, 2ª). Só no caminho automático. */
export const TRANSCRIPTION_RETRY_DELAYS_MS: readonly number[] = [60_000, 5 * 60_000];

/**
 * Falha que vale tentar de novo: rede (nossa ou da VPS baixando o áudio),
 * HTTP 5xx/429. NÃO re-tenta: o NOSSO timeout ("não respondeu em") — o abort
 * do cliente não cancela o job no Whisper (serial), e mandar o mesmo áudio de
 * novo só aumentaria a fila justamente quando ela está cheia (review de
 * 17/11/2026) —, formato inválido, áudio grande demais, serviço não
 * configurado e blob ausente.
 */
export function isTransientTranscriptionError(error: string, httpStatus?: number): boolean {
  if (/não respondeu em/i.test(error)) return false;
  if (httpStatus !== undefined && (httpStatus >= 500 || httpStatus === 429)) return true;
  if (httpStatus !== undefined && httpStatus >= 400) {
    // O serviço devolve 4xx também quando não conseguiu BAIXAR o áudio.
    return /falha ao baixar|unreachable|connectionpool|temporarily/i.test(error);
  }
  return /falha ao baixar|unreachable|connectionpool|fetch failed|network|econn|socket|temporarily/i.test(error);
}

/** Duração estimada (s) de uma nota de voz a partir do tamanho do arquivo. */
export function estimateVoiceNoteSeconds(sizeBytes: number): number {
  return Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes / VOICE_NOTE_BYTES_PER_SEC : 0;
}

/** Abaixo disto (≈ 90 s de áudio) o teto padrão de 60 s do atendente basta. */
export const LONG_AUDIO_MIN_SECONDS = 90;
/** Teto absoluto da espera do atendente por um áudio longo, contado do áudio. */
export const LONG_AUDIO_MAX_WAIT_MS = 11 * 60_000;

/**
 * Quanto o atendente pode esperar pela transcrição DESTE áudio, contado a
 * partir da chegada dele — ou `null` para áudio curto (vale o teto padrão de
 * 60 s do claim). Antes o teto era 60 s para tudo: num áudio de 3–10 min a IA
 * respondia "transcrição indisponível" antes de o texto existir. Cobre o teto
 * do POST + a 1ª re-tentativa (60 s) + folga, até `LONG_AUDIO_MAX_WAIT_MS`.
 */
export function longAudioWaitMs(sizeBytes: number): number | null {
  if (estimateVoiceNoteSeconds(sizeBytes) <= LONG_AUDIO_MIN_SECONDS) return null;
  const wanted = whisperTimeoutMsForSize(sizeBytes) + TRANSCRIPTION_RETRY_DELAYS_MS[0]! + 15_000;
  return Math.min(LONG_AUDIO_MAX_WAIT_MS, wanted);
}

/** Piso e teto da espera do atendente por um áudio CURTO, contados da chegada dele. */
export const SHORT_AUDIO_MIN_WAIT_MS = 90_000;
export const SHORT_AUDIO_MAX_WAIT_MS = 240_000;
/** Espera do áudio curto: margem fixa + 2× a duração estimada. */
const SHORT_AUDIO_FIXED_WAIT_MS = 60_000;
const SHORT_AUDIO_PER_SEC_WAIT_MS = 2_000;

/**
 * Quanto o atendente espera pela transcrição DESTE áudio, contado da chegada
 * dele (não do item da fila): `60 s + 2 × duração estimada`, entre 90 s e
 * 240 s; acima de ~90 s de áudio vale `longAudioWaitMs` (até 11 min). Medido
 * em PROD (23/11/2026, 310 áudios de cliente): latência ≈ 13,9 s + 0,74 ×
 * duração, com cauda de +40 s no p95 — o teto fixo de 60 s perdia 8,4% dos
 * áudios; esta regra perde ≤ 1%. A espera termina assim que o texto chega.
 */
export function audioWaitMs(sizeBytes: number): number {
  const est = estimateVoiceNoteSeconds(sizeBytes);
  const short = Math.min(
    SHORT_AUDIO_MAX_WAIT_MS,
    Math.max(SHORT_AUDIO_MIN_WAIT_MS, SHORT_AUDIO_FIXED_WAIT_MS + SHORT_AUDIO_PER_SEC_WAIT_MS * est)
  );
  return Math.round(Math.max(short, longAudioWaitMs(sizeBytes) ?? 0));
}

/**
 * RTF do Whisper local (tempo de processamento ÷ duração do áudio), medido na
 * VPS em 17/11/2026 com `small` beam 5: 0,79. Usado só para estimar a fila
 * local (env `WHISPER_LOCAL_RTF` sobrescreve se a VPS mudar de modelo/config).
 */
export const DEFAULT_WHISPER_LOCAL_RTF = 0.8;

export function whisperLocalRtf(raw: string | undefined): number {
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 5 ? n : DEFAULT_WHISPER_LOCAL_RTF;
}

/**
 * Tempo estimado de processamento local deste áudio (ms). `fixedOverheadMs` =
 * custo fixo por áudio (média móvel medida, `localOverheadEwmaMs`; sem média,
 * `DEFAULT_LOCAL_OVERHEAD_MS`).
 */
export function localProcessingEstimateMs(
  sizeBytes: number,
  rtf: number,
  fixedOverheadMs: number = DEFAULT_LOCAL_OVERHEAD_MS
): number {
  return Math.round(estimateVoiceNoteSeconds(sizeBytes) * rtf * 1000 + clampLocalOverheadMs(fixedOverheadMs));
}

export type TranscriptionEngine = "groq" | "local";

/**
 * Ordem dos motores para ESTE áudio (porta única da decisão):
 * - Groq indisponível (sem chave, org sem IA/LGPD, orçamento/cooldown) → só local;
 * - cliente esperando este texto (`customerWaiting`: áudio inbound do contato
 *   com o atendente ativo) e `groqFirstForCustomer` (env `GROQ_CUSTOMER_AUDIO`)
 *   → Groq primeiro, local de reserva (10/12/2026: o local medido leva
 *   ≈ 13,9 s + 0,74 × duração, com cauda; a Groq ~2 s);
 * - áudio estimado ≥ `longAudioSeconds` → Groq primeiro, local de reserva;
 * - fila local estimada > `busyMaxWaitMs` → Groq primeiro;
 * - senão → local primeiro, Groq de reserva (falha/timeout local).
 */
export function planTranscriptionRoute(input: {
  estimatedSeconds: number;
  groqAvailable: boolean;
  localQueueWaitMs: number;
  longAudioSeconds: number;
  busyMaxWaitMs: number;
  /** Áudio inbound do cliente com o atendente ativo (alguém espera o texto). Ausente = false. */
  customerWaiting?: boolean;
  /** `groqFirstForCustomerAudio(env GROQ_CUSTOMER_AUDIO)`. Ausente = false. */
  groqFirstForCustomer?: boolean;
}): TranscriptionEngine[] {
  if (!input.groqAvailable) return ["local"];
  if (input.customerWaiting === true && input.groqFirstForCustomer === true) return ["groq", "local"];
  if (input.estimatedSeconds >= input.longAudioSeconds) return ["groq", "local"];
  if (input.localQueueWaitMs > input.busyMaxWaitMs) return ["groq", "local"];
  return ["local", "groq"];
}

/**
 * Padrão de "Groq primeiro para áudio de cliente" quando a env não decide.
 * LIGADO (decisão §6.1 do plano de 23/11/2026): mesmo gate de privacidade da
 * Groq (IA ativa + LGPD + ZDR na conta). Trocar aqui vira o padrão inteiro.
 */
const GROQ_CUSTOMER_AUDIO_DEFAULT = true;

/** Env `GROQ_CUSTOMER_AUDIO`: `"off"` desliga, `"on"` liga; ausente/outro valor = padrão. */
export function groqFirstForCustomerAudio(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase();
  if (value === "off") return false;
  if (value === "on") return true;
  return GROQ_CUSTOMER_AUDIO_DEFAULT;
}

/** Próximo atraso de re-tentativa, ou `null` quando acabaram as tentativas. */
export function nextTranscriptionRetryDelayMs(attempt: number, transient: boolean): number | null {
  if (!transient) return null;
  const delay = TRANSCRIPTION_RETRY_DELAYS_MS[attempt];
  return delay === undefined ? null : delay;
}

// ── Custo fixo do Whisper local (R7, 11/12/2026) ──
//
// Medido em PROD (310 áudios de cliente): latência ≈ 13,9 s + 0,74 × duração.
// O por-segundo bate com o RTF 0,8; o custo fixo assumido era 5 s. Média móvel
// do que o POST realmente levou além de `rtf × duração`, por áudio.

/** Custo fixo até haver média medida. */
export const DEFAULT_LOCAL_OVERHEAD_MS = 12_000;
export const LOCAL_OVERHEAD_MIN_MS = 5_000;
export const LOCAL_OVERHEAD_MAX_MS = 60_000;
export const LOCAL_OVERHEAD_EWMA_ALPHA = 0.2;

function clampLocalOverheadMs(ms: number): number {
  const n = Number.isFinite(ms) ? ms : DEFAULT_LOCAL_OVERHEAD_MS;
  return Math.min(LOCAL_OVERHEAD_MAX_MS, Math.max(LOCAL_OVERHEAD_MIN_MS, n));
}

/**
 * Próxima média do custo fixo a partir de UM POST local bem-sucedido:
 * amostra = `elapsedMs − rtf × estimatedSeconds`, α = 0,2, piso 5 s, teto 60 s
 * (amostra e média). Sem média anterior parte de `DEFAULT_LOCAL_OVERHEAD_MS`.
 * Entrada inválida (NaN, negativa) não mexe na média.
 */
export function nextLocalOverheadEwmaMs(
  previousMs: number | undefined,
  elapsedMs: number,
  estimatedSeconds: number,
  rtf: number
): number {
  const prev = clampLocalOverheadMs(previousMs ?? DEFAULT_LOCAL_OVERHEAD_MS);
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(estimatedSeconds) || estimatedSeconds < 0) {
    return Math.round(prev);
  }
  const sample = clampLocalOverheadMs(elapsedMs - rtf * estimatedSeconds * 1000);
  return Math.round(clampLocalOverheadMs(prev + LOCAL_OVERHEAD_EWMA_ALPHA * (sample - prev)));
}

// ── Transcrição suspeita (R5, 11/12/2026) ──
//
// Em 483 transcrições do Whisper local houve 1 eco do nosso `initial_prompt`
// ("Transcrição em português do Brasil.", 1,0 s de áudio) e 1 texto vazio
// (2,7 s): sintoma clássico em áudio curto/silencioso. Frases exatas que o
// Whisper inventa em pt também entram. Lista curta de propósito: falso
// positivo esconderia fala real do atendente.

const KNOWN_WHISPER_HALLUCINATIONS: readonly string[] = [
  "legendas pela comunidade amara.org",
  "obrigado por assistir",
  "inscreva-se no canal",
];
/**
 * Palavras do nosso `initial_prompt` ("Transcrição de uma nota de voz em
 * português do Brasil."), sem acento. Eco = texto feito SÓ delas; qualquer
 * outra palavra ("faz", "por favor") = fala real.
 */
const PROMPT_WORDS: ReadonlySet<string> = new Set(["transcricao", "de", "uma", "nota", "voz", "em", "portugues", "do", "brasil"]);
/** Texto vazio só é suspeito a partir desta duração. */
const EMPTY_SUSPECT_MIN_SECONDS = 3;

function foldForSuspect(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Eco do `initial_prompt`, alucinação conhecida do Whisper, ou vazio em áudio ≥ 3 s. */
export function isSuspectTranscript(text: string | undefined, durationSec: number | undefined): boolean {
  const folded = foldForSuspect(text ?? "");
  if (folded === "") {
    return typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec >= EMPTY_SUSPECT_MIN_SECONDS;
  }
  const bare = folded.replace(/^[\s"'“”«»\-–—.…!?]+/, "").replace(/[\s"'“”«»\-–—.…!?,;:]+$/, "");
  if (KNOWN_WHISPER_HALLUCINATIONS.includes(bare)) return true;
  if (folded.includes("transcricao") && folded.includes("portugues do brasil")) {
    const words = folded.split(/[^a-z0-9]+/).filter((w) => w.length > 0);
    return words.every((w) => PROMPT_WORDS.has(w));
  }
  return false;
}
