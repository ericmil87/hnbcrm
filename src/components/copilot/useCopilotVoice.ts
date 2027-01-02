import { useCallback, useEffect, useRef, useState } from "react";
import { useVoiceCapture, type VoiceTake } from "@/components/onboarding-chat/attachments/useVoiceCapture";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  COPILOT_VOICE_MAX_SECONDS,
  transcriptionProblem,
  voiceUploadProblem,
  type AttachmentProblem,
  type TranscribeStatus,
} from "@/lib/copilotAttachments";

interface UseCopilotVoiceArgs {
  upload: (blob: Blob, mimeType: string, kind: "audio") => Promise<Id<"_storage">>;
  transcribe: (storageId: Id<"_storage">) => Promise<{ status: TranscribeStatus; text?: string }>;
  onTranscript: (text: string) => void;
  /** Panel closed: an open microphone is canceled. A finished recording is kept. */
  active: boolean;
}

/**
 * Record, upload, transcribe. The recording is kept until it becomes text or the person discards
 * it; nothing is ever sent to the Copilot from here.
 */
export function useCopilotVoice({ upload, transcribe, onTranscript, active }: UseCopilotVoiceArgs) {
  const capture = useVoiceCapture({ maxSeconds: COPILOT_VOICE_MAX_SECONDS });
  const { take, phase, discard: discardCapture } = capture;
  const [transcribing, setTranscribing] = useState(false);
  const [problem, setProblem] = useState<AttachmentProblem | null>(null);
  /** One more each time a transcript lands, for the announcement and the focus. */
  const [transcripts, setTranscripts] = useState(0);
  /** A discarded or replaced recording makes the answer still on the way irrelevant. */
  const job = useRef(0);
  const handled = useRef<VoiceTake | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const run = async (recording: VoiceTake) => {
    const id = ++job.current;
    setProblem(null);
    setTranscribing(true);
    let failure: AttachmentProblem | null = null;
    let text = "";
    try {
      const storageId = await upload(recording.blob, recording.format.mimeType, "audio");
      if (id !== job.current) return;
      const result = await transcribe(storageId);
      text = result.text?.trim() ?? "";
      if (result.status !== "done" || !text) failure = transcriptionProblem(result.status);
    } catch (e) {
      // The action answers with a status; what throws is the upload or the network.
      failure = voiceUploadProblem(e);
    }
    if (id !== job.current) return;
    setTranscribing(false);
    if (failure) return setProblem(failure);
    onTranscriptRef.current(text);
    setTranscripts((n) => n + 1);
    discardCapture();
  };

  useEffect(() => {
    if (!take || handled.current === take) return;
    handled.current = take;
    void run(take);
    // `run` only reads refs and the take it receives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [take]);

  const discard = useCallback(() => {
    job.current++;
    setTranscribing(false);
    setProblem(null);
    discardCapture();
  }, [discardCapture]);

  useEffect(() => {
    if (!active && (phase === "starting" || phase === "recording")) discard();
  }, [active, phase, discard]);

  return {
    phase,
    elapsed: capture.elapsed,
    /** Microphone or format problem, before there is any recording. */
    captureError: capture.error,
    transcribing: transcribing || (phase === "preview" && !problem),
    problem,
    transcripts,
    busy: phase !== "idle",
    start: capture.start,
    stop: capture.stop,
    retry: () => {
      if (take) void run(take);
    },
    discard,
  };
}

export type CopilotVoice = ReturnType<typeof useCopilotVoice>;
