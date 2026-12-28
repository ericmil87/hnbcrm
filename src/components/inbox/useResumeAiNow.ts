import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { mutationErrorMessage } from "@/lib/errors";
import { resumeNotice } from "@/lib/humanHoldUi";

/** "Voltar agora": ends the hold of one conversation and says what really happens next. */
export function useResumeAiNow(conversationId: Id<"conversations">, aiMode?: string | null) {
  const resume = useMutation(api.humanHold.resumeAiNow);
  const [resuming, setResuming] = useState(false);
  const resumeNow = async () => {
    setResuming(true);
    try {
      const notice = resumeNotice(await resume({ conversationId }), aiMode);
      toast[notice.kind](notice.text);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível liberar a IA. Tente de novo.`));
    } finally {
      setResuming(false);
    }
  };
  return { resumeNow, resuming };
}
