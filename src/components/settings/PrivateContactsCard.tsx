import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ChevronDown, Info } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { ChoiceCards } from "@/components/agenda/ChoiceCards";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Switch } from "@/components/ui/Switch";
import { mutationErrorMessage } from "@/lib/errors";
import {
  ADMIN_SEES_OPTIONS,
  PRIVATE_CONTACTS_COPY as COPY,
  WHO_CAN_OPTIONS,
  showCarteiraHint,
  summaryRowModels,
  summaryTotalLine,
  totalIgnored,
  turnOffNeedsNotice,
  type AdminSees,
  type IgnoredSummaryRow,
  type PrivateContactsPolicy,
  type WhoCan,
} from "@/lib/privateContactsUi";
import { cn } from "@/lib/utils";

export interface PrivateContactsCardViewProps {
  enabled: boolean;
  /** `undefined` = carregando (as escolhas esperam). */
  policy: PrivateContactsPolicy | undefined;
  /** `undefined` = carregando (a query que falha derruba o cartão, que a `ErrorBoundary` do painel isola). */
  summary: readonly IgnoredSummaryRow[] | undefined;
  memberScopeOn: boolean;
  /** WhatsApp da conta (para a dica da Carteira com 2+ números). */
  whatsappCount: number;
  busy?: boolean;
  onToggle: (next: boolean) => void;
  onPolicyChange: (patch: Partial<PrivateContactsPolicy>) => void;
}

/**
 * Cartão "Contatos fora do CRM" (apresentacional) de Configurações › Números conectados: interruptor,
 * quem pode tirar, o que o administrador enxerga, resumo por número e a ajuda curta com o que não dá
 * para garantir. Desligar com contatos já fora pede confirmação (eles continuam fora).
 */
