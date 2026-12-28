import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router";
import { toast } from "sonner";
import { MessageSquare, Users } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { SectionCard } from "@/components/ui/SectionCard";
import { Spinner } from "@/components/ui/Spinner";
import type { AgendaLevel } from "@/lib/agendaAccess";
import { mutationErrorMessage } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";
import { SwitchRow } from "./SwitchRow";

export interface AgendaTeamMember {
  _id: string;
  name: string;
  level: AgendaLevel;
  canApprove: boolean;
  seesInbox: boolean;
}

function levelText(level: AgendaLevel): string {
  switch (level) {
    case "none":
      return t`Sem acesso à Agenda`;
    case "view_own":
      return t`Vê só a própria agenda`;
    case "view_all":
      return t`Vê a agenda toda`;
    case "edit":
      return t`Marca e aprova horários`;
    case "manage":
      return t`Marca, aprova e configura`;
  }
}

export interface AgendaTeamViewProps {
  members: readonly AgendaTeamMember[];
  /** `null` = todos que podem aprovar. */
  chosen: readonly string[] | null;
  onChange: (next: string[] | null) => void;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
}

/** Quem acessa a Agenda, com qual nível, e quem recebe os pedidos para aprovar. */
export function AgendaTeamView({ members, chosen, onChange, dirty, saving, onSave }: AgendaTeamViewProps) {
  const approvers = members.filter((m) => m.canApprove);
  const empty = chosen !== null && !approvers.some((m) => chosen.includes(m._id));
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border-subtle">
        {members.map((m) => (
          <li key={`acesso:${m._id}`} className="py-2.5">
            <p className="text-sm font-medium text-text-primary">{m.name}</p>
            <p className="text-caption text-text-secondary">{levelText(m.level)}</p>
            {m.level !== "none" && m.seesInbox && (
              <p className="mt-0.5 flex items-center gap-1 text-caption text-text-muted">
                <MessageSquare size={12} className="shrink-0" aria-hidden="true" />
                <Trans>Também vê as conversas dos clientes</Trans>
              </p>
            )}
          </li>
        ))}
      </ul>
      <Link to={TAB_ROUTES.team} className="flex min-h-11 w-fit items-center text-sm font-medium text-brand-500 underline">
        <Trans>Mudar acessos em Equipe</Trans>
      </Link>
      <div className="space-y-2 border-t border-border-subtle pt-4">
        <SwitchRow
          title={t`Avisar todos sobre pedidos para aprovar`}
          description={t`Desligado: só as pessoas escolhidas recebem o aviso. Quem pode aprovar continua vendo a fila de pendências.`}
          checked={chosen === null}
          disabled={saving}
          onChange={(all) => onChange(all ? null : approvers.map((m) => m._id))}
        />
        {chosen !== null && (
          <ul aria-label={t`Quem recebe os pedidos`}>
            {approvers.map((m) => (
              <li key={`avisa:${m._id}`}>
                <Checkbox
                  id={`avisa-${m._id}`}
                  containerClassName="flex min-h-11 items-center"
                  label={m.name}
                  checked={chosen.includes(m._id)}
                  disabled={saving}
                  onChange={(e) => onChange(e.target.checked ? [...chosen, m._id] : chosen.filter((x) => x !== m._id))}
                />
              </li>
            ))}
          </ul>
        )}
        {empty && <p role="alert" className="text-sm text-semantic-error"><Trans>Escolha ao menos uma pessoa.</Trans></p>}
        {dirty && (
          <Button type="button" loading={saving} disabled={empty} onClick={onSave}>
            <Trans>Salvar quem recebe</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}

const sameIds = (a: readonly string[] | null, b: readonly string[] | null) => (a === null || b === null ? a === b : a.length === b.length && a.every((x) => b.includes(x)));

export function AgendaTeamCard({ organizationId, notifyMemberIds }: { organizationId: Id<"organizations">; notifyMemberIds?: readonly string[] }) {
  const members = useQuery(api.schedulingConfig.listAgendaTeam, { organizationId });
  const update = useMutation(api.schedulingConfig.updateSettings);
  const [draft, setDraft] = useState<{ value: string[] | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const saved = notifyMemberIds ? [...notifyMemberIds] : null;
  const chosen = draft ? draft.value : saved;
  const save = async () => {
    setSaving(true);
    try {
      // Só quem ainda pode aprovar: quem perdeu a permissão some da lista e o servidor o recusaria.
      const valid = chosen === null ? null : chosen.filter((id) => members?.some((m) => m._id === id && m.canApprove));
      await update({ organizationId, patch: { approval: { notifyMemberIds: valid as Id<"teamMembers">[] | null } } });
      setDraft(null);
      toast.success(t`Alterações salvas`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar.`));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SectionCard title={t`Acesso da equipe`} description={t`Quem usa a Agenda e quem é avisado dos pedidos.`} icon={<Users size={20} aria-hidden="true" />}>
      {members === undefined ? (
        <div className="flex justify-center py-6"><Spinner /></div>
      ) : (
        <AgendaTeamView members={members} chosen={chosen} onChange={(value) => setDraft({ value })} dirty={draft !== null && !sameIds(draft.value, saved)} saving={saving} onSave={() => void save()} />
      )}
    </SectionCard>
  );
}
