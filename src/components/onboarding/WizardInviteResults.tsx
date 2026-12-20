import { useState } from "react";
import { AlertTriangle, Bot, Check, Copy, MailWarning, UserCheck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cn } from "@/lib/utils";

export type InviteOutcomeKind =
  | "new" // conta criada agora — tem senha temporária
  | "existing" // já tinha conta: só foi adicionada à org
  | "reactivated" // já tinha sido membro e foi removida: voltou
  | "already_member" // já era membro ativo — nada mudou
  | "ai"
  | "failed";

export interface InviteOutcome {
  key: string;
  name: string;
  email?: string;
  kind: InviteOutcomeKind;
  tempPassword?: string;
  emailSent?: boolean;
  /** Conta existente que ainda não trocou a senha temporária de outro convite. */
  pendingPasswordChange?: boolean;
  error?: string;
}

/** Resumo honesto para o toast: diz o que de fato aconteceu com cada linha. */
export function summarizeInviteOutcomes(outcomes: InviteOutcome[]): string {
  const count = (kinds: InviteOutcomeKind[]) =>
    outcomes.filter((o) => kinds.includes(o.kind)).length;
  const parts: string[] = [];
  const created = count(["new"]);
  const added = count(["existing", "reactivated"]);
  const ais = count(["ai"]);
  const already = count(["already_member"]);
  const failed = count(["failed"]);
  if (created) parts.push(created > 1 ? t`${created} convites criados` : t`${created} convite criado`);
  if (added) parts.push(added > 1 ? t`${added} pessoas com conta adicionadas` : t`${added} pessoa com conta adicionada`);
  if (ais) parts.push(ais > 1 ? t`${ais} agentes IA criados` : t`${ais} agente IA criado`);
  if (already) parts.push(already > 1 ? t`${already} já eram membros` : t`${already} já era membro`);
  if (failed) parts.push(failed > 1 ? t`${failed} falhas` : t`${failed} falha`);
  return parts.join(" · ");
}

export function WizardInviteResults({ outcomes }: { outcomes: InviteOutcome[] }) {
  if (outcomes.length === 0) return null;
  const hasPasswords = outcomes.some((o) => o.tempPassword);

  return (
    <section aria-label={t`Resultado dos convites`} className="mt-8 space-y-3">
      <h3 className="text-sm font-semibold text-text-primary"><Trans>Convites da equipe</Trans></h3>
      {hasPasswords && (
        <div className="flex gap-3 bg-semantic-warning/10 border border-semantic-warning/30 rounded-lg p-3">
          <AlertTriangle size={18} className="shrink-0 text-semantic-warning mt-0.5" />
          <p className="text-sm text-text-primary leading-relaxed">
            <Trans>Copie as senhas temporárias agora — elas não serão exibidas de novo. Cada pessoa troca a
            senha no primeiro acesso.</Trans>
          </p>
        </div>
      )}
      <ul className="space-y-2">
        {outcomes.map((o) => (
          <InviteOutcomeRow key={o.key} outcome={o} />
        ))}
      </ul>
    </section>
  );
}

function InviteOutcomeRow({ outcome }: { outcome: InviteOutcome }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!outcome.tempPassword) return;
    try {
      await navigator.clipboard.writeText(outcome.tempPassword);
      setCopied(true);
      toast.success(t`Senha copiada`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t`Não foi possível copiar. Selecione a senha e copie manualmente.`);
    }
  };

  const { icon: Icon, tone, text } = describe(outcome);
  const nomeConvidado = outcome.name;

  return (
    <li className="bg-surface-raised border border-border rounded-card p-3 space-y-2">
      <div className="flex items-start gap-3">
        <span className={cn("flex items-center justify-center h-8 w-8 rounded-lg shrink-0", tone.bg)}>
          <Icon size={16} className={tone.fg} />
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-text-primary truncate">{outcome.name}</p>
          {outcome.email && <p className="text-xs text-text-muted truncate">{outcome.email}</p>}
          <p className="text-xs text-text-secondary mt-1">{text}</p>
        </div>
      </div>

      {outcome.tempPassword && (
        <div className="flex items-center gap-2 bg-surface-sunken border border-border rounded-lg pl-3 pr-1 py-1">
          <code className="flex-1 text-sm font-mono text-text-primary break-all select-all">
            {outcome.tempPassword}
          </code>
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center justify-center h-11 w-11 shrink-0 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500"
            aria-label={t`Copiar senha temporária de ${nomeConvidado}`}
          >
            {copied ? <Check size={16} className="text-semantic-success" /> : <Copy size={16} />}
          </button>
        </div>
      )}

      {outcome.tempPassword && outcome.emailSent === false && (
        <p className="flex items-start gap-2 text-xs text-semantic-warning">
          <MailWarning size={14} className="shrink-0 mt-0.5" />
          <Trans>O e-mail de convite não foi enviado — mande a senha por outro canal.</Trans>
        </p>
      )}
    </li>
  );
}

function describe(o: InviteOutcome) {
  const erro = o.error;
  const ok = { bg: "bg-semantic-success/10", fg: "text-semantic-success" };
  switch (o.kind) {
    case "new":
      return {
        icon: UserPlus,
        tone: ok,
        text: o.emailSent
          ? t`Conta criada. Enviamos o convite com a senha temporária por e-mail.`
          : t`Conta criada com a senha temporária abaixo.`,
      };
    case "existing":
      return {
        icon: UserCheck,
        tone: ok,
        text: o.pendingPasswordChange
          ? o.emailSent
            ? t`Já tinha conta, mas ainda não trocou a senha temporária. Avisamos por e-mail.`
            : t`Já tinha conta, mas ainda não trocou a senha temporária. O e-mail de aviso não saiu — avise por outro canal.`
          : o.emailSent
            ? t`Já tinha conta: entrou na organização com a senha de sempre. Avisamos por e-mail.`
            : t`Já tinha conta: entrou na organização com a senha de sempre. O e-mail de aviso não saiu — avise por outro canal.`,
      };
    case "reactivated":
      return {
        icon: UserCheck,
        tone: ok,
        text: t`Já tinha sido membro: o acesso foi reativado.`,
      };
    case "already_member":
      return {
        icon: UserCheck,
        tone: { bg: "bg-surface-overlay", fg: "text-text-muted" },
        text: t`Já era membro desta organização.`,
      };
    case "ai":
      return {
        icon: Bot,
        tone: { bg: "bg-semantic-warning/10", fg: "text-semantic-warning" },
        text: t`Agente de IA criado. Gere a chave de integração em Configurações quando for usar.`,
      };
    case "failed":
      return {
        icon: AlertTriangle,
        tone: { bg: "bg-semantic-error/10", fg: "text-semantic-error" },
        text: erro ? t`Não foi possível convidar: ${erro}` : t`Não foi possível convidar.`,
      };
  }
}
