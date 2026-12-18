import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, Check, CheckCircle2, CircleDashed, Info, Power } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { ApplyResult } from "../../../../convex/lib/onboardingApply";
import { AiLgpdParagraphs } from "@/components/settings/ai/AiLgpdParagraphs";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Spinner } from "@/components/ui/Spinner";
import { AI_LGPD_ACK_LABEL, AI_LGPD_DETAILS_LABEL, AI_LGPD_HUMAN_SUMMARY } from "@/lib/aiLgpdText";
import { mutationErrorMessage } from "@/lib/errors";
import { formatCount } from "@/lib/format";
import {
  ACTIVATION_STEP_LABEL,
  INITIAL_ACTIVATION,
  activateBlockedReason,
  buildActivationDeps,
  activateButtonLabel,
  activeLine,
  runActivation,
  type ActivationDeps,
  type ActivationMode,
  type ActivationState,
  type ActivationStepId,
} from "@/lib/onboardingActivate";
import { applyBlockedReason, describeApplyResult } from "@/lib/onboardingApplyView";
import { funnelSummaryLine, plainModelText } from "@/lib/onboardingChat";
import { VOCAB } from "@/lib/vocab";
import { cn } from "@/lib/utils";
import { liveBlockContext, useDraftEditor } from "../useDraftEditor";
import { BlockCard } from "./BlockCard";
import { buildBlock } from "../../../../convex/lib/onboardingBlocks";
import type { BlockOf, BlockProps } from "./types";
import { track } from "@/lib/analytics";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

type Summary = BlockOf<"ativarIa">["summary"];

export interface AtivarIaViewProps {
  summary: Summary;
  /** IA já ativa (ao vivo): o aceite não aparece, só o modo e montar. */
  aiActive: boolean;
  /** Esta versão do rascunho já está montada (ao vivo). */
  alreadyApplied: boolean;
  canApply: boolean;
  blockedCount: number;
  flaggedCount?: number;
  recommendedMode: ActivationMode;
  /** Modo atual do atendente (só para a linha de sucesso de quem volta à conversa). */
  activeMode?: ActivationMode | "classify" | null;
  /** Atendente que já existe em "Só classificar": a linha final não diz "Sugerir respostas". */
  existingMode?: "classify";
  note?: string;
  /**
   * A operação já foi montada por uma conversa anterior (recomeçada): avisa, antes do clique, o que
   * montar de novo faz no CRM (atendente mantido, funil com leads nunca apagado, funil diferente = um a mais).
   */
  priorApplied?: boolean;
  /** Sem organização ou sessão: o botão fica desligado. */
  disabled?: boolean;
  /** Chamadas reais (a tela não conhece o Convex). */
  deps: ActivationDeps;
  /** A operação foi montada (ou tudo terminou): a conversa avisa o Copiloto (`notify activated`). */
  onActivated?: (state: ActivationState) => void;
}

const STEP_ORDER: ActivationStepId[] = ["accept", "apply", "mode"];

/** Aviso de quem já montou a operação antes e recomeçou a conversa. */
/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const REAPPLY_NOTICE =
  "Você já montou uma operação antes. Montar de novo mantém o atendente que já existe, não apaga funil com leads e não cria de novo um funil igual ao atual; um funil diferente entra como um funil a mais.";
/* eslint-enable lingui/no-unlocalized-strings */

function SummaryList({ summary }: { summary: Summary }) {
  const atendente = VOCAB.attendant.name;
  const nomeAtendente = plainModelText(summary.attendantName);
  const contagemConhecimento = formatCount(summary.knowledgeCount);
  const contagemRespostas = formatCount(summary.quickReplyCount);
  const lines = [
    funnelSummaryLine(summary.funnelName, summary.stageCount),
    t`${atendente} chamada ${nomeAtendente}`,
    summary.knowledgeCount === 1 ? t`${contagemConhecimento} informação para ela responder` : t`${contagemConhecimento} informações para ela responder`,
    ...(summary.quickReplyCount > 0 ? [summary.quickReplyCount === 1 ? t`${contagemRespostas} resposta rápida` : t`${contagemRespostas} respostas rápidas`] : []),
    plainModelText(summary.hoursLabel),
  ];
  return (
    <ul aria-label={t`O que será montado`} className="space-y-1">
      {lines.map((l) => (
        <li key={l} className="flex items-start gap-1.5 text-text-primary">
          <Check className="mt-0.5 size-3.5 shrink-0 text-semantic-success" aria-hidden="true" />
          <span className="min-w-0 break-words">{l}</span>
        </li>
      ))}
    </ul>
  );
}

