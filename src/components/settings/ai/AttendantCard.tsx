import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Bot, FlaskConical } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { Select } from "@/components/ui/Select";
import { Card } from "@/components/ui/Card";
import { Button, buttonClassName } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePermissions } from "@/hooks/usePermissions";
import { TAB_ROUTES } from "@/lib/routes";
import { modeFromProfile, modeToPatch, type AttendantMode } from "@/lib/attendantConfig";
import { VOCAB } from "@/lib/vocab";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { PERSONAS } from "./aiTypes";
import { Attendant } from "../attendant/types";
import { AttendantModeSwitch } from "../attendant/AttendantModeSwitch";
import { AttendantSimulator } from "@/components/ai/AttendantSimulator";

// ── Atendente IA: criação em 1 toque, status, teste e modo ──

export function AttendantCard({ organizationId }: { organizationId: Id<"organizations"> }) {
  const attendants = useQuery(api.aiSettings.listAttendants, { organizationId }) as
    | Attendant[]
    | undefined;
  const createAttendant = useMutation(api.aiSettings.createAttendantOneClick);
  const [personaId, setPersonaId] = useState("");
  const [busy, setBusy] = useState(false);

  const handleCreate = async () => {
    setBusy(true);
    try {
      await createAttendant({
        organizationId,
        ...(personaId ? { personaId } : {}),
      });
      toast.success(t`Atendente IA criado em modo Sugerir respostas`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t`Não foi possível criar o atendente.`);
    } finally {
      setBusy(false);
    }
  };

  if (attendants === undefined) {
    return (
      <Card>
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      </Card>
    );
  }

  if (attendants.length === 0) {
    return (
      <Card>
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 shrink-0 rounded-full bg-ai-500/10 flex items-center justify-center">
            <Bot size={20} className="text-ai-400" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-lg font-semibold text-text-primary">{VOCAB.attendant.name}</h3>
            <p className="text-sm text-text-secondary mt-1 mb-4">
              <Trans>
                Nasce pronto: jeito de atender pelo seu ramo, o que a IA sabe do seu negócio a partir
                das suas respostas rápidas, horário comercial. Começa em <strong>Sugerir respostas</strong>: cada resposta vira uma resposta sugerida que sua
                equipe aprova antes de enviar. Funciona em canais WhatsApp oficiais (Meta).
              </Trans>
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                  <Trans>Jeito de atender</Trans>
                </label>
                <Select
                  className="w-auto"
                  value={personaId}
                  onValueChange={setPersonaId}
                  options={[
                    { value: "", label: t`Automática (pelo meu ramo)` },
                    ...PERSONAS.map((p) => ({ value: p.id, label: p.label })),
                  ]}
                />
              </div>
              <Button onClick={() => void handleCreate()} disabled={busy}>
                <Bot size={16} className="mr-1.5" />
                <Trans>Ativar atendente</Trans>
              </Button>
            </div>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <>
      {attendants.map((attendant) => (
        <AttendantStatus key={attendant._id} organizationId={organizationId} attendant={attendant} />
      ))}
    </>
  );
}

/** Status do atendente: nome, modo, funil dos leads novos, teste da IA e troca de modo. */
function AttendantStatus({
  organizationId,
  attendant,
}: {
  organizationId: Id<"organizations">;
  attendant: Attendant;
}) {
  const navigate = useNavigate();
  const { modules } = useOrgModules(organizationId);
  const { can } = usePermissions(organizationId);
  const canManage = can("settings", "manage");
  const metrics = useQuery(api.aiSettings.getAttendantMetrics, { organizationId, agentMemberId: attendant._id });
  const updateProfile = useMutation(api.aiSettings.updateAgentProfile);
  const aiStatus = useQuery(api.aiSettings.getAiStatus, { organizationId });
  const aiActive = aiStatus?.active === true;
  const [showSimulator, setShowSimulator] = useState(false);
  const profile = attendant.agentProfile;
  const mode = modeFromProfile(profile);
  const isAutopilot = mode === "autopilot";
  const isClassify = mode === "classify";
  const boardId = profile.pipelineConfig?.boardId;
  const boards = useQuery(api.boards.getBoards, boardId ? { organizationId } : "skip") as
    | { _id: Id<"boards">; name: string }[]
    | undefined;
  const stages = useQuery(api.boards.getStages, boardId ? { boardId } : "skip") as
    | { _id: Id<"stages">; name: string }[]
    | undefined;
  const boardName = boards?.find((b) => b._id === boardId)?.name;
  const stageName = stages?.find((s) => s._id === profile.pipelineConfig?.initialStageId)?.name;
  const boardLabel = boardName ?? "…";
  const stageLabel = stageName ?? t`primeira etapa`;

  const changeMode = async (next: AttendantMode) => {
    try {
      await updateProfile({ agentMemberId: attendant._id, patch: modeToPatch(next) });
      toast.success(
        next === "suggest"
          ? t`Voltou para Sugerir respostas`
          : next === "classify"
            ? t`Só classificar ativado. A IA classifica e move de etapa; a equipe responde`
            : t`Responder sozinha ativado. As respostas saem sem revisão`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t`Não foi possível alterar o modo.`);
    }
  };

  const earlyAutopilot = async () => {
    try {
      await updateProfile({
        agentMemberId: attendant._id,
        patch: modeToPatch("autopilot"),
        autopilotRiskAck: true,
      });
      toast.success(t`Responder sozinha ativado antes da hora. As respostas saem sem revisão`);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t`Não foi possível ativar Responder sozinha.`);
      return false;
    }
  };

  return (
    <Card>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="flex items-start gap-3 min-w-0">
          <div className="h-10 w-10 shrink-0 rounded-full bg-ai-500/10 flex items-center justify-center">
            <Bot size={20} className="text-ai-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-lg font-semibold text-text-primary">{attendant.name}</h3>
              <Badge variant={isAutopilot ? "warning" : isClassify ? "default" : "info"}>
                {isAutopilot
                  ? VOCAB.attendant.modeAuto
                  : isClassify
                    ? VOCAB.attendant.modeClassify
                    : VOCAB.attendant.modeSuggest}
              </Badge>
            </div>
            <p className="text-sm text-text-secondary mt-1">
              {isAutopilot
                ? t`Responde clientes sozinha e chama a equipe quando precisa.`
                : isClassify
                  ? VOCAB.attendant.modeClassifyHint
                  : t`Sugere respostas que sua equipe revisa e envia: nada sai sozinho.`}
            </p>
            {boardId ? (
              <button
                type="button"
                onClick={() => navigate(`${TAB_ROUTES.board}?board=${boardId}`)}
                className="mt-1.5 block text-left text-xs text-text-muted hover:text-brand-500 transition-colors"
              >
                <Trans>
                  Leads novos caem em: <span className="font-medium text-text-secondary">{boardLabel}</span> → <span className="font-medium text-text-secondary">{stageLabel}</span>
                </Trans>
              </button>
            ) : (
              <p className="mt-1.5 text-xs text-text-muted"><Trans>Leads novos caem no funil padrão.</Trans></p>
            )}
            {modules.metaMessaging && !isClassify && profile.disclosureMode === "on_demand" && (
              <p className="mt-1.5 text-xs text-text-muted">
                <Trans>
                  No Instagram e no Messenger a divulgação sob demanda depende de o cliente perguntar; considere
                  "sempre" para esses canais.
                </Trans>
              </p>
            )}
          </div>
        </div>
        {aiStatus !== undefined && !aiActive ? (
          <div className="rounded-card border border-border bg-surface-raised p-3 sm:max-w-xs">
            <p className="text-sm font-medium text-text-primary"><Trans>Ative a IA para testar o atendente</Trans></p>
            <p className="mt-1 text-xs text-text-muted"><Trans>O teste só roda com a IA ativa e os termos aceitos.</Trans></p>
            <Link
              to={`${TAB_ROUTES.settings}?secao=ai`}
              className={`${buttonClassName("secondary", "md")} mt-2 min-h-11`}
            >
              <Trans>Ir para a ativação da IA</Trans>
            </Link>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setShowSimulator(true)} disabled={aiStatus === undefined}>
            <FlaskConical size={15} className="mr-1.5" />
            <Trans>Testar a IA</Trans>
          </Button>
        )}
      </div>

      <div className="mt-4">
        <AttendantModeSwitch
          value={mode}
          onChange={(next) => void changeMode(next)}
          metrics={metrics}
          earlyAckAt={profile.autopilotEarlyAck?.acceptedAt}
          disabled={!canManage}
          onEarlyAutopilot={canManage ? earlyAutopilot : undefined}
          allowClassify
        />
        {!canManage && (
          <p className="mt-2 text-xs text-text-muted"><Trans>Só quem gerencia as configurações pode trocar o modo.</Trans></p>
        )}
        {(isAutopilot || (!isClassify && metrics?.autopilotUnlocked)) && (
          <p className="mt-2 text-xs text-text-muted">
            <Trans>
              Em Responder sozinha, considere definir um horário de atendimento (
              <Link to={`${TAB_ROUTES.settings}?secao=ai-attendant`} className="font-medium text-brand-500 hover:text-brand-400">
                Jeito de atender
              </Link>
              ) se não quiser envios de madrugada.
            </Trans>
          </p>
        )}
      </div>

      {showSimulator && (
        <AttendantSimulator
          variant="modal"
          metaEnabled={modules.metaMessaging}
          organizationId={organizationId}
          agentMemberId={attendant._id}
          onClose={() => setShowSimulator(false)}
        />
      )}
    </Card>
  );
}
