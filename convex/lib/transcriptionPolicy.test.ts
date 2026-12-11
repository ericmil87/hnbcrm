import { describe, expect, test } from "vitest";
import {
  SHORT_AUDIO_MAX_WAIT_MS,
  SHORT_AUDIO_MIN_WAIT_MS,
  WHISPER_BASE_TIMEOUT_MS,
  WHISPER_MAX_TIMEOUT_MS,
  audioWaitMs,
  isTransientTranscriptionError,
  longAudioWaitMs,
  nextTranscriptionRetryDelayMs,
  transcriptionPendingStaleAfterMs,
  whisperTimeoutMsForSize,
} from "./transcriptionPolicy";

describe("whisperTimeoutMsForSize", () => {
  test("áudio curto mantém os 120 s de antes", () => {
    expect(whisperTimeoutMsForSize(0)).toBe(WHISPER_BASE_TIMEOUT_MS);
    expect(whisperTimeoutMsForSize(24_774)).toBe(WHISPER_BASE_TIMEOUT_MS);
    expect(whisperTimeoutMsForSize(Number.NaN)).toBe(WHISPER_BASE_TIMEOUT_MS);
    expect(whisperTimeoutMsForSize(-5)).toBe(WHISPER_BASE_TIMEOUT_MS);
  });
  test("áudio de ~2,7 min (410 KB, os que falharam em PROD) ganha folga acima da duração", () => {
    const ms = whisperTimeoutMsForSize(418_206);
    expect(ms).toBeGreaterThan(250_000);
    expect(ms).toBeLessThanOrEqual(WHISPER_MAX_TIMEOUT_MS);
  });
  test("teto máximo abaixo do limite de 10 min da action", () => {
    expect(whisperTimeoutMsForSize(25 * 1024 * 1024)).toBe(WHISPER_MAX_TIMEOUT_MS);
    expect(WHISPER_MAX_TIMEOUT_MS).toBeLessThan(600_000);
  });
  test("pending em voo vale até o teto + 135 s (cobre 2 tentativas na Groq antes do local)", () => {
    expect(transcriptionPendingStaleAfterMs(0)).toBe(255_000);
  });
});

describe("isTransientTranscriptionError", () => {
  test("transitórios", () => {
    expect(isTransientTranscriptionError("fetch failed: ECONNRESET")).toBe(true);
    expect(isTransientTranscriptionError("fetch failed")).toBe(true);
    expect(
      isTransientTranscriptionError(
        "Falha ao baixar áudio da URL: HTTPSConnectionPool(host='x', port=443): Max retries exceeded ([Errno 101] Network is unreachable)",
        400
      )
    ).toBe(true);
    expect(isTransientTranscriptionError("Whisper service error (HTTP 502)", 502)).toBe(true);
    expect(isTransientTranscriptionError("rate limited", 429)).toBe(true);
  });
  test("permanentes", () => {
    expect(isTransientTranscriptionError("Formato de áudio inválido", 400)).toBe(false);
    expect(isTransientTranscriptionError("Unauthorized", 401)).toBe(false);
    expect(isTransientTranscriptionError("Áudio maior que 25MB — não transcrito")).toBe(false);
    expect(isTransientTranscriptionError("WHISPER_SERVICE_URL não configurado no Convex")).toBe(false);
  });
});

describe("nextTranscriptionRetryDelayMs", () => {
  test("60 s, 5 min, depois para; permanente nunca re-tenta", () => {
    expect(nextTranscriptionRetryDelayMs(0, true)).toBe(60_000);
    expect(nextTranscriptionRetryDelayMs(1, true)).toBe(300_000);
    expect(nextTranscriptionRetryDelayMs(2, true)).toBeNull();
    expect(nextTranscriptionRetryDelayMs(0, false)).toBeNull();
  });
});

describe("audioWaitMs (espera do atendente por áudio, contada da chegada dele)", () => {
  const BYTES_PER_SEC = 2_500;
  test("áudio de 3 s → piso de 90 s", () => {
    expect(audioWaitMs(3 * BYTES_PER_SEC)).toBe(SHORT_AUDIO_MIN_WAIT_MS);
    expect(SHORT_AUDIO_MIN_WAIT_MS).toBe(90_000);
  });
  test("áudio de 41 s (caso-índice de 20/11) → 60 s + 2 × 41 s = 142 s", () => {
    expect(audioWaitMs(41 * BYTES_PER_SEC)).toBe(142_000);
  });
  test("áudio de 90 s → teto curto de 240 s", () => {
    expect(audioWaitMs(90 * BYTES_PER_SEC)).toBe(SHORT_AUDIO_MAX_WAIT_MS);
    expect(SHORT_AUDIO_MAX_WAIT_MS).toBe(240_000);
  });
  test("áudio de 10 min → vale a espera do áudio longo", () => {
    const size = 600 * BYTES_PER_SEC;
    expect(audioWaitMs(size)).toBe(longAudioWaitMs(size));
    expect(audioWaitMs(size)).toBeGreaterThan(SHORT_AUDIO_MAX_WAIT_MS);
  });
  test("tamanho 0, negativo ou NaN → piso de 90 s", () => {
    expect(audioWaitMs(0)).toBe(90_000);
    expect(audioWaitMs(-10)).toBe(90_000);
    expect(audioWaitMs(Number.NaN)).toBe(90_000);
  });
  test("nunca diminui quando o áudio cresce (passagem curto → longo)", () => {
    let prev = 0;
    for (let sec = 0; sec <= 700; sec += 1) {
      const ms = audioWaitMs(sec * BYTES_PER_SEC);
      expect(ms).toBeGreaterThanOrEqual(prev);
      prev = ms;
    }
  });
});
