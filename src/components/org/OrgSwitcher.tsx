import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Building2, Check, ChevronsUpDown, LogOut, Plus } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Checkbox } from "@/components/ui/Checkbox";
import { TERMS_VERSION } from "../../../convex/lib/terms";
import { track } from "@/lib/analytics";
import { canSubmitOrganization } from "@/lib/termsAcceptance";
import { Badge } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { orgNewsLabel } from "@/lib/notificationInbox";
import { clearPlanIntent } from "@/lib/authEntry";
import { roleLabel } from "@/lib/roleLabel";

/** Forma mínima de uma org da lista `getUserOrganizations` usada pela UI. */
export interface OrgSummary {
  _id: Id<"organizations">;
  name: string;
  slug: string;
  role: string;
  /**
   * Vínculo veio de convite (servidor). Só `true` gera o aviso "você foi
   * adicionado"; quem criou a org recebe `false`.
   */
  invited?: boolean;
}

// `roleLabel` lives in lib/roleLabel.ts (the /admin chunk must not pull this module); re-exported for existing importers.
export { roleLabel };

/** `getUserOrganizations` devolve `v.any()` — normaliza para `OrgSummary[]`. */
export function toOrgSummaries(list: unknown): OrgSummary[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((o): o is Record<string, unknown> => !!o && typeof o === "object")
    .map((o) => ({
      _id: o._id as Id<"organizations">,
      name: String(o.name ?? ""),
      slug: String(o.slug ?? ""),
      role: String(o.role ?? ""),
      invited: typeof o.invited === "boolean" ? o.invited : undefined,
    }));
}

// --- Formulário de criação (usado no seletor e na tela de boas-vindas) ---

interface CreateOrganizationFormProps {
  onCreated: (orgId: Id<"organizations">) => void;
  onCancel: () => void;
  cancelLabel?: string;
}

