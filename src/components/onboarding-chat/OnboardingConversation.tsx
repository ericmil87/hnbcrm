import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useAuthToken } from "@convex-dev/auth/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { usePermissions } from "@/hooks/usePermissions";
import { mutationErrorMessage } from "@/lib/errors";
import type { HistoryMessage } from "@/lib/onboardingChat";
import type { OnboardingIntent } from "@/lib/onboardingIntent";
import { uploadAttachmentFile } from "@/lib/onboardingAttachments";
import { writeSelectedOrgId } from "@/lib/selectedOrg";
import { track } from "@/lib/analytics";
import {
  newOnboardingMilestones,
  onboardingMilestoneState,
  type OnboardingMilestoneState,
} from "@/lib/analytics/onboardingMilestones";
import { OnboardingTestScreen } from "./OnboardingTestScreen";
import {
  HISTORY_PAGE,
  OnboardingConversationController,
  type ConversationAccess,
  type RestartResult,
} from "./OnboardingConversationController";

export { GREETING_CHIPS, WIZARD_HREF } from "./OnboardingConversationController";

export interface OnboardingConversationProps {
  organizationId: Id<"organizations">;
  intent: OnboardingIntent | null;
  onIntentConsumed?: () => void;
  orgPicker?: ReactNode;
}

/**
 * Container da conversa com org: permissão, `getOrCreateSession` (uma vez por
 * org), histórico paginado (`listMessages`), `getChatState`, `getSession`
 * (etapa + rascunho) e o JWT. A lógica da conversa vive no
 * `OnboardingConversationController` (sem Convex, testado).
 */
