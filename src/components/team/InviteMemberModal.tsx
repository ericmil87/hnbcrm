import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { PermissionsEditor } from "./PermissionsEditor";
import { useOrgModules } from "@/hooks/useOrgModules";
import {
  type Permissions,
  type Role,
  AGENDA_ONLY_PERMISSIONS,
  DEFAULT_PERMISSIONS,
} from "../../../convex/lib/permissions";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import {
  User,
  Bot,
  Copy,
  Check,
  Eye,
  EyeOff,
  ShieldAlert,
  MailWarning,
  Key,
  Sparkles,
} from "lucide-react";
import { track } from "@/lib/analytics";
import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface InviteMemberModalProps {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
  /** Só admin cria chave de API para outro membro (o servidor recusa os demais). */
  canCreateKeysForOthers?: boolean;
}

type MemberType = "human" | "ai";
type Step = "type" | "form" | "result";

const isAgendaOnly = (p: Permissions) => (Object.keys(AGENDA_ONLY_PERMISSIONS) as Array<keyof Permissions>).every((k) => p[k] === AGENDA_ONLY_PERMISSIONS[k]);

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */
const HUMAN_ROLES: { value: Role; label: string; desc: string }[] = defineCopy(() => [
  { value: "agent", label: t`Atendente`, desc: "Acesso básico a leads e contatos" },
  { value: "manager", label: t`Gerente`, desc: "Gerencia leads, equipe e relatórios" },
  { value: "admin", label: t`Administrador`, desc: "Acesso total a toda organização" },
]);
/* eslint-enable lingui/no-unlocalized-strings */

