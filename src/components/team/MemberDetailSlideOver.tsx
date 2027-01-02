import { Tooltip } from "@/components/ui/Tooltip";
import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { useReportsAccess } from "@/hooks/useReportsAccess";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { toast } from "sonner";
import { SlideOver } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Avatar } from "@/components/ui/Avatar";
import { AvatarUpload } from "@/components/ui/AvatarUpload";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { MemberReportLink } from "./MemberReportLink";
import { PermissionsEditor } from "./PermissionsEditor";
import { useOrgModules } from "@/hooks/useOrgModules";
import {
  type Permissions,
  type Role,
  DEFAULT_PERMISSIONS,
  resolvePermissions,
} from "../../../convex/lib/permissions";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { isPendingMember } from "@/lib/teamMembers";
import { WizardInviteResults, type InviteOutcome } from "@/components/onboarding/WizardInviteResults";
import {
  Pencil, Trash2, RotateCcw, Save, X,
  Key, Plus, Copy, Check, Eye, EyeOff, ShieldAlert, Ban, RefreshCw,
  Send,
} from "lucide-react";
import { track } from "@/lib/analytics";
import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface TeamMember {
  _id: Id<"teamMembers">;
  name: string;
  email?: string;
  role: string;
  type: string;
  status: string;
  /** Vínculo com a org encerrado (backend: `removedAt` ou `status` legado). */
  removed?: boolean;
  userId?: Id<"users"> | null;
  pending?: boolean;
  capabilities?: string[];
  permissions?: Permissions | null;
  mustChangePassword?: boolean;
  invitedBy?: Id<"teamMembers"> | null;
  avatarFileId?: Id<"files"> | null;
  avatarUrl?: string | null;
  /** Ausente = quem abriu não vê o cadastro da equipe (`team:view`): sem data nem permissões. */
  createdAt?: number;
}

interface MemberDetailSlideOverProps {
  open: boolean;
  onClose: () => void;
  member: TeamMember | null;
  organizationId: Id<"organizations">;
  /** Whether the current user has team manage permission */
  canManage: boolean;
  /** The current user's member id (to prevent self-removal) */
  currentMemberId?: Id<"teamMembers">;
  /** Só admin cria chave de API para outro membro; os demais só para si. */
  canCreateKeysForOthers?: boolean;
}

const ROLE_LABELS: Record<string, string> = defineCopy(() => ({
  admin: t`Administrador`,
  manager: t`Gerente`,
  agent: t`Atendente`,
  ai: t`IA`,
}));

const STATUS_LABELS: Record<string, string> = defineCopy(() => ({
  active: t`Ativo`,
  busy: t`Ocupado`,
  inactive: t`Removido`,
  pending: t`Convite antigo`,
}));

