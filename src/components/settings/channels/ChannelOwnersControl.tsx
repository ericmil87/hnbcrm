import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { AlertTriangle, Info, UserRoundCheck } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { usePermissions } from "@/hooks/usePermissions";
import { useOrgModules } from "@/hooks/useOrgModules";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { SearchInput } from "@/components/ui/SearchInput";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { mutationErrorMessage } from "@/lib/errors";
import { memberRoleLabel } from "@/lib/teamMembers";
import {
  MAX_CHANNEL_OWNERS,
  MEMBER_SCOPE_COPY,
  canEditChannelOwners,
  channelOwnerNotice,
  ownerCandidates,
  ownerNamesSummary,
  ownersToSave,
  resolveOwners,
  sameOwnerSet,
  toggleOwner,
  type ScopeMemberRow,
} from "@/lib/memberScopeUi";

interface ChannelOwnersControlProps {
  organizationId: Id<"organizations">;
  channelConfigId: Id<"channelConfigs">;
  channelName: string;
  /** `getChannelConfigs` devolve `[]` quando não há; servidor antigo pode não mandar. */
  ownerMemberIds?: readonly string[] | null;
}

type MemberRow = ScopeMemberRow & { type?: "human" | "ai" };

/**
 * "Responsáveis" de um número (Carteira por responsável). Só aparece para quem pode definir os
 * responsáveis (administrador/gerente com settings:manage); aparece com o módulo ligado ou não.
 */