function ModeOption({
  value,
  checked,
  onChange,
  title,
  hint,
  badge,
  children,
  disabled,
}: {
  value: ActivationMode;
  checked: boolean;
  onChange: (m: ActivationMode) => void;
  title: string;
  hint: string;
  badge?: string;
  children?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "relative flex min-h-11 cursor-pointer flex-col gap-0.5 rounded-card border p-3",
        checked ? "border-brand-500 bg-brand-500/10" : "border-border bg-surface-raised",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-surface-base",
        disabled && "cursor-not-allowed opacity-60"
      )}
    >
      <input
        type="radio"
        name="onboarding-ativar-modo"
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(value)}
        className="sr-only"
      />
      <span className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", checked ? "border-brand-600" : "border-border-strong")}
        >
          {checked && <span className="size-2 rounded-full bg-brand-600" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="font-semibold text-text-primary">{title}</span>
          {badge && <Badge variant="brand" className="ml-2 align-middle">{badge}</Badge>}
        </span>
      </span>
      <span className="pl-6 text-caption text-text-secondary">{hint}</span>
      {children}
    </label>
  );
}

function StepRow({ id, status, error }: { id: ActivationStepId; status: ActivationState["steps"][ActivationStepId]; error?: string }) {
  const icon =
    status === "running" ? (
      <Spinner size="sm" />
    ) : status === "done" || status === "skipped" ? (
      <CheckCircle2 className="size-4 text-semantic-success" aria-hidden="true" />
    ) : status === "error" ? (
      <AlertTriangle className="size-4 text-semantic-error" aria-hidden="true" />
    ) : (
      <CircleDashed className="size-4 text-text-muted" aria-hidden="true" />
    );
  return (
    <li className="flex items-start gap-2 text-text-primary">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0">
        {ACTIVATION_STEP_LABEL[id]}
        {error && <span className="block text-caption text-semantic-error">{error}</span>}
      </span>
    </li>
  );
}

/**
 * `ativarIa` (apresentação): UM cartão no lugar de aceite longo + aplicar.
 * Resumo do que será montado, texto humano sobre os dados (o jurídico completo
 * fica em "Ver detalhes"), caixa de aceite DESMARCADA, escolha do modo (Responder
 * sozinha recomendada, Sugerir respostas a um toque) e um botão cujo rótulo diz o
 * que vai acontecer. O clique roda, em ordem: aceite de IA → montar → ligar o
 * modo automático (só se escolhido), com erro recuperável em cada etapa.
 * Nada roda ao montar e nada liga o automático sem o clique.
 */