export function PrivateContactsCardView({
  enabled,
  policy,
  summary,
  memberScopeOn,
  whatsappCount,
  busy,
  onToggle,
  onPolicyChange,
}: PrivateContactsCardViewProps) {
  const [confirmOff, setConfirmOff] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const rows = summary ?? [];
  const total = totalIgnored(rows);
  const showSummary = enabled || total > 0;

  const toggle = () => {
    if (enabled && turnOffNeedsNotice(total)) setConfirmOff(true);
    else onToggle(!enabled);
  };

  return (
    <Card>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-500/10 text-brand-500">
          <OutOfCrmIcon size={18} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-text-primary">{COPY.name}</h3>
          <p className="mt-0.5 text-xs text-text-muted">{COPY.description}</p>
        </div>
        <div className="pt-1.5">
          {/* Ligado e ainda sem o resumo: não dá para saber se há contatos fora, então o aviso de desligar não pode ser pulado. */}
          <Switch hideLabel checked={enabled} onCheckedChange={toggle} label={COPY.name} disabled={busy || (enabled && summary === undefined)} />
        </div>
      </div>

      {enabled && (
        <div className="mt-4 space-y-5 border-t border-border pt-4">
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">
              {COPY.whoCanLabel}
            </p>
            <ChoiceCards<WhoCan>
              label={COPY.whoCanLabel}
              options={WHO_CAN_OPTIONS}
              value={policy?.whoCan ?? null}
              onChange={(whoCan) => onPolicyChange({ whoCan })}
              disabled={!policy}
              className="sm:grid-cols-1"
            />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">{COPY.adminSeesLabel}</p>
            <ChoiceCards<AdminSees>
              label={COPY.adminSeesLabel}
              options={ADMIN_SEES_OPTIONS}
              value={policy?.adminSees ?? null}
              onChange={(adminSees) => onPolicyChange({ adminSees })}
              disabled={!policy}
              className="sm:grid-cols-1"
            />
          </div>
          {showCarteiraHint(memberScopeOn, whatsappCount) && (
            <p role="note" className="flex items-start gap-2 rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
              <Info size={16} aria-hidden className="mt-0.5 shrink-0 text-text-muted" />
              <span className="min-w-0">{COPY.carteiraHint}</span>
            </p>
          )}
        </div>
      )}

      {showSummary && (
        <div className={cn("mt-4 space-y-2", enabled && "border-t border-border pt-4")}>
          {summary === undefined && <p className="text-sm text-text-muted">Carregando…</p>}
          {summary && (
            <>
              <p className="text-sm font-medium text-text-primary" aria-live="polite">
                {summaryTotalLine(rows)}
              </p>
              {!enabled && total > 0 && <p className="text-xs text-text-muted">{COPY.moduleOffRowsHint}</p>}
              <ul className="space-y-2">
                {summaryRowModels(rows, policy?.adminSees ?? "countOnly").map((r) => (
                  <SummaryRow key={r.key} heading={r.heading} count={r.count} last4={r.last4} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <div className="mt-4 border-t border-border pt-1">
        <button
          type="button"
          onClick={() => setHelpOpen((o) => !o)}
          aria-expanded={helpOpen}
          className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-sm font-medium text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span className="min-w-0">{COPY.helpToggle}</span>
          <ChevronDown size={16} aria-hidden className={cn("shrink-0 text-text-muted transition-transform", helpOpen && "rotate-180")} />
        </button>
        {helpOpen && (
          <div className="space-y-2 pb-1 text-sm leading-relaxed text-text-secondary">
            <p>{COPY.helpIntro}</p>
            <ul className="list-disc space-y-1 pl-5">
              {COPY.helpLimits.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <p>{COPY.helpFirstMessage}</p>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmOff}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => onToggle(false)}
        title="Desligar Contatos fora do CRM?"
        description={COPY.turnOffNotice}
        confirmLabel="Desligar"
      />
    </Card>
  );
}

function SummaryRow({ heading, count, last4 }: { heading: string; count: string; last4: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-card border border-border bg-surface-sunken px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-words text-sm text-text-primary">{heading}</span>
        <span className="text-sm font-medium tabular-nums text-text-primary">{count}</span>
      </div>
      {last4.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="mt-1 flex min-h-11 items-center gap-1 text-caption font-medium text-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 coarse:min-h-11"
          >
            {open ? COPY.last4Hide : COPY.last4Toggle}
            <ChevronDown size={14} aria-hidden className={cn("transition-transform", open && "rotate-180")} />
          </button>
          {open && (
            <p className="pb-1 text-caption leading-relaxed text-text-secondary tabular-nums">{last4.join(" · ")}</p>
          )}
        </>
      )}
    </li>
  );
}

interface PrivateContactsCardProps {
  organizationId: Id<"organizations">;
  enabled: boolean;
  memberScopeOn: boolean;
  whatsappCount: number;
}

/**
 * Container do cartão. Só renderizado para administrador/gerente com `settings:manage` (o resumo é só
 * deles: `getIgnoredSummary` recusa os demais). Recusa de plano ou conta vem do servidor em PT-BR.
 */
export function PrivateContactsCard({ organizationId, enabled, memberScopeOn, whatsappCount }: PrivateContactsCardProps) {
  const setOrgModules = useMutation(api.orgModules.setOrgModules);
  const setPolicy = useMutation(api.ignoredChats.setPrivateContactsPolicy);
  const policy = useQuery(api.ignoredChats.getPrivateContactsPolicy, { organizationId });
  const summary = useQuery(api.ignoredChats.getIgnoredSummary, { organizationId });
  const [busy, setBusy] = useState(false);

  const onToggle = async (next: boolean) => {
    setBusy(true);
    try {
      await setOrgModules({ organizationId, modules: { privateContacts: next } });
      toast.success(next ? COPY.turnedOn : COPY.turnedOff);
    } catch (error) {
      toast.error(mutationErrorMessage(error, "Não foi possível alterar o módulo"));
    } finally {
      setBusy(false);
    }
  };

  const onPolicyChange = async (patch: Partial<PrivateContactsPolicy>) => {
    try {
      await setPolicy({ organizationId, patch });
    } catch (error) {
      toast.error(mutationErrorMessage(error, "Não foi possível salvar a escolha."));
    }
  };

  return (
    <PrivateContactsCardView
      enabled={enabled}
      policy={policy ? { whoCan: policy.whoCan, adminSees: policy.adminSees } : undefined}
      summary={summary}
      memberScopeOn={memberScopeOn}
      whatsappCount={whatsappCount}
      busy={busy}
      onToggle={(next) => void onToggle(next)}
      onPolicyChange={(patch) => void onPolicyChange(patch)}
    />
  );
}