export function MemberDetailSlideOver({
  open,
  onClose,
  member,
  organizationId,
  canManage,
  currentMemberId,
  canCreateKeysForOthers = false,
}: MemberDetailSlideOverProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState<Role>("agent");
  const [editPermissions, setEditPermissions] = useState<Permissions>(DEFAULT_PERMISSIONS.agent);
  const [customPermissions, setCustomPermissions] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const { modules } = useOrgModules(organizationId);

  // API key state (for AI agents)
  const [showNewKey, setShowNewKey] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [newKeyValue, setNewKeyValue] = useState<string | null>(null);
  const [keyCopied, setKeyCopied] = useState(false);
  const [keyRevealed, setKeyRevealed] = useState(false);
  const [revokeKeyId, setRevokeKeyId] = useState<Id<"apiKeys"> | null>(null);

  const updateMember = useMutation(api.teamMembers.updateTeamMember);
  const updateMemberAvatar = useMutation(api.teamMembers.updateMemberAvatar);
  const removeMember = useMutation(api.teamMembers.removeTeamMember);
  const reactivateMember = useMutation(api.teamMembers.reactivateTeamMember);
  const inviteHuman = useAction(api.nodeActions.inviteHumanMember);
  const [isResending, setIsResending] = useState(false);
  // Resultado do reenvio (tem senha temporária) — só em memória.
  const [resendOutcome, setResendOutcome] = useState<InviteOutcome | null>(null);
  const createApiKeyAction = useAction(api.nodeActions.createApiKey);
  const revokeApiKeyMutation = useMutation(api.apiKeys.revokeApiKey);

  // Fetch API keys for AI agents
  const apiKeys = useQuery(
    api.apiKeys.getApiKeysForMember,
    member && member.type === "ai"
      ? { organizationId, teamMemberId: member._id }
      : "skip"
  );

  const reportsAccess = useReportsAccess(open && member ? organizationId : null);

  if (!member) return null;

  const criadoEm = member.createdAt === undefined
    ? null
    : new Date(member.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" });
  const nomeMembro = member.name;

  const isSelf = currentMemberId === member._id;
  const isInactive = member.removed === true || member.status === "inactive";
  // Convite antigo sem conta — só vira acesso se o convite for reenviado.
  const isPending = !isInactive && isPendingMember(member);
  const displayStatus = isInactive ? "inactive" : isPending ? "pending" : member.status;
  const resolvedPermissions = resolvePermissions(
    member.role as Role,
    member.permissions as Permissions | undefined
  );

  const startEditing = () => {
    setEditName(member.name);
    setEditRole(member.role as Role);
    const hasCustom = !!member.permissions;
    setCustomPermissions(hasCustom);
    setEditPermissions(
      hasCustom
        ? { ...(member.permissions as Permissions) }
        : { ...DEFAULT_PERMISSIONS[member.role as Role] }
    );
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await updateMember({
        teamMemberId: member._id,
        name: editName.trim() || undefined,
        role: editRole !== member.role ? editRole : undefined,
        // Só reenvia permissões que MUDARAM: o servidor valida o objeto
        // inteiro contra as permissões de quem edita, e reenviar as antigas
        // (dadas por um admin) impedia um gerente de só renomear o membro.
        permissions:
          customPermissions &&
          JSON.stringify(editPermissions) !== JSON.stringify(member.permissions ?? null)
            ? editPermissions
            : undefined,
      });
      toast.success(t`Membro atualizado!`);
      setIsEditing(false);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível atualizar o membro.`));
    } finally {
      setIsSaving(false);
    }
  };

  const handleRemove = async () => {
    try {
      await removeMember({ teamMemberId: member._id });
      toast.success(t`Membro removido.`);
      onClose();
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível remover o membro.`));
    }
  };

  const handleResendInvite = async () => {
    if (!member.email) return;
    setIsResending(true);
    try {
      const result = await inviteHuman({
        organizationId,
        name: member.name,
        email: member.email,
        role: member.role === "admin" || member.role === "manager" ? member.role : "agent",
      });
      const kind = result.isNewUser ? "new" : result.reactivated ? "reactivated" : "existing";
      setResendOutcome({
        key: member._id,
        name: member.name,
        email: member.email,
        kind,
        tempPassword: result.tempPassword,
        emailSent: result.emailSent,
        pendingPasswordChange: !result.isNewUser && result.pendingPasswordChange,
      });
      toast.success(
        kind === "new" ? t`Convite reenviado.` : t`${nomeMembro} já tinha conta e entrou na organização.`
      );
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível reenviar o convite.`));
    } finally {
      setIsResending(false);
    }
  };

  const handleReactivate = async () => {
    try {
      await reactivateMember({ teamMemberId: member._id });
      toast.success(t`Membro reativado!`);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível reativar o membro.`));
    }
  };

  const handleRoleChange = (newRole: Role) => {
    setEditRole(newRole);
    if (!customPermissions) {
      setEditPermissions(DEFAULT_PERMISSIONS[newRole]);
    }
  };

  const handleCreateApiKey = async () => {
    if (!newKeyName.trim()) return;
    setCreatingKey(true);
    try {
      const result = await createApiKeyAction({
        organizationId,
        teamMemberId: member._id,
        name: newKeyName.trim(),
      });
      setNewKeyValue(result.apiKey);
      track("api_key_created");
      setNewKeyName("");
      toast.success(t`Chave API criada!`);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível criar a chave de integração.`));
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeApiKey = async () => {
    if (!revokeKeyId) return;
    try {
      await revokeApiKeyMutation({ apiKeyId: revokeKeyId, organizationId });
      toast.success(t`Chave API revogada!`);
      setRevokeKeyId(null);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível revogar a chave.`));
    }
  };

  const handleCopyKey = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setKeyCopied(true);
    toast.success(t`Copiado!`);
    setTimeout(() => setKeyCopied(false), 2000);
  };

  const handleCloseNewKey = () => {
    setNewKeyValue(null);
    setKeyRevealed(false);
    setKeyCopied(false);
    setShowNewKey(false);
  };

  const slugify = (text: string) =>
    text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case "admin": return "brand" as const;
      case "manager": return "info" as const;
      case "agent": return "success" as const;
      case "ai": return "warning" as const;
      default: return "default" as const;
    }
  };

  const getStatusBadgeVariant = (status: string) => {
    switch (status) {
      case "active": return "success" as const;
      case "busy": return "warning" as const;
      case "inactive": return "error" as const;
      default: return "default" as const;
    }
  };

  return (
    <>
      <SlideOver open={open} onClose={onClose} title={t`Detalhes do Membro`}>
        <div className="p-4 md:p-6 space-y-6">
          {/* Member header */}
          <div className="flex items-center gap-4">
            <AvatarUpload
              currentPhotoUrl={member.avatarUrl}
              initials={member.name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2)}
              organizationId={organizationId}
              fileType="member_avatar"
              teamMemberId={member._id}
              onPhotoChange={(fileId) => {
                updateMemberAvatar({ teamMemberId: member._id, avatarFileId: fileId });
              }}
              disabled={!canManage && currentMemberId !== member._id}
              size="lg"
            />
            <div className="flex-1 min-w-0">
              {isEditing ? (
                <Input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder={t`Nome do membro`}
                />
              ) : (
                <>
                  <h3 className="text-lg font-semibold text-text-primary truncate">
                    {member.name}
                  </h3>
                  {member.email && (
                    <p className="text-sm text-text-secondary truncate">
                      {member.email}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Info badges */}
          <div className="flex flex-wrap gap-2">
            <Badge variant={getRoleBadgeVariant(isEditing ? editRole : member.role)}>
              {ROLE_LABELS[isEditing ? editRole : member.role] || member.role}
            </Badge>
            <Badge variant={member.type === "ai" ? "warning" : "info"}>
              {member.type === "ai" ? t`IA` : t`Humano`}
            </Badge>
            <Badge variant={getStatusBadgeVariant(displayStatus)}>
              {STATUS_LABELS[displayStatus] || displayStatus}
            </Badge>
          </div>

          <MemberReportLink access={reportsAccess} member={member} />

          {/* Role selector (edit mode, human only) */}
          {isEditing && member.type === "human" && (
            <div>
              <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                <Trans>Função</Trans>
              </label>
              <div className="flex flex-wrap gap-2">
                {(["agent", "manager", "admin"] as Role[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => handleRoleChange(r)}
                    className={cn(
                      "px-3 py-2 rounded-full text-sm font-medium transition-colors min-h-[44px]",
                      editRole === r
                        ? "bg-brand-600 text-white"
                        : "bg-surface-raised text-text-secondary hover:bg-surface-overlay border border-border-subtle"
                    )}
                  >
                    {ROLE_LABELS[r]}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Permissions section */}
          {isEditing ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-text-secondary">
                  <Trans>Personalizar permissões</Trans>
                </span>
                <Switch
                  checked={customPermissions}
                  onCheckedChange={setCustomPermissions}
                  label={t`Personalizar permissões`}
                  hideLabel
                />
              </div>

              <PermissionsEditor
                value={editPermissions}
                onChange={setEditPermissions}
                role={editRole}
                disabled={!customPermissions}
                catalogEnabled={modules.catalog}
              />
            </div>
          ) : criadoEm && (
            <div>
              <PermissionsEditor
                value={resolvedPermissions}
                onChange={() => {}}
                role={member.role as Role}
                disabled
                catalogEnabled={modules.catalog}
              />
            </div>
          )}

          {/* API Keys section (AI agents only) */}
          {member.type === "ai" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Key size={16} className="text-brand-500" />
                  <span className="text-sm font-semibold text-text-primary"><Trans>Chaves API</Trans></span>
                </div>
                {canManage && (canCreateKeysForOthers || currentMemberId === member._id) && !newKeyValue && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewKeyName(slugify(member.name));
                      setShowNewKey(true);
                    }}
                    className="flex items-center gap-1 text-xs font-medium text-brand-500 hover:text-brand-400 transition-colors"
                  >
                    <Plus size={14} />
                    <Trans>Nova Chave</Trans>
                  </button>
                )}
              </div>

              {/* New key creation form */}
              {showNewKey && !newKeyValue && (
                <div className="p-3 bg-surface-sunken rounded-lg border border-border space-y-3">
                  <Input
                    label={t`Nome da Chave`}
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder={slugify(member.name)}
                  />
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => { setShowNewKey(false); setNewKeyName(""); }}
                      className="flex-1"
                    >
                      <Trans>Cancelar</Trans>
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleCreateApiKey}
                      disabled={creatingKey || !newKeyName.trim()}
                      className="flex-1"
                    >
                      {creatingKey ? t`Criando...` : t`Criar Chave`}
                    </Button>
                  </div>
                </div>
              )}

              {/* Newly created key reveal */}
              {newKeyValue && (
                <div className="p-3 bg-surface-sunken rounded-lg border border-semantic-success/30 space-y-3">
                  <div className="flex items-center gap-2 text-semantic-success">
                    <Check size={16} />
                    <span className="text-sm font-medium"><Trans>Chave criada!</Trans></span>
                  </div>
                  <div className="flex items-center gap-2 bg-surface-base border border-border rounded-lg p-2">
                    <code className="flex-1 text-xs font-mono text-text-primary break-all select-all">
                      {keyRevealed ? newKeyValue : newKeyValue.slice(0, 10) + "\u2022".repeat(20) + newKeyValue.slice(-4)}
                    </code>
                    <Tooltip content={keyRevealed ? t`Ocultar chave` : t`Mostrar chave`}>
                      <button
                        aria-label={keyRevealed ? t`Ocultar chave` : t`Mostrar chave`}
                        onClick={() => setKeyRevealed(!keyRevealed)}
                        className="flex-shrink-0 p-1 rounded text-text-muted hover:text-text-primary transition-colors"
                      >
                        {keyRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </Tooltip>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => handleCopyKey(newKeyValue)}
                    className="w-full"
                  >
                    {keyCopied ? <Check size={14} /> : <Copy size={14} />}
                    {keyCopied ? t`Copiada!` : t`Copiar Chave`}
                  </Button>
                  <div className="flex gap-2 items-start text-xs text-semantic-warning bg-semantic-warning/5 border border-semantic-warning/20 rounded-lg p-2">
                    <ShieldAlert size={14} className="flex-shrink-0 mt-0.5" />
                    <span><Trans>Salve em local seguro. Não será exibida novamente.</Trans></span>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleCloseNewKey}
                    className="w-full"
                  >
                    <Trans>Fechar</Trans>
                  </Button>
                </div>
              )}

              {/* Existing keys list */}
              {apiKeys && apiKeys.length > 0 && !newKeyValue && (
                <div className="space-y-2">
                  {apiKeys.map((key: any) => {
                    const criadaEm = new Date(key.createdAt).toLocaleDateString("pt-BR");
                    const usadaEm = key.lastUsed ? new Date(key.lastUsed).toLocaleDateString("pt-BR") : "";
                    return (
                    <div
                      key={key._id}
                      className={cn(
                        "flex items-center justify-between p-2.5 rounded-lg border",
                        key.isActive
                          ? "bg-surface-sunken border-border"
                          : "border-border-subtle opacity-60"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-text-primary truncate">
                            {key.name}
                          </span>
                          {!key.isActive && (
                            <Badge variant="error"><Trans>Revogada</Trans></Badge>
                          )}
                          {key.expiresAt && key.expiresAt < Date.now() && key.isActive && (
                            <Badge variant="warning"><Trans>Expirada</Trans></Badge>
                          )}
                        </div>
                        <p className="text-xs text-text-muted mt-0.5">
                          <Trans>Criada em {criadaEm}</Trans>
                          {key.lastUsed && (
                            <Trans> · Usada {usadaEm}</Trans>
                          )}
                        </p>
                      </div>
                      {canManage && key.isActive && (
                        <Tooltip content={t`Revogar chave`}>
                          <button
                            aria-label={t`Revogar chave`}
                            onClick={() => setRevokeKeyId(key._id)}
                            className="flex-shrink-0 p-1.5 rounded-md text-text-muted hover:text-semantic-error hover:bg-semantic-error/10 transition-colors"
                          >
                            <Ban size={14} />
                          </button>
                        </Tooltip>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}

              {apiKeys && apiKeys.length === 0 && !showNewKey && !newKeyValue && (
                <p className="text-xs text-text-muted text-center py-2">
                  <Trans>Nenhuma chave API criada.</Trans>
                </p>
              )}
            </div>
          )}

          {/* Metadata */}
          <div className="text-xs text-text-muted space-y-1 pt-2 border-t border-border-subtle">
            {criadoEm && (
              <p>
                <Trans>Criado em {criadoEm}</Trans>
              </p>
            )}
            {member.mustChangePassword && (
              <p className="text-semantic-warning">
                <Trans>Aguardando troca de senha</Trans>
              </p>
            )}
          </div>

          {/* Action buttons */}
          {canManage && (
            <div className="space-y-2 pt-2">
              {isEditing ? (
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    onClick={cancelEditing}
                    className="flex-1"
                  >
                    <X size={16} />
                    <Trans>Cancelar</Trans>
                  </Button>
                  <Button
                    onClick={handleSave}
                    disabled={isSaving}
                    className="flex-1"
                  >
                    <Save size={16} />
                    {isSaving ? t`Salvando...` : t`Salvar`}
                  </Button>
                </div>
              ) : (
                <>
                  {isPending && (
                    <div className="space-y-2 p-3 rounded-lg bg-surface-sunken border border-border">
                      <p className="text-sm text-text-secondary">
                        <Trans>Convite antigo: esta pessoa ainda não tem acesso. Reenvie o convite para
                        criar a conta (ou vincular a conta que já existe), ou remova o membro.</Trans>
                      </p>
                      <Button
                        variant="primary"
                        onClick={handleResendInvite}
                        disabled={isResending || !member.email}
                        className="w-full"
                      >
                        <Send size={16} />
                        {isResending ? t`Enviando...` : t`Reenviar convite`}
                      </Button>
                    </div>
                  )}
                  {resendOutcome && <WizardInviteResults outcomes={[resendOutcome]} />}

                  <Button
                    variant="secondary"
                    onClick={startEditing}
                    className="w-full"
                  >
                    <Pencil size={16} />
                    <Trans>Editar membro</Trans>
                  </Button>

                  {isInactive ? (
                    <Button
                      variant="ghost"
                      onClick={handleReactivate}
                      className="w-full"
                    >
                      <RotateCcw size={16} />
                      <Trans>Reativar membro</Trans>
                    </Button>
                  ) : (
                    !isSelf && (
                      <Button
                        variant="danger"
                        onClick={() => setShowRemoveConfirm(true)}
                        className="w-full"
                      >
                        <Trash2 size={16} />
                        <Trans>Remover membro</Trans>
                      </Button>
                    )
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </SlideOver>

      <ConfirmDialog
        open={showRemoveConfirm}
        onClose={() => setShowRemoveConfirm(false)}
        onConfirm={handleRemove}
        title={t`Remover membro`}
        description={t`Remover ${nomeMembro} da equipe? O acesso a esta organização (e às chaves API do membro) é cortado na hora. O histórico fica, e dá para reativar depois.`}
        confirmLabel={t`Remover`}
        variant="danger"
      />

      <ConfirmDialog
        open={!!revokeKeyId}
        onClose={() => setRevokeKeyId(null)}
        onConfirm={handleRevokeApiKey}
        title={t`Revogar Chave API`}
        description={t`Esta ação é irreversível. Qualquer integração usando esta chave parará de funcionar imediatamente.`}
        confirmLabel={t`Revogar`}
        variant="danger"
      />
    </>
  );
}