export function AtivarIaView({
  summary,
  aiActive,
  alreadyApplied,
  canApply,
  blockedCount,
  flaggedCount = 0,
  recommendedMode,
  activeMode = null,
  existingMode,
  note,
  priorApplied = false,
  disabled = false,
  deps,
  onActivated,
}: AtivarIaViewProps) {
  const [mode, setMode] = useState<ActivationMode>(recommendedMode);
  const [accepted, setAccepted] = useState(false);
  const [state, setState] = useState<ActivationState>(INITIAL_ACTIVATION);
  const [running, setRunning] = useState(false);
  const [confirmingOverwrite, setConfirmingOverwrite] = useState(false);
  const notifiedRef = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const blocked = applyBlockedReason({ canApply, blockedCount, alreadyApplied: false });
  const blockedHint = activateBlockedReason({ aiActive, accepted, blockedReason: blocked });
  const modoAutomatico = VOCAB.attendant.modeAuto;
  const modoSugestao = VOCAB.attendant.modeSuggest;

  const go = async (overwrite = false) => {
    if (running) return;
    setRunning(true);
    try {
      const next = await runActivation(stateRef.current, { mode, aiActive, overwrite, existingMode }, deps, setState);
      setState(next);
      // O Copiloto segue sozinho assim que a operação está montada (uma vez).
      if ((next.complete || next.steps.apply === "done") && !notifiedRef.current) {
        notifiedRef.current = true;
        onActivated?.(next);
      }
      if (overwrite) setConfirmingOverwrite(false);
    } finally {
      setRunning(false);
    }
  };

  const applied = state.steps.apply === "done" && state.result !== null;
  const view = state.result ? describeApplyResult(state.result, state.finalMode ?? "suggest") : null;
  const ficouDeFora = view?.leftOut.join(", ") ?? "";

  // ── Pronto ────────────────────────────────────────────────────────────────
  if (state.complete) {
    const kept = mode === "autopilot" && state.finalMode === "suggest" && view?.keptExistingAttendant;
    return (
      <div className="w-full max-w-md space-y-2" aria-live="polite">
        <p role="status" className="inline-flex max-w-md items-center gap-2 rounded-field border border-semantic-success/40 bg-semantic-success/10 px-3 py-2 text-sm font-medium text-text-primary">
          <CheckCircle2 className="size-4 shrink-0 text-semantic-success" aria-hidden="true" />
          {activeLine(state.finalMode)}
        </p>
        {view && (
          <div className="space-y-1 rounded-card border border-border-subtle bg-surface-raised p-3 text-sm shadow-card">
            {view.created.length > 0 && <p className="text-text-primary">{view.created.join(" · ")}.</p>}
            {view.attendantNote && !kept && <p className="text-text-secondary">{view.attendantNote}</p>}
            {view.leftOut.length > 0 && <p className="text-caption text-text-secondary"><Trans>Ficou de fora (marcado para revisão): {ficouDeFora}.</Trans></p>}
            {kept && (
              <div className="space-y-1.5 rounded-field border border-semantic-warning/40 p-2">
                <p className="text-text-primary">
                  <Trans>Você já tinha um atendente e eu mantive o dele, com o modo que ele já tinha. O jeito de atender e o que ele sabe neste
                  rascunho não foram aplicados. Para usar os daqui, e deixar a IA responder sozinha, é preciso sobrescrever.</Trans>
                </p>
                {confirmingOverwrite ? (
                  <div className="space-y-2">
                    <p className="font-medium text-text-primary">
                      <Trans>Sobrescrever troca o jeito de atender e o que o atendente sabe pelos deste rascunho. O texto anterior fica guardado no
                      histórico de alterações.</Trans>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="danger" loading={running} onClick={() => void go(true)}>
                        <Trans>Sim, sobrescrever</Trans>
                      </Button>
                      <Button size="sm" variant="secondary" disabled={running} onClick={() => setConfirmingOverwrite(false)}>
                        <Trans>Manter o atual</Trans>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => setConfirmingOverwrite(true)}>
                    <Trans>Sobrescrever o atendente que já existe</Trans>
                  </Button>
                )}
              </div>
            )}
            {state.errors.apply && <p role="alert" className="text-caption text-semantic-error">{state.errors.apply}</p>}
            <p className="text-caption text-text-muted"><Trans>Tudo isso pode ser mudado depois em Configurações.</Trans></p>
          </div>
        )}
      </div>
    );
  }

  // Voltou à conversa com a IA ativa e esta versão já montada: só a linha de sucesso.
  if (aiActive && alreadyApplied && !applied) {
    return (
      <p role="status" className="inline-flex max-w-md items-center gap-2 rounded-field border border-semantic-success/40 bg-semantic-success/10 px-3 py-2 text-sm font-medium text-text-primary">
        <CheckCircle2 className="size-4 shrink-0 text-semantic-success" aria-hidden="true" />
        {activeLine(activeMode)}
      </p>
    );
  }

  const modeFailed = state.steps.mode === "error";
  const relevant = STEP_ORDER.filter((s) => (s === "accept" ? !aiActive || state.steps.accept === "done" : s === "mode" ? mode === "autopilot" : true));
  const showSteps = running || Object.values(state.steps).some((s) => s !== "idle");

  return (
    <BlockCard
      title={t`Ativar a sua IA`}
      icon={Power}
      purpose={alreadyApplied && aiActive ? t`A sua operação mudou depois de montada. Dá para atualizar com um clique.` : t`Falta só o seu OK. Eu monto tudo de uma vez e a IA começa a atender.`}
      note={note}
    >
      <div className="space-y-3">
        <SummaryList summary={summary} />
        {priorApplied && !alreadyApplied && (
          <p className="rounded-field bg-surface-sunken p-2 text-caption text-text-secondary">{REAPPLY_NOTICE}</p>
        )}

        {!aiActive && state.steps.accept !== "done" && (
          <div className="space-y-2 rounded-field bg-surface-sunken p-2">
            {AI_LGPD_HUMAN_SUMMARY.map((p) => (
              <p key={p} className="text-caption text-text-secondary">
                {p}
              </p>
            ))}
            <details className="group">
              <summary className="min-h-11 cursor-pointer list-none py-2.5 text-caption font-medium text-brand-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                {AI_LGPD_DETAILS_LABEL}
              </summary>
              <div className="space-y-2 pb-1">
                <AiLgpdParagraphs className="text-caption text-text-secondary" />
              </div>
            </details>
            <Checkbox
              containerClassName="min-h-11 items-center"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              disabled={disabled || running}
              label={AI_LGPD_ACK_LABEL}
            />
          </div>
        )}

        <fieldset className="space-y-2" disabled={running}>
          <legend className="mb-1 text-caption font-medium text-text-secondary"><Trans>Como a IA vai responder</Trans></legend>
          <div role="radiogroup" aria-label={t`Como a IA vai responder`} className="space-y-2">
            <ModeOption
              value="autopilot"
              checked={mode === "autopilot"}
              onChange={setMode}
              title={t`${modoAutomatico} (24h)`}
              hint={t`A IA atende os seus clientes na hora, a qualquer horário.`}
              badge={recommendedMode === "autopilot" ? t`Recomendado` : undefined}
            >
              <span className="mt-1 flex items-start gap-1.5 pl-6 text-caption text-text-primary">
                <Info className="mt-0.5 size-3.5 shrink-0 text-semantic-warning" aria-hidden="true" />
                <span>
                  <Trans>A IA responde aos seus clientes sem você revisar antes. Ela chama você quando não souber ou quando o cliente pedir uma pessoa.
                  Dá para mudar a qualquer momento em Configurações.</Trans>
                </span>
              </span>
            </ModeOption>
            <ModeOption
              value="suggest"
              checked={mode === "suggest"}
              onChange={setMode}
              title={t`${modoSugestao} (você aprova cada uma)`}
              hint={t`A IA escreve a resposta e você confere antes de enviar.`}
              badge={recommendedMode === "suggest" ? t`Recomendado` : undefined}
            />
          </div>
        </fieldset>

        {flaggedCount > 0 && (
          <p className="flex items-start gap-1.5 rounded-field bg-semantic-warning/10 px-2 py-1.5 text-caption text-text-primary">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-semantic-warning" aria-hidden="true" />
            <span>
              {flaggedCount === 1 ? (
                <Trans><span className="tabular-nums">{flaggedCount}</span> item marcado fica de fora da operação.</Trans>
              ) : (
                <Trans><span className="tabular-nums">{flaggedCount}</span> itens marcados ficam de fora da operação.</Trans>
              )}
            </span>
          </p>
        )}

        {showSteps && (
          <ol aria-live="polite" aria-label={t`Andamento`} className="space-y-1.5 rounded-field bg-surface-sunken p-2 text-sm">
            {relevant.map((id) => (
              <StepRow key={id} id={id} status={state.steps[id]} error={state.errors[id]} />
            ))}
          </ol>
        )}

        {modeFailed && (
          <div role="status" className="space-y-2 rounded-field border border-semantic-warning/40 p-2">
            <p className="text-text-primary">
              <Trans>A operação ficou montada em {modoSugestao}: a IA escreve e você aprova cada resposta. Não consegui ligar o modo {modoAutomatico}.</Trans>
            </p>
            <Button size="sm" variant="secondary" loading={running} onClick={() => void go(false)}>
              <Trans>Tentar ligar de novo</Trans>
            </Button>
          </div>
        )}

        {!modeFailed && (
          <div className="space-y-1.5">
            <Button
              size="lg"
              className="w-full"
              loading={running}
              disabled={disabled || running || blockedHint !== null}
              aria-describedby={blockedHint ? "ativar-ia-dica" : undefined}
              onClick={() => void go(false)}
            >
              {state.errors.accept || state.errors.apply
                ? t`Tentar de novo`
                : activateButtonLabel({ mode, aiActive, alreadyApplied: alreadyApplied && aiActive })}
            </Button>
            {blockedHint && !running && (
              <p id="ativar-ia-dica" className="text-caption text-text-muted">
                {blockedHint}
              </p>
            )}
          </div>
        )}
      </div>
    </BlockCard>
  );
}

