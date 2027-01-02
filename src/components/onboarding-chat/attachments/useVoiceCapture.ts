import { useCallback, useEffect, useRef, useState } from "react";
import {
  VOICE_MESSAGES,
  pickVoiceRecordingType,
  resolveVoiceUploadFormat,
  voiceNoteFileName,
  voiceStartErrorMessage,
  voiceUploadErrorMessage,
  type VoiceUploadFormat,
} from "@/lib/voiceRecordingFormat";
import { VOICE_MAX_SECONDS } from "@/lib/onboardingAttachments";

/** Voz em 64 kbps: 3 minutos ficam bem abaixo do teto de 2 MB. */
export const VOICE_BITS_PER_SECOND = 64000;

export type VoicePhase = "idle" | "starting" | "recording" | "preview";

export interface VoiceTake {
  blob: Blob;
  format: VoiceUploadFormat;
  name: string;
  url: string;
}

export interface UseVoiceCaptureResult {
  phase: VoicePhase;
  elapsed: number;
  take: VoiceTake | null;
  /** Mensagem PT-BR do último problema (permissão negada, sem microfone, formato...). */
  error: string | null;
  start: () => void;
  stop: () => void;
  discard: () => void;
}

/** `MediaRecorder.isTypeSupported`, um stub "nada suportado" ou null sem MediaRecorder. */
function typeCheck(): ((type: string) => boolean) | null {
  if (typeof MediaRecorder === "undefined") return null;
  if (typeof MediaRecorder.isTypeSupported !== "function") return () => false;
  return (type: string) => MediaRecorder.isTypeSupported(type);
}

/**
 * Captura de voz do onboarding. Mesma lógica de formato do inbox
 * (`voiceRecordingFormat`: escolha do tipo pedido, formato REAL pelos bytes —
 * Safari grava mp4/AAC —, mensagens de erro), sem upload: devolve o `take`
 * (blob + formato + URL de prévia) e quem chama sobe. Para sozinho em
 * `maxSeconds` (padrão `VOICE_MAX_SECONDS`). Libera microfone e URL ao desmontar.
 */
export function useVoiceCapture({ maxSeconds = VOICE_MAX_SECONDS }: { maxSeconds?: number } = {}): UseVoiceCaptureResult {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [take, setTake] = useState<VoiceTake | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  // Descartar com o pedido de permissão aberto invalida o pedido: o microfone não abre depois.
  const attemptRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const urlRef = useRef<string | null>(null);
  const elapsedRef = useRef(0);

  const release = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // já parou
        }
      }
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    chunksRef.current = [];
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      release();
    };
  }, [release]);

  const reset = useCallback(
    (message: string | null) => {
      attemptRef.current += 1;
      busyRef.current = false;
      release();
      setTake(null);
      setElapsed(0);
      setPhase("idle");
      setError(message);
    },
    [release]
  );

  const stop = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }, []);

  const start = useCallback(() => {
    if (busyRef.current || recorderRef.current) return;
    setError(null);
    const picked = pickVoiceRecordingType(typeCheck());
    if (!picked.ok) {
      setError(VOICE_MESSAGES.noMediaRecorder);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(VOICE_MESSAGES.noGetUserMedia);
      return;
    }
    busyRef.current = true;
    setPhase("starting");
    const attempt = ++attemptRef.current;
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (attempt !== attemptRef.current) return;
        busyRef.current = false;
        if (mountedRef.current) {
          setPhase("idle");
          setError(voiceStartErrorMessage(err));
        }
        return;
      }
      if (attempt !== attemptRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      busyRef.current = false;
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      try {
        streamRef.current = stream;
        chunksRef.current = [];
        let requested = picked.mimeType;
        let recorder: MediaRecorder;
        try {
          recorder = new MediaRecorder(stream, {
            ...(requested ? { mimeType: requested } : {}),
            audioBitsPerSecond: VOICE_BITS_PER_SECOND,
          });
        } catch {
          // Safari: diz que suporta e depois recusa. Usa o padrão do navegador.
          requested = "";
          recorder = new MediaRecorder(stream);
        }
        recorderRef.current = recorder;
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data);
        };
        recorder.onerror = () => reset(VOICE_MESSAGES.recordingFailed);
        recorder.onstop = async () => {
          streamRef.current?.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
          // Tipo REAL gravado (o Safari pode ignorar o pedido).
          const realType = recorder.mimeType || chunksRef.current[0]?.type || requested;
          const blob = new Blob(chunksRef.current, realType ? { type: realType } : undefined);
          let head = new Uint8Array();
          try {
            head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
          } catch {
            // cai para os rótulos
          }
          if (!mountedRef.current || recorderRef.current !== recorder) return;
          const format = resolveVoiceUploadFormat({
            head,
            size: blob.size,
            recorderMimeType: recorder.mimeType,
            blobType: blob.type,
            requestedMimeType: requested,
          });
          if (!format.ok) {
            reset(voiceUploadErrorMessage(format.error));
            return;
          }
          const url = URL.createObjectURL(blob);
          urlRef.current = url;
          recorderRef.current = null;
          setTake({ blob, format, name: voiceNoteFileName(format, Date.now()), url });
          setPhase("preview");
        };
        recorder.start();
        elapsedRef.current = 0;
        setElapsed(0);
        setPhase("recording");
        timerRef.current = window.setInterval(() => {
          elapsedRef.current += 1;
          setElapsed(elapsedRef.current);
          if (elapsedRef.current >= maxSeconds) stop();
        }, 1000);
      } catch (err) {
        reset(voiceStartErrorMessage(err));
      }
    })();
  }, [reset, stop, maxSeconds]);

  const discard = useCallback(() => reset(null), [reset]);

  return { phase, elapsed, take, error, start, stop, discard };
}