export function ChannelOwnersControl({
  organizationId,
  channelConfigId,
  channelName,
  ownerMemberIds,
}: ChannelOwnersControlProps) {
  const { role, can } = usePermissions(organizationId);
  const canEdit = canEditChannelOwners(role, can("settings", "manage"));
  const { modules } = useOrgModules(organizationId);
  const members = useQuery(api.teamMembers.getTeamMembers, canEdit ? { organizationId } : "skip") as
    | MemberRow[]
    | undefined;
  const [open, setOpen] = useState(false);

  if (!canEdit) return null;

  const owners = resolveOwners(ownerMemberIds ?? [], members);
  const activeOwners = owners.filter((m) => !m.removed);
  const notice = channelOwnerNotice(modules.memberScope, activeOwners.length);

  return (
    <div className="mt-3 rounded-lg border border-border-subtle bg-surface-base p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <UserRoundCheck size={16} className="shrink-0 text-text-muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-sm text-text-primary">{MEMBER_SCOPE_COPY.ownersLabel}</p>
            {members === undefined && (ownerMemberIds?.length ?? 0) > 0 ? (
              <p className="text-xs text-text-muted"><Trans>Carregando…</Trans></p>
            ) : activeOwners.length === 0 ? (
              <p className="text-xs text-text-muted">{MEMBER_SCOPE_COPY.noOwners}</p>
            ) : (
              <div className="mt-0.5 flex min-w-0 items-center gap-2">
                <div className="flex shrink-0 items-center -space-x-2">
                  {activeOwners.slice(0, 3).map((m) => (
                    <Avatar
                      key={m._id}
                      name={m.name}
                      size="sm"
                      imageUrl={m.avatarUrl}
                      className="ring-2 ring-surface-base"
                    />
                  ))}
                </div>
                <span className="truncate text-xs text-text-secondary" title={activeOwners.map((m) => m.name).join(", ")}>
                  {ownerNamesSummary(activeOwners.map((m) => m.name))}
                </span>
              </div>
            )}
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)} aria-label={t`Escolher responsáveis pelo número ${channelName}`}>
          {activeOwners.length === 0 ? t`Escolher` : t`Alterar`}
        </Button>
      </div>

      {notice === "module_off" && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-text-muted">
          <Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{MEMBER_SCOPE_COPY.moduleOffHint}</span>
        </p>
      )}
      {notice === "no_owner" && (
        <p
          role="status"
          className="mt-2 flex items-start gap-1.5 rounded-lg border border-semantic-warning/40 bg-semantic-warning/10 px-2.5 py-2 text-xs text-text-secondary"
        >
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden="true" />
          <span>{MEMBER_SCOPE_COPY.noOwnerWarning}</span>
        </p>
      )}

      {open && (
        <ChannelOwnersModal
          channelConfigId={channelConfigId}
          channelName={channelName}
          initialIds={activeOwners.map((m) => m._id)}
          storedIds={(ownerMemberIds ?? []) as string[]}
          members={members}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function ChannelOwnersModal({
  channelConfigId,
  channelName,
  initialIds,
  storedIds,
  members,
  onClose,
}: {
  channelConfigId: Id<"channelConfigs">;
  channelName: string;
  initialIds: string[];
  /** Ids gravados no número (inclui membro removido): é contra eles que "sem mudança" é medido. */
  storedIds: string[];
  members: MemberRow[] | undefined;
  onClose: () => void;
}) {
  const setChannelOwners = useMutation(api.channelConfigs.setChannelOwners);
  const [draft, setDraft] = useState<string[]>(() => [...initialIds]);
  const [search, setSearch] = useState("");
  const [limited, setLimited] = useState(false);
  const [saving, setSaving] = useState(false);

  const candidates = ownerCandidates(members, search);
  const toSave = ownersToSave(draft, members);
  // Responsável removido da equipe ainda gravado: salvar a lista limpa precisa estar habilitado.
  const unchanged = sameOwnerSet(toSave, storedIds);
  const escolhidos = toSave.length;

  const toggle = (id: string) => {
    const result = toggleOwner(draft, id);
    setDraft(result.next);
    setLimited(result.limited);
  };

  const save = async () => {
    setSaving(true);
    try {
      await setChannelOwners({ channelConfigId, ownerMemberIds: toSave as Id<"teamMembers">[] });
      toast.success(MEMBER_SCOPE_COPY.saved);
      onClose();
    } catch (error) {
      toast.error(mutationErrorMessage(error, MEMBER_SCOPE_COPY.saveError));
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={MEMBER_SCOPE_COPY.pickerTitle}>
      <div className="space-y-3">
        <p className="text-sm text-text-secondary">
          <span className="font-medium text-text-primary">{channelName}</span>. {MEMBER_SCOPE_COPY.pickerHint}
        </p>
        <SearchInput
          value={search}
          onValueChange={setSearch}
          placeholder={t`Buscar pessoa da equipe`}
          ariaLabel={t`Buscar pessoa da equipe`}
          debounceMs={150}
        />
        <p className="text-xs text-text-muted tabular-nums" aria-live="polite">
          <Trans>{escolhidos} de {MAX_CHANNEL_OWNERS} escolhidos</Trans>
        </p>
        {limited && (
          <p role="alert" className="text-xs text-semantic-warning">
            {MEMBER_SCOPE_COPY.pickerLimit}
          </p>
        )}

        {members === undefined ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : candidates.length === 0 ? (
          <p className="py-4 text-sm text-text-muted">{MEMBER_SCOPE_COPY.pickerEmpty}</p>
        ) : (
          <ul className="max-h-[50dvh] space-y-0.5 overflow-y-auto overscroll-contain" aria-label={t`Pessoas da equipe`}>
            {candidates.map((m) => {
              const checked = draft.includes(m._id);
              const blocked = !checked && draft.length >= MAX_CHANNEL_OWNERS;
              return (
                <li key={m._id}>
                  <Checkbox
                    checked={checked}
                    disabled={blocked}
                    onChange={() => toggle(m._id)}
                    id={`owner-${channelConfigId}-${m._id}`}
                    containerClassName={cn(
                      "flex w-full min-h-11 items-center rounded-lg px-2 py-1.5 hover:bg-surface-sunken",
                      checked && "bg-brand-500/10"
                    )}
                    label={
                      <span className="flex min-w-0 items-center gap-3">
                        <Avatar name={m.name} size="sm" imageUrl={m.avatarUrl} />
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-text-primary">{m.name}</span>
                          <span className="block truncate text-xs text-text-muted">{memberRoleLabel(m)}</span>
                        </span>
                      </span>
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex gap-2 pt-2">
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={saving}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button className="flex-1" onClick={() => void save()} loading={saving} disabled={unchanged || members === undefined}>
            <Trans>Salvar</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