type AttendantRow = { _id: Id<"teamMembers">; status: string; removedAt?: number | null; agentProfile?: { mode?: string } };

/** Container: fatos vivos (IA ativa, rascunho) e as mutations de sempre, uma por etapa. */
export function AtivarIaBlock({ block, ctx }: BlockProps<"ativarIa">) {
  const organizationId = ctx.organizationId as Id<"organizations"> | null;
  const sessionId = ctx.sessionId as Id<"onboardingSessions"> | null;
  const ed = useDraftEditor(ctx);
  const aiStatus = useQuery(api.aiSettings.getAiStatus, organizationId ? { organizationId } : "skip");
  const attendants = useQuery(api.aiSettings.listAttendants, organizationId ? { organizationId } : "skip") as AttendantRow[] | undefined;
  const setAiEnabled = useMutation(api.aiSettings.setAiEnabled);
  const apply = useMutation(api.onboardingSessions.applyOnboardingDraft);
  const updateProfile = useMutation(api.aiSettings.updateAgentProfile);

  const aiActive = aiStatus?.active ?? ctx.facts?.aiActive ?? block.aiActive;
  const live = ed.draft
    ? (buildBlock({ kind: "ativarIa" }, liveBlockContext(ed, aiActive)) as BlockOf<"ativarIa"> | null)
    : null;
  const state = live ?? block;
  const attendant = attendants?.find((a) => a.status === "active" && !a.removedAt) ?? attendants?.[0];
  const attendantMode = attendant?.agentProfile?.mode;
  const activeMode: ActivationMode | "classify" | null =
    attendantMode === "autopilot" ? "autopilot" : attendantMode === "classify" ? "classify" : attendant ? "suggest" : null;

  const deps = buildActivationDeps({
    organizationId: organizationId ?? "",
    sessionId: sessionId ?? "",
    expectedDraftHash: state.draftHash,
    errorMessage: mutationErrorMessage,
    setAiEnabled: async (a) => {
      if (!organizationId) throw new Error(t`A conversa ainda não está pronta. Tente em instantes.`);
      const result = await setAiEnabled({ ...a, organizationId });
      if (a.enabled) track("ai_enabled");
      return result;
    },
    applyDraft: async (a) => {
      if (!organizationId || !sessionId) throw new Error(t`A conversa ainda não está pronta. Tente em instantes.`);
      return (await apply({ ...a, organizationId, sessionId: sessionId })) as ApplyResult;
    },
    updateAgentProfile: (a) => updateProfile({ ...a, agentMemberId: a.agentMemberId as Id<"teamMembers"> }),
  });

  return (
    <AtivarIaView
      summary={state.summary}
      aiActive={aiActive}
      alreadyApplied={state.alreadyApplied}
      canApply={state.canApply}
      blockedCount={state.blockedCount}
      flaggedCount={state.flaggedCount}
      recommendedMode={block.recommendedMode}
      activeMode={activeMode}
      existingMode={attendantMode === "classify" ? "classify" : undefined}
      note={block.note}
      priorApplied={ctx.facts?.priorApplied === true}
      disabled={!organizationId || !sessionId}
      deps={deps}
      onActivated={() => ctx.sendEvent({ kind: "notify", what: "activated" })}
    />
  );
}