export function CreateOrganizationForm({
  onCreated,
  onCancel,
  cancelLabel = t`Cancelar`,
}: CreateOrganizationFormProps) {
  const createOrganization = useMutation(api.organizations.createOrganization);
  const [name, setName] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitOrganization({ name, accepted })) return;
    setIsCreating(true);
    try {
      const orgId = await createOrganization({ name: name.trim(), acceptedTermsVersion: TERMS_VERSION });
      // O plano de interesse (?plano=) só vale até a criação da org.
      clearPlanIntent();
      track("org_created");
      const nomeOrg = name.trim();
      toast.success(t`Organização "${nomeOrg}" criada!`);
      onCreated(orgId);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível criar a organização. Tente novamente.`));
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Input
        label={t`Nome da organização`}
        // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
        placeholder="Minha Empresa"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoFocus
        required
      />
      <Checkbox
        checked={accepted}
        onChange={(e) => setAccepted(e.target.checked)}
        required
        label={
          <Trans>
            Li e aceito os <a href="/termos" target="_blank" rel="noopener noreferrer" className="text-brand-400 underline underline-offset-2">Termos de Uso</a> e a <a href="/privacidade" target="_blank" rel="noopener noreferrer" className="text-brand-400 underline underline-offset-2">Política de Privacidade</a>
          </Trans>
        }
      />
      <div className="flex gap-3 pt-2">
        <Button type="button" variant="secondary" onClick={onCancel} className="flex-1">
          {cancelLabel}
        </Button>
        <Button
          type="submit"
          disabled={isCreating || !canSubmitOrganization({ name, accepted })}
          className="flex-1"
        >
          {isCreating ? t`Criando...` : t`Criar`}
        </Button>
      </div>
    </form>
  );
}

// --- Modal de troca de organização ---

interface OrgSwitcherModalProps {
  open: boolean;
  onClose: () => void;
  organizations: OrgSummary[];
  activeOrgId: Id<"organizations"> | null;
  onSelectOrg: (orgId: Id<"organizations">) => void;
  /** Novidades (avisos novos) por organização, para o contador na lista. */
  newsByOrg?: Record<string, number>;
  /** Chamado com o id da org recém-criada (antes de selecioná-la). */
  onCreated?: (orgId: Id<"organizations">) => void;
  onSignOut?: () => void;
  /** Abre direto no formulário de criação. */
  initialMode?: "list" | "create";
}

export function OrgSwitcherModal(props: OrgSwitcherModalProps) {
  if (!props.open) return null;
  // Montado só quando aberto: o modo (lista/criação) sempre começa limpo.
  return <OrgSwitcherModalContent {...props} />;
}

function OrgSwitcherModalContent({
  onClose,
  organizations,
  activeOrgId,
  onSelectOrg,
  newsByOrg,
  onCreated,
  onSignOut,
  initialMode = "list",
}: OrgSwitcherModalProps) {
  const [mode, setMode] = useState<"list" | "create">(initialMode);

  return (
    <Modal
      open
      onClose={onClose}
      title={mode === "create" ? t`Nova organização` : t`Suas organizações`}
    >
      {mode === "create" ? (
        <CreateOrganizationForm
          cancelLabel={t`Voltar`}
          onCancel={() => (initialMode === "create" ? onClose() : setMode("list"))}
          onCreated={(orgId) => {
            onCreated?.(orgId);
            onSelectOrg(orgId);
            onClose();
          }}
        />
      ) : (
        <div className="space-y-2">
          <ul className="space-y-1" aria-label={t`Organizações`}>
            {organizations.map((org) => {
              const isActive = org._id === activeOrgId;
              const novidades = orgNewsLabel(newsByOrg?.[org._id] ?? 0);
              return (
                <li key={org._id}>
                  <button
                    type="button"
                    onClick={() => {
                      if (!isActive) onSelectOrg(org._id);
                      onClose();
                    }}
                    aria-current={isActive ? "true" : undefined}
                    className={cn(
                      "w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors min-h-[44px] border",
                      "focus:outline-none focus:ring-2 focus:ring-brand-500",
                      isActive
                        ? "border-brand-500 bg-brand-500/10"
                        : "border-transparent hover:bg-surface-raised"
                    )}
                  >
                    <span className="flex items-center justify-center h-9 w-9 rounded-lg bg-brand-500/10 shrink-0">
                      <Building2 size={18} className="text-brand-400" />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium text-text-primary truncate">
                        {org.name}
                      </span>
                      <span className="block text-xs text-text-muted truncate">{org.slug}</span>
                    </span>
                    {!isActive && novidades && (
                      <span className="min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full bg-badge-unread text-badge-unread-fg text-micro font-semibold tabular-nums shrink-0">
                        <span aria-hidden="true">{orgNewsLabel(newsByOrg?.[org._id] ?? 0)}</span>
                        <span className="sr-only">{t`${novidades} novidades`}</span>
                      </span>
                    )}
                    <Badge variant={isActive ? "brand" : "default"}>{roleLabel(org.role)}</Badge>
                    {isActive && (
                      <Check size={18} className="text-brand-500 shrink-0" aria-label={t`Selecionada`} />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={() => setMode("create")}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border border-dashed border-border-strong text-sm font-medium text-text-secondary hover:text-text-primary hover:bg-surface-raised transition-colors min-h-[44px] focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <span className="flex items-center justify-center h-9 w-9 rounded-lg bg-surface-raised shrink-0">
              <Plus size={18} />
            </span>
            <Trans>Nova organização</Trans>
          </button>

          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-text-muted hover:text-semantic-error hover:bg-semantic-error/10 transition-colors min-h-[44px] focus:outline-none focus:ring-2 focus:ring-brand-500"
            >
              <span className="flex items-center justify-center h-9 w-9 shrink-0">
                <LogOut size={18} />
              </span>
              <Trans>Sair</Trans>
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}

// --- Gatilho da sidebar ---

interface OrgSwitcherTriggerProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type"> {
  orgName: string;
  onClick: () => void;
  /** Novidades nas outras organizações: mostra um ponto no ícone. */
  news?: number;
  className?: string;
}

/**
 * Botão que mostra a org atual e abre o seletor. Na sidebar colapsada (md,
 * 64 px) vira só o ícone — o nome inteiro fica no modal, não num select espremido.
 */
export function OrgSwitcherTrigger({ orgName, onClick, news = 0, className, ...rest }: OrgSwitcherTriggerProps) {
  return (
    <button
      {...rest}
      type="button"
      onClick={onClick}
      aria-label={news > 0 ? t`Organização atual: ${orgName}. Trocar ou criar organização. Há novidades em outras organizações` : t`Organização atual: ${orgName}. Trocar ou criar organização`}
      className={cn(
        "relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors min-h-[44px]",
        "text-text-secondary hover:text-text-primary hover:bg-surface-overlay",
        "focus:outline-none focus:ring-2 focus:ring-brand-500",
        className
      )}
    >
      <Building2 size={20} className="shrink-0 text-brand-500" />
      {news > 0 && (
        <span className="absolute left-7 top-2 h-2.5 w-2.5 rounded-full bg-brand-600 ring-2 ring-surface-base" aria-hidden="true" />
      )}
      <span className="hidden lg:block flex-1 min-w-0 text-left truncate text-text-primary">
        {orgName}
      </span>
      <ChevronsUpDown size={16} className="hidden lg:block shrink-0 text-text-muted" />
    </button>
  );
}