export function InviteMemberModal({
  open,
  onClose,
  organizationId,
  canCreateKeysForOthers = true,
}: InviteMemberModalProps) {
  const [step, setStep] = useState<Step>("type");
  const [memberType, setMemberType] = useState<MemberType>("human");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("agent");
  const [customPermissions, setCustomPermissions] = useState(false);
  const [permissions, setPermissions] = useState<Permissions>(DEFAULT_PERMISSIONS.agent);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { modules } = useOrgModules(organizationId);

  // Result state
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [resultApiKey, setResultApiKey] = useState<string | null>(null);
  const [resultMemberName, setResultMemberName] = useState<string>("");
  const [resultEmail, setResultEmail] = useState<string>("");
  const [resultEmailSent, setResultEmailSent] = useState<boolean | undefined>(undefined);
  // Desfecho do convite humano: conta nova (com senha), conta que já existia
  // (senha intacta) ou membro removido que voltou.
  const [resultOutcome, setResultOutcome] = useState<"new" | "existing" | "reactivated" | null>(null);
  // Conta existente que ainda não trocou a senha temporária de outro convite:
  // não entra "com a senha de sempre" — entra com a temporária que já recebeu.
  const [resultPendingPassword, setResultPendingPassword] = useState(false);
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);

  // AI agent fields
  const [generateApiKey, setGenerateApiKey] = useState(true);

  const inviteHuman = useAction(api.nodeActions.inviteHumanMember);
  const createAiMember = useMutation(api.teamMembers.createTeamMember);
  const createApiKey = useAction(api.nodeActions.createApiKey);

  const agendaOnly = customPermissions && role === "agent" && isAgendaOnly(permissions);
  const handleRoleChange = (newRole: Role) => {
    setRole(newRole);
    setPermissions(DEFAULT_PERMISSIONS[newRole]);
    // Saiu do "Só agenda": volta ao padrão do papel (senão as permissões do perfil iriam no convite).
    if (agendaOnly) setCustomPermissions(false);
  };

  /** Atalho "Só agenda": papel Atendente com as permissões do perfil (sem conversas, leads, tarefas nem relatórios). */
  const chooseAgendaOnly = () => {
    setRole("agent");
    setPermissions({ ...AGENDA_ONLY_PERMISSIONS });
    setCustomPermissions(true);
  };

  const handleSelectType = (type: MemberType) => {
    setMemberType(type);
    if (type === "ai") {
      setRole("ai");
      setPermissions(DEFAULT_PERMISSIONS.ai);
    } else {
      setRole("agent");
      setPermissions(DEFAULT_PERMISSIONS.agent);
    }
    setStep("form");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setIsSubmitting(true);
    try {
      if (memberType === "human") {
        if (!email.trim()) {
          toast.error(t`E-mail é obrigatório para membros humanos.`);
          setIsSubmitting(false);
          return;
        }
        const result = await inviteHuman({
          organizationId,
          name: name.trim(),
          email: email.trim(),
          role: role as "admin" | "manager" | "agent",
          permissions: customPermissions ? permissions : undefined,
        });

        setResultMemberName(name.trim());
        setTempPassword(result.tempPassword ?? null);
        setResultEmail(email.trim());
        setResultEmailSent(result.emailSent);
        track("member_invited");
        const outcome = result.isNewUser ? "new" : result.reactivated ? "reactivated" : "existing";
        setResultOutcome(outcome);
        setResultPendingPassword(!result.isNewUser && result.pendingPasswordChange);
        setStep("result");
        const nomeMembro = name.trim();
        toast.success(
          outcome === "new"
            ? t`Convite criado`
            : outcome === "reactivated"
              ? t`Acesso de ${nomeMembro} reativado.`
              : t`${nomeMembro} já tinha conta e entrou na organização.`
        );
      } else {
        // Create AI agent
        const teamMemberId = await createAiMember({
          organizationId,
          name: name.trim(),
          role: "ai",
          type: "ai",
          permissions: customPermissions ? permissions : undefined,
        });

        // Auto-generate API key if requested
        if (generateApiKey && canCreateKeysForOthers) {
          const keyName = slugify(name.trim());
          const keyResult = await createApiKey({
            organizationId,
            teamMemberId,
            name: keyName,
          });
          setResultApiKey(keyResult.apiKey);
          track("api_key_created");
        }

        setResultMemberName(name.trim());
        setStep("result");
        toast.success(t`Agente de IA criado`);
      }
    } catch (error) {
      // Recusas do servidor vêm como ConvexError (legíveis também em produção)
      toast.error(mutationErrorMessage(error, t`Não foi possível adicionar o membro.`));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success(t`Copiado`);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleClose = () => {
    setStep("type");
    setMemberType("human");
    setName("");
    setEmail("");
    setRole("agent");
    setCustomPermissions(false);
    setPermissions(DEFAULT_PERMISSIONS.agent);
    setTempPassword(null);
    setResultApiKey(null);
    setResultMemberName("");
    setResultEmail("");
    setResultEmailSent(undefined);
    setResultOutcome(null);
    setResultPendingPassword(false);
    setCopied(false);
    setRevealed(false);
    setGenerateApiKey(true);
    onClose();
  };

  // --- Type selection step ---
  const renderTypeStep = () => (
    <div className="space-y-4">
      <p className="text-sm text-text-secondary">
        <Trans>Selecione o tipo de membro que deseja adicionar.</Trans>
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => handleSelectType("human")}
          className={cn(
            "flex flex-col items-center gap-3 p-6 rounded-xl border-2 transition-all min-h-[44px]",
            "border-border-strong hover:border-brand-500 hover:bg-brand-500/5"
          )}
        >
          <div className="flex items-center justify-center h-12 w-12 rounded-full bg-brand-500/10">
            <User size={24} className="text-brand-500" />
          </div>
          <div className="text-center">
            <p className="text-sm font-semibold text-text-primary"><Trans>Humano</Trans></p>
            <p className="text-xs text-text-muted mt-1">
              <Trans>Convide por e-mail com senha temporária</Trans>
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => handleSelectType("ai")}
          className={cn(
            "flex flex-col items-center gap-3 p-6 rounded-xl border-2 transition-all min-h-[44px]",
            "border-border-strong hover:border-brand-500 hover:bg-brand-500/5"
          )}
        >
          <div className="flex items-center justify-center h-12 w-12 rounded-full bg-semantic-warning/10">
            <Bot size={24} className="text-semantic-warning" />
          </div>
          <div className="text-center">
            <p className="text-sm font-semibold text-text-primary"><Trans>Agente de IA</Trans></p>
            <p className="text-xs text-text-muted mt-1">
              <Trans>Crie um agente com chave de integração para automações</Trans>
            </p>
          </div>
        </button>
      </div>
    </div>
  );

  // --- Human form step ---
  const renderHumanForm = () => (
    <>
      <Input
        label={t`Nome *`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
        placeholder="João Silva"
        required
      />

      <Input
        label={t`E-mail *`}
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
        placeholder="joao@empresa.com"
        required
      />

      <div>
        <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
          <Trans>Função</Trans>
        </label>
        <div className="flex flex-wrap gap-2">
          {HUMAN_ROLES.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => handleRoleChange(r.value)}
              className={cn(
                "px-3 py-2 rounded-full text-sm font-medium transition-colors min-h-[44px]",
                role === r.value && !agendaOnly
                  ? "bg-brand-600 text-white"
                  : "bg-surface-raised text-text-secondary hover:bg-surface-overlay border border-border-subtle"
              )}
            >
              {r.label}
            </button>
          ))}
          <button
            type="button"
            onClick={chooseAgendaOnly}
            className={cn(
              "px-3 py-2 rounded-full text-sm font-medium transition-colors min-h-[44px]",
              agendaOnly ? "bg-brand-600 text-white" : "bg-surface-raised text-text-secondary hover:bg-surface-overlay border border-border-subtle"
            )}
          >
            <Trans>Só agenda</Trans>
          </button>
        </div>
        {agendaOnly && (
          <p className="mt-2 text-sm text-text-muted">
            <Trans>Marca e aprova horários e consulta contatos. Não vê conversas, leads, tarefas nem relatórios.</Trans>
          </p>
        )}
      </div>

      {/* Custom permissions toggle */}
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

      {customPermissions && (
        <PermissionsEditor
          value={permissions}
          onChange={setPermissions}
          role={role}
          catalogEnabled={modules.catalog}
        />
      )}
    </>
  );

  // --- AI agent form step ---
  const renderAiForm = () => {
    const nomeChave = slugify(name.trim());
    return (
    <>
      {/* Descriptive header */}
      <div className="flex items-start gap-3 p-3 bg-surface-sunken rounded-lg border border-border">
        <Sparkles size={18} className="text-semantic-warning shrink-0 mt-0.5" />
        <p className="text-xs text-text-secondary leading-relaxed">
          <Trans>Agentes de IA operam via <strong>chave de integração</strong> para automações e integrações.
          Após criar, use a chave no header <code className="text-text-primary bg-surface-overlay px-1 rounded">X-API-Key</code> das requisições.</Trans>
        </p>
      </div>

      <Input
        label={t`Nome do agente *`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
        placeholder="Ex: Bot de Vendas, Agente de Qualificação"
        required
      />

      {/* API Key generation (só admin cria chave para outro membro) */}
      {canCreateKeysForOthers && (
      <div className="space-y-2 p-3 bg-surface-sunken rounded-lg border border-border">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Key size={16} className="text-brand-500" />
            <span className="text-sm font-medium text-text-primary"><Trans>Gerar chave de integração</Trans></span>
          </div>
          <Switch
            checked={generateApiKey}
            onCheckedChange={setGenerateApiKey}
            label={t`Gerar chave de integração`}
            hideLabel
          />
        </div>
        {generateApiKey && name.trim() && (
          <p className="text-xs text-text-muted">
            <Trans>Nome da chave: <code className="text-text-primary bg-surface-overlay px-1 rounded">{nomeChave}</code></Trans>
          </p>
        )}
        {!generateApiKey && (
          <p className="text-xs text-text-muted">
            <Trans>Você pode gerar chaves depois em Configurações &gt; Chaves de integração.</Trans>
          </p>
        )}
      </div>
      )}

      {/* Permissions */}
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

      {!customPermissions && (
        <p className="text-xs text-text-muted -mt-2">
          <Trans>Padrão: acesso a leads, contatos e conversas do agente.</Trans>
        </p>
      )}

      {customPermissions && (
        <PermissionsEditor
          value={permissions}
          onChange={setPermissions}
          role="ai"
          catalogEnabled={modules.catalog}
        />
      )}
    </>
    );
  };

  // --- Form step (wrapper) ---
  const renderFormStep = () => (
    <form onSubmit={handleSubmit} className="space-y-4">
      {memberType === "human" ? renderHumanForm() : renderAiForm()}

      <div className="flex gap-2 pt-4">
        <Button
          type="button"
          variant="secondary"
          onClick={() => setStep("type")}
          className="flex-1"
        >
          <Trans>Voltar</Trans>
        </Button>
        <Button
          type="submit"
          disabled={isSubmitting}
          className="flex-1"
        >
          {isSubmitting
            ? t`Criando…`
            : memberType === "human"
              ? t`Convidar membro`
              : generateApiKey
                ? t`Criar Agente e Chave`
                : t`Criar Agente`}
        </Button>
      </div>
    </form>
  );

  // --- Result step ---
  const renderResultStep = () => (
    <div className="space-y-5">
      <div className="text-center">
        <div className="mx-auto flex items-center justify-center h-14 w-14 rounded-full bg-semantic-success/10 mb-3">
          <Check size={28} className="text-semantic-success" />
        </div>
        <p className="text-base font-semibold text-text-primary">
          {resultMemberName}
        </p>
        <p className="text-sm text-text-secondary mt-1">
          {memberType === "ai"
            ? t`Agente de IA criado.`
            : resultOutcome === "reactivated"
              ? t`Já tinha sido membro: o acesso foi reativado.`
              : resultOutcome === "existing"
                ? resultPendingPassword
                  ? t`Já tinha conta, mas ainda não trocou a senha temporária. Entra com a senha temporária que já recebeu e troca no primeiro acesso.`
                  : t`Já tinha conta no HNBCRM e entrou na organização com a senha de sempre.`
                : t`Conta criada com senha temporária.`}
        </p>
      </div>

      {/* Conta que já existia: sem senha nova — só o aviso por e-mail */}
      {memberType === "human" && resultOutcome !== "new" && resultOutcome !== null && (
        resultEmailSent ? (
          <p className="text-xs text-text-muted text-center">
            <Trans>Avisamos por e-mail em <span className="text-text-secondary">{resultEmail}</span>. A organização já aparece no
            seletor de organizações da pessoa.</Trans>
          </p>
        ) : (
          <div className="flex gap-3 bg-semantic-warning/10 border border-semantic-warning/30 rounded-lg p-3">
            <MailWarning size={20} className="flex-shrink-0 text-semantic-warning mt-0.5" />
            <p className="text-sm text-text-primary leading-relaxed">
              {resultPendingPassword ? (
                <Trans>Não foi possível enviar o e-mail de aviso. Avise a pessoa por outro canal: basta entrar com a senha temporária que já recebeu (ou usar "Esqueci a senha") e escolher esta organização no seletor.</Trans>
              ) : (
                <Trans>Não foi possível enviar o e-mail de aviso. Avise a pessoa por outro canal: basta entrar com a senha de sempre e escolher esta organização no seletor.</Trans>
              )}
            </p>
          </div>
        )
      )}

      {/* Human: show temp password */}
      {tempPassword && (
        <>
          <div>
            <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
              <Trans>Senha temporária</Trans>
            </label>
            <div className="flex items-center gap-2 bg-surface-sunken border border-border rounded-lg p-3">
              <code className="flex-1 text-sm font-mono text-text-primary break-all select-all">
                {revealed ? tempPassword : "\u2022".repeat(12)}
              </code>
              <button
                onClick={() => setRevealed(!revealed)}
                className="flex-shrink-0 p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
                aria-label={revealed ? t`Ocultar` : t`Revelar`}
              >
                {revealed ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {resultEmailSent === false && (
            <div className="flex gap-3 bg-semantic-warning/10 border border-semantic-warning/30 rounded-lg p-3">
              <MailWarning size={20} className="flex-shrink-0 text-semantic-warning mt-0.5" />
              <p className="text-sm text-text-primary leading-relaxed font-medium">
                <Trans>Não foi possível enviar o e-mail de convite. Copie a senha agora e
                envie para a pessoa por outro canal — ela não será exibida de novo.</Trans>
              </p>
            </div>
          )}

          {resultEmailSent === true && (
            <p className="text-xs text-text-muted text-center">
              <Trans>Convite enviado por e-mail para <span className="text-text-secondary">{resultEmail}</span>.</Trans>
            </p>
          )}

          <Button
            variant="primary"
            size="lg"
            onClick={() => handleCopy(tempPassword)}
            className="w-full"
          >
            {copied ? <Check size={18} /> : <Copy size={18} />}
            {copied ? t`Copiada` : t`Copiar senha`}
          </Button>

          <div className="flex gap-3 bg-semantic-warning/5 border border-semantic-warning/20 rounded-lg p-3">
            <ShieldAlert size={20} className="flex-shrink-0 text-semantic-warning mt-0.5" />
            <p className="text-sm text-text-secondary leading-relaxed">
              <Trans>Envie esta senha ao membro de forma segura. Ele será obrigado a alterá-la no primeiro acesso.</Trans>
            </p>
          </div>
        </>
      )}

      {/* AI: show API key */}
      {resultApiKey && (
        <>
          <div>
            <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
              <Trans>Chave de integração</Trans>
            </label>
            <div className="flex items-center gap-2 bg-surface-sunken border border-border rounded-lg p-3">
              <code className="flex-1 text-sm font-mono text-text-primary break-all select-all">
                {revealed ? resultApiKey : resultApiKey.slice(0, 10) + "\u2022".repeat(24) + resultApiKey.slice(-4)}
              </code>
              <button
                onClick={() => setRevealed(!revealed)}
                className="flex-shrink-0 p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
                aria-label={revealed ? t`Ocultar` : t`Revelar`}
              >
                {revealed ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <Button
            variant="primary"
            size="lg"
            onClick={() => handleCopy(resultApiKey)}
            className="w-full"
          >
            {copied ? <Check size={18} /> : <Copy size={18} />}
            {copied ? t`Copiada` : t`Copiar chave de integração`}
          </Button>

          <div className="flex gap-3 bg-semantic-warning/5 border border-semantic-warning/20 rounded-lg p-3">
            <ShieldAlert size={20} className="flex-shrink-0 text-semantic-warning mt-0.5" />
            <p className="text-sm text-text-secondary leading-relaxed">
              <Trans>Salve esta chave em local seguro. Você não poderá vê-la novamente.
              Use no header <code className="bg-surface-overlay px-1 rounded text-text-primary">X-API-Key</code> das requisições.</Trans>
            </p>
          </div>
        </>
      )}

      <Button variant="secondary" onClick={handleClose} className="w-full">
        <Trans>Fechar</Trans>
      </Button>
    </div>
  );

  const titles: Record<Step, string> = {
    type: t`Adicionar Membro`,
    form: memberType === "human" ? t`Convidar membro` : t`Criar agente de IA`,
    result:
      memberType === "ai"
        ? t`Agente de IA criado`
        : resultOutcome === "new"
          ? t`Membro Convidado`
          : t`Membro Adicionado`,
  };

  return (
    <Modal open={open} onClose={handleClose} title={titles[step]}>
      {step === "type" && renderTypeStep()}
      {step === "form" && renderFormStep()}
      {step === "result" && renderResultStep()}
    </Modal>
  );
}
