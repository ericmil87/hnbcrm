import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Bot, CircleDashed, Handshake, Home, Truck, UserCheck, Users } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import {
  CONTACT_RELATIONS,
  CONTACT_RELATION_LABEL,
  RELATION_CURRENT_BADGE,
  RELATION_CUSTOMER_ROW,
  RELATION_PHRASE,
  RELATION_TURN_LEAD,
  RELATION_TONE,
  needsRelationNoPermissionText,
  offBusinessLeadWarning,
  needsRelationText,
  offBusinessRelation,
  relationSheetModel,
  relationSheetSubtitle,
  relationSheetTitleFor,
  type ContactRelation,
  type RelationSheetMode,
} from "@/lib/contactRelationUi";
import { cn } from "@/lib/utils";

export const RELATION_ICON: Record<ContactRelation, LucideIcon> = {
  customer: UserCheck,
  personal: Home,
  team: Users,
  supplier: Truck,
  partner: Handshake,
  automated: Bot,
};

interface ContactRelationSheetProps {
  open: boolean;
  onClose: () => void;
  /** Nome do contato (título "Quem é <Nome>?" / "<Nome> não é cliente?"). */
  name: string | null | undefined;
  current: ContactRelation | null | undefined;
  /**
   * Como a folha foi aberta: `notCustomer` ("Não é cliente…": sem Lead na
   * lista) ou `change` ("Trocar tipo…", ficha, lote: "Cliente ou lead" na
   * primeira linha). Contato já marcado ganha "Virar lead" no topo nos dois.
   */
  mode: RelationSheetMode;
  /** Vários contatos de uma vez: sem "Virar lead" e com o `current` em comum. */
  bulk?: boolean;
  /**
   * Um toque aplica (sem confirmação extra); quem chama mostra o toast com
   * "Desfazer". "Virar lead" e "Cliente ou lead" chegam como `"customer"`.
   */
  onSelect: (relation: ContactRelation) => void;
  /** Título no lugar do padrão (ex.: lote "Definir tipo de 3 contatos"). */
  title?: string;
  /** Mostra "Sem tipo" (volta a não classificado); ausente = só os tipos. */
  onClear?: () => void;
  /**
   * Linha extra, sempre a última, separada por um divisor (ex.: "Tirar do
   * CRM"). Use `RelationSheetRow` para manter o visual; quem passa fecha a
   * folha no próprio `onClick`.
   */
  extraRow?: ReactNode;
}

const rowBase =
  "flex min-h-14 w-full items-center gap-3 rounded-card px-3 py-2.5 text-left transition-colors";
const rowInteractive =
  "hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Linha da folha: ícone, nome e uma frase curta. */
export function RelationSheetRow({
  icon: Icon,
  label,
  phrase,
  onClick,
  tone = "default",
}: {
  icon: LucideIcon;
  label: string;
  phrase?: string;
  onClick: () => void;
  tone?: "default" | "danger";
}) {
  return (
    <button type="button" onClick={onClick} className={cn(rowBase, rowInteractive)}>
      <Icon size={20} aria-hidden className={cn("shrink-0", tone === "danger" ? "text-semantic-error" : "text-text-secondary")} />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm font-medium", tone === "danger" ? "text-semantic-error" : "text-text-primary")}>
          {label}
        </span>
        {phrase && <span className="block text-caption text-text-muted">{phrase}</span>}
      </span>
    </button>
  );
}

/** Linha do tipo atual: marcada "atual" e sem clique. */
function CurrentRow({ icon: Icon, label, phrase }: { icon: LucideIcon; label: string; phrase?: string }) {
  return (
    <div aria-current="true" className={cn(rowBase, "border border-brand-500 bg-brand-500/10")}>
      <Icon size={20} aria-hidden className="shrink-0 text-brand-500" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-text-primary">
          {label}
          <span className="sr-only"><Trans>, tipo atual</Trans></span>
        </span>
        {phrase && <span className="block text-caption text-text-muted">{phrase}</span>}
      </span>
      <Badge variant="brand" aria-hidden className="shrink-0">
        {RELATION_CURRENT_BADGE}
      </Badge>
    </div>
  );
}

/**
 * Folha "Quem é <Nome>?": lista de uma coluna (ícone, nome e frase) com os
 * tipos fora do comercial; "Lead" é ação à parte e só aparece quando faz
 * sentido (`relationSheetModel`). O tipo atual vem marcado e inerte. Folha
 * inferior no celular e diálogo no computador (`Modal`).
 */