export function OnboardingConversation({ organizationId, intent, onIntentConsumed, orgPicker }: OnboardingConversationProps) {
  const { can, isLoading: permsLoading } = usePermissions(organizationId);
  const canManage = can("settings", "manage");
  const getOrCreateSession = useMutation(api.onboardingSessions.getOrCreateSession);
  const token = useAuthToken();
  const [sessionId, setSessionId] = useState<Id<"onboardingSessions"> | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const openedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (permsLoading || !canManage || openedForRef.current === organizationId) return;
    openedForRef.current = organizationId;
    getOrCreateSession({ organizationId })
      .then((s) => {
        setSessionId(s._id);
        track("onboarding_started");
      })
      .catch((err) => setSessionError(mutationErrorMessage(err, t`Não foi possível abrir a conversa. Recarregue a página.`)));
  }, [organizationId, permsLoading, canManage, getOrCreateSession]);

  const ready = sessionId !== null;
  const chatState = useQuery(api.onboardingChat.getChatState, ready ? { organizationId } : "skip");
  const session = useQuery(api.onboardingSessions.getSession, ready ? { organizationId } : "skip");
  const history = usePaginatedQuery(
    api.onboardingChat.listMessages,
    sessionId ? { organizationId, sessionId } : "skip",
    { initialNumItems: HISTORY_PAGE }
  );

  const access: ConversationAccess = sessionError
    ? { kind: "error", message: sessionError }
    : permsLoading
      ? { kind: "loading" }
      : !canManage
        ? { kind: "forbidden" }
        : ready
          ? { kind: "ready" }
          : { kind: "loading" };

  // Analytics: "concluída" só na transição vista ao vivo (aplicada nesta visita), nunca ao reabrir.
  const appliedRef = useRef<boolean | null>(null);
  const applied = chatState?.applied;
  useEffect(() => {
    if (applied === undefined) return;
    if (appliedRef.current === false && applied) track("onboarding_completed");
    appliedRef.current = applied;
  }, [applied]);

  // Analytics: cada passo do roteiro concluído AO VIVO nesta visita (o 1º estado conhecido só serve de base).
  const milestonesRef = useRef<OnboardingMilestoneState | null>(null);
  const milestoneState = useMemo(
    () =>
      chatState
        ? onboardingMilestoneState({
            emailVerified: chatState.emailVerified,
            approvals: chatState.approvals,
            aiActive: chatState.aiActive,
            tested: chatState.tested,
            connected: chatState.connected,
          })
        : null,
    [chatState]
  );
  useEffect(() => {
    if (!milestoneState) return;
    for (const milestone of newOnboardingMilestones(milestonesRef.current, milestoneState)) {
      track("onboarding_milestone", { milestone });
    }
    milestonesRef.current = milestoneState;
  }, [milestoneState]);

  const confirmEmailCode = useMutation(api.emailVerification.confirmEmailVerificationCode);
  const generateUploadUrl = useMutation(api.files.generateUploadUrl);
  const saveFile = useMutation(api.files.saveFile);
  const uploadFile = useCallback(
    (file: { blob: Blob; name: string; mimeType: string }, onPhase: (phase: "uploading" | "saving") => void) =>
      uploadAttachmentFile(
        {
          organizationId,
          generateUploadUrl: (args) => generateUploadUrl({ organizationId: args.organizationId as Id<"organizations"> }),
          saveFile: (args) => saveFile({ ...args, organizationId: args.organizationId as Id<"organizations"> }),
        },
        file,
        onPhase
      ),
    [organizationId, generateUploadUrl, saveFile]
  );

  const onSession = useCallback((id: string) => setSessionId(id as Id<"onboardingSessions">), []);

  // "Recomeçar a conversa": arquiva a sessão no servidor e troca o `sessionId`; o controller remonta
  // (`key`) na saudação, sem recarregar a página, e foca o campo quando a conversa nova fica pronta.
  const restartConversation = useMutation(api.onboardingSessions.restartConversation);
  const [focusAfterRestart, setFocusAfterRestart] = useState(false);
  const onRestart = useCallback(async (): Promise<RestartResult> => {
    if (!sessionId) return { ok: false, message: t`A conversa ainda não está pronta. Tente em instantes.` };
    try {
      const r = await restartConversation({ organizationId, sessionId });
      setFocusAfterRestart(true);
      setSessionId(r.sessionId);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: mutationErrorMessage(err, t`Não foi possível recomeçar a conversa. Tente de novo.`) };
    }
  }, [organizationId, sessionId, restartConversation]);
  const onPreferForm = useCallback(() => writeSelectedOrgId(organizationId), [organizationId]);

  return (
    <OnboardingConversationController
      key={sessionId ?? "abrindo"}
      organizationId={organizationId}
      access={access}
      sessionId={sessionId}
      history={{ results: history.results as readonly HistoryMessage[], status: history.status, loadMore: history.loadMore }}
      chatState={
        chatState
          ? {
              stage: chatState.stage,
              lastChips: chatState.lastChips,
              materialsUnlocked: chatState.materialsUnlocked,
              materialsNoticeAcknowledged: chatState.materialsNoticeAcknowledged,
              emailVerified: chatState.emailVerified,
              maskedEmail: chatState.maskedEmail,
              pendingMaterials: chatState.pendingMaterials,
              approvals: chatState.approvals,
              reachedStep: chatState.reachedStep,
              aiActive: chatState.aiActive,
              applied: chatState.applied,
              tested: chatState.tested,
              connected: chatState.connected,
              priorApplied: chatState.priorApplied,
            }
          : null
      }
      confirmEmailCode={(code) => confirmEmailCode({ code })}
      draft={session?.draft ?? null}
      token={token ?? null}
      intent={intent}
      onIntentConsumed={onIntentConsumed}
      onSession={onSession}
      onPreferForm={onPreferForm}
      orgPicker={orgPicker}
      uploadFile={uploadFile}
      onRestart={onRestart}
      focusComposerOnReady={focusAfterRestart}
      renderTestScreen={(p) => <OnboardingTestScreen {...p} organizationId={organizationId} />}
    />
  );
}
