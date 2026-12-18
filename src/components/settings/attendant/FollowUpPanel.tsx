import { t } from "@lingui/core/macro";
import { SectionCard } from "@/components/ui/SectionCard";
import { followUpErrors, isClassifyMode, followUpFromProfile, followUpToPatch } from "@/lib/attendantConfig";
import { VOCAB } from "@/lib/vocab";
import type { Id } from "../../../../convex/_generated/dataModel";
import { FollowUpForm } from "./FollowUpForm";
import { ClassifyNotApplicableNote } from "./fields";
import { AttendantPanelFrame, SaveBar, usePanelSave, type ReadyProfileCtx } from "./AttendantPanelFrame";
import { useFormDraft } from "./useAttendantProfile";

function Body({ ctx }: { ctx: ReadyProfileCtx }) {
  const followUp = useFormDraft(followUpFromProfile(ctx.profile));
  const classify = isClassifyMode(ctx.profile.mode);
  const errors = followUpErrors(followUp.value);
  const { dirty, saving, onSave, onDiscard, guardDialog } = usePanelSave(
    [{ dirty: followUp.dirty, errors, patch: () => followUpToPatch(followUp.value), reset: followUp.reset }],
    ctx.save,
  );
  return (
    <>
      <SectionCard
        title={VOCAB.followUp.many}
        description={t`O que a IA faz quando chega a hora de um follow-up que ela mesma marcou. No dia, ela relê a conversa: se o assunto já foi resolvido, não manda nada.`}
      >
        {classify ? (
          <ClassifyNotApplicableNote message={t`Não se aplica no modo Só classificar: a IA não responde ao cliente e não marca nem executa follow-ups. Um follow-up já marcado antes vira tarefa da equipe no vencimento.`} />
        ) : (
          <FollowUpForm
            value={followUp.value}
            onChange={followUp.setValue}
            disabled={!ctx.canManage || saving}
            errors={errors}
            isAutopilot={ctx.profile.mode === "autopilot"}
          />
        )}
      </SectionCard>
      {guardDialog}
      <SaveBar dirty={dirty} saving={saving} onSave={() => void onSave()} onDiscard={onDiscard} />
    </>
  );
}

/** Painel `ai-followup`. */
export function FollowUpPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  return (
    <AttendantPanelFrame organizationId={organizationId}>{(ctx) => <Body ctx={ctx} />}</AttendantPanelFrame>
  );
}