export function ContactRelationSheet({
  open,
  onClose,
  name,
  current,
  mode,
  bulk = false,
  onSelect,
  title,
  onClear,
  extraRow,
}: ContactRelationSheetProps) {
  const model = relationSheetModel({ mode, current, bulk });
  const subtitle = relationSheetSubtitle({ mode, current, bulk });
  const pick = (relation: ContactRelation) => () => {
    onClose();
    onSelect(relation);
  };
  return (
    <Modal open={open} onClose={onClose} title={title ?? relationSheetTitleFor(mode, name, current)}>
      {subtitle && <p className="mb-3 text-sm text-text-secondary">{subtitle}</p>}
      {model.lead === "button" && (
        <div className="mb-3">
          <Button type="button" onClick={pick("customer")} className="w-full">
            <UserCheck size={16} aria-hidden />
            {RELATION_TURN_LEAD.label}
          </Button>
          <p className="mt-2 text-caption text-text-muted">{RELATION_TURN_LEAD.phrase}</p>
          <div className="mt-3 flex items-center gap-3">
            <span aria-hidden className="h-px flex-1 bg-border" />
            <span className="text-caption text-text-muted">{RELATION_TURN_LEAD.divider}</span>
            <span aria-hidden className="h-px flex-1 bg-border" />
          </div>
        </div>
      )}
      <div className="flex flex-col gap-1" role="group" aria-label={t`Tipo de contato`}>
        {model.lead === "row" &&
          (model.leadCurrent ? (
            <CurrentRow icon={RELATION_ICON.customer} label={RELATION_CUSTOMER_ROW.label} phrase={RELATION_CUSTOMER_ROW.phrase} />
          ) : (
            <RelationSheetRow
              icon={RELATION_ICON.customer}
              label={RELATION_CUSTOMER_ROW.label}
              phrase={RELATION_CUSTOMER_ROW.phrase}
              onClick={pick("customer")}
            />
          ))}
        {model.types.map(({ relation, current: isCurrent }) =>
          isCurrent ? (
            <CurrentRow key={relation} icon={RELATION_ICON[relation]} label={CONTACT_RELATION_LABEL[relation]} phrase={RELATION_PHRASE[relation]} />
          ) : (
            <RelationSheetRow
              key={relation}
              icon={RELATION_ICON[relation]}
              label={CONTACT_RELATION_LABEL[relation]}
              phrase={RELATION_PHRASE[relation]}
              onClick={pick(relation)}
            />
          )
        )}
        {onClear && (
          <RelationSheetRow
            icon={CircleDashed}
            label={t`Sem tipo`}
            onClick={() => {
              onClose();
              onClear();
            }}
          />
        )}
      </div>
      {extraRow && <div className="mt-2 border-t border-border pt-2">{extraRow}</div>}
    </Modal>
  );
}

interface NeedsRelationDialogProps {
  open: boolean;
  onClose: () => void;
  name: string | null | undefined;
  relation: ContactRelation;
  /** "Virar lead e devolver à IA" (ou "… e pedir sugestão"). */
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  /** `contacts:edit`: sem ele só explica e mostra "Cancelar" (sem "Virar lead"). */
  canEdit: boolean;
}

/**
 * "<Nome> está como Pessoal. A IA não responde…" · [Virar lead e devolver à IA] [Cancelar].
 * Sem `contacts:edit`: "<Nome> está como Pessoal. Peça a um admin para mudar o tipo." · [Cancelar].
 */
export function NeedsRelationDialog({
  open,
  onClose,
  name,
  relation,
  confirmLabel,
  onConfirm,
  busy,
  canEdit,
}: NeedsRelationDialogProps) {
  return (
    <Modal open={open} onClose={onClose} title={t`Contato não é cliente`}>
      <p className="text-sm leading-relaxed text-text-secondary">
        {canEdit ? needsRelationText(name, relation) : needsRelationNoPermissionText(name, relation)}
      </p>
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={onClose} className="w-full sm:w-auto">
          <Trans>Cancelar</Trans>
        </Button>
        {canEdit && (
          <Button type="button" onClick={onConfirm} loading={busy} className="w-full sm:w-auto">
            <UserCheck size={16} aria-hidden />
            {confirmLabel}
          </Button>
        )}
      </div>
    </Modal>
  );
}

/** Selo do tipo ao lado do nome (só quem não é cliente). */
export function ContactRelationBadge({
  relation,
  className,
}: {
  relation: ContactRelation | null | undefined;
  className?: string;
}) {
  const off = offBusinessRelation(relation);
  if (!off) return null;
  const Icon = RELATION_ICON[off];
  return (
    <Badge
      variant={RELATION_TONE[off]}
      className={cn("shrink-0 gap-1 px-2 py-0 text-micro leading-5", className)}
      data-relation={off}
    >
      <Icon size={11} aria-hidden />
      {CONTACT_RELATION_LABEL[off]}
    </Badge>
  );
}

/**
 * Aviso inline ao criar lead à mão para um contato que não é cliente
 * ("Este contato está como Pessoal. Ao criar o lead ele continua sem IA.
 * Virar lead?"). Avisa, não bloqueia: a criação segue normalmente.
 */
export function OffBusinessLeadWarning({
  relation,
  canEdit,
  onTurnLead,
  busy,
  className,
}: {
  relation: ContactRelation | null | undefined;
  /** `contacts:edit`: mostra o botão "Virar lead". */
  canEdit: boolean;
  onTurnLead: () => void;
  busy?: boolean;
  className?: string;
}) {
  const off = offBusinessRelation(relation);
  if (!off) return null;
  const Icon = RELATION_ICON[off];
  return (
    <div
      role="status"
      className={cn(
        "flex flex-col gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 sm:flex-row sm:items-center",
        className
      )}
    >
      <p className="flex min-w-0 flex-1 items-start gap-2 text-sm text-text-secondary">
        <Icon size={16} aria-hidden className="mt-0.5 shrink-0 text-semantic-warning" />
        <span>{offBusinessLeadWarning(off, canEdit)}</span>
      </p>
      {canEdit && (
        <Button type="button" size="sm" variant="secondary" onClick={onTurnLead} loading={busy} className="shrink-0">
          <UserCheck size={14} aria-hidden />
          <Trans>Virar lead</Trans>
        </Button>
      )}
    </div>
  );
}
