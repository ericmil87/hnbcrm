import { CheckCircle2, ChevronRight, Clock, Info, MessageCircle, SlidersHorizontal } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import {
  attentionAfterLabel,
  noContactCountLabel,
  noContactSinceLabel,
} from "@/lib/noContactAttention";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

export type NoContactAttentionData = FunctionReturnType<typeof api.attentionNoContact.listNoContactAttention>;
type Group = NoContactAttentionData["groups"][number];
type Lead = Group["leads"][number];

interface NoContactPanelProps {
  data: NoContactAttentionData;
  /** Hora cheia usada na consulta; os dias são contados contra ela. */
  now: number;
  /** Quem edita etapas (admin/gerente) recebe o atalho para o funil no estado vazio. */
  canEditStages: boolean;
  onOpenLead: (leadId: Id<"leads">) => void;
  onGoToFunnel: () => void;
}

/** Conteúdo da aba "Sem contato": grupos por etapa, uma linha por lead. Sem Convex (o contêiner traz os dados). */
export function NoContactPanel({ data, now, canEditStages, onOpenLead, onGoToFunnel }: NoContactPanelProps) {
  // Com leitura cortada, "nenhuma etapa" pode ser só etapa que o servidor não chegou a ler.
  if (data.configuredStageCount === 0 && !data.totalTruncated) {
    return (
      <EmptyState
        icon={SlidersHorizontal}
        title={t`Nenhuma etapa com aviso ligado`}
        description={t`Ligue o aviso na edição de uma etapa do funil e os leads sem contato nosso há X dias aparecem aqui.`}
        action={canEditStages ? { label: t`Ir ao funil`, onClick: onGoToFunnel } : undefined}
      >
        {!canEditStages && (
          <p className="text-xs text-text-muted">
            <Trans>Quem administra o funil pode ligar o aviso.</Trans>
          </p>
        )}
      </EmptyState>
    );
  }

  if (data.groups.length === 0 && data.totalTruncated) {
    return (
      <EmptyState
        icon={Info}
        title={t`Lista parcial`}
        description={t`Nem todos os funis e etapas foram conferidos. Abra o funil para ver tudo.`}
        action={{ label: t`Ir ao funil`, onClick: onGoToFunnel }}
        secondaryAction={canEditStages ? { label: t`Configurar o aviso nas etapas`, onClick: onGoToFunnel } : undefined}
      />
    );
  }

  // Lista cortada com zero visível não é "ninguém": a leitura parou antes de conferir tudo.
  if (data.total === 0 && !data.totalTruncated) {
    const stages = data.configuredStageCount;
    return (
      <EmptyState
        icon={CheckCircle2}
        title={t`Ninguém sem contato`}
        description={
          stages === 1
            ? t`Nenhum lead passou do prazo na etapa com aviso ligado.`
            : t`Nenhum lead passou do prazo nas ${stages} etapas com aviso ligado.`
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      {data.groups.map((group) => (
        <GroupSection key={group.stageId} group={group} now={now} onOpenLead={onOpenLead} />
      ))}
      {data.totalTruncated && (
        <p className="text-caption text-text-muted">
          <Trans>A lista não cobre todas as etapas ou todos os leads. Abra o funil para ver tudo.</Trans>
        </p>
      )}
    </div>
  );
}

function GroupSection({
  group,
  now,
  onOpenLead,
}: {
  group: Group;
  now: number;
  onOpenLead: (leadId: Id<"leads">) => void;
}) {
  const headingId = `no-contact-${group.stageId}`;
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pb-2">
        {/* A cor é dado da etapa (escolhida pela pessoa), por isso vem por style. */}
        <span
          aria-hidden="true"
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: group.stageColor }}
        />
        <h2 id={headingId} className="min-w-0 truncate text-sm font-semibold text-text-primary">
          {group.boardName} · {group.stageName}
        </h2>
        <Badge variant={group.count > 0 ? "warning" : "default"} className="tabular-nums">
          {noContactCountLabel(group.count, group.truncated)}
        </Badge>
        <span className="text-caption text-text-muted">{attentionAfterLabel(group.attentionAfterDays)}</span>
      </header>
      {group.leads.length === 0 ? (
        <p className="text-caption text-text-muted">
          {group.truncated ? (
            <Trans>Lista parcial: não deu para conferir todos os leads desta etapa. Abra o funil para ver tudo.</Trans>
          ) : (
            <Trans>Ninguém passou do prazo nesta etapa.</Trans>
          )}
        </p>
      ) : (
        <ul className="-mx-4 divide-y divide-border-subtle border-y border-border-subtle md:mx-0 md:overflow-hidden md:rounded-card md:border">
          {group.leads.map((lead) => (
            <LeadRow key={lead.leadId} lead={lead} now={now} onOpen={() => onOpenLead(lead.leadId)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function LeadRow({ lead, now, onOpen }: { lead: Lead; now: number; onOpen: () => void }) {
  const waiting = lead.kind === "customer_waiting";
  const KindIcon = waiting ? MessageCircle : Clock;
  const contact = lead.contactName && lead.contactName !== lead.title ? lead.contactName : null;
  const assignee = lead.assigneeName ?? t`Sem responsável`;
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          "flex w-full min-w-0 min-h-[72px] items-center gap-3 px-4 py-3 text-left transition-colors",
          "[@media(hover:hover)]:hover:bg-surface-overlay active:bg-surface-overlay",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-semibold text-text-primary">{lead.title}</span>
          <span className="truncate text-caption text-text-secondary">
            {contact ? `${contact} · ${assignee}` : assignee}
          </span>
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.5 text-caption tabular-nums",
              waiting ? "font-medium text-semantic-warning" : "text-text-muted"
            )}
          >
            <KindIcon size={12} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{noContactSinceLabel(lead.kind, lead.sinceAt, now)}</span>
          </span>
        </span>
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-text-muted" />
      </button>
    </li>
  );
}

interface NoContactTabContentProps extends Omit<NoContactPanelProps, "data"> {
  /** Relógio do aparelho fora da faixa aceita: a consulta nem sai. */
  clockInvalid: boolean;
  /** `undefined` = carregando. */
  data: NoContactAttentionData | undefined;
}

/** O que a aba "Sem contato" mostra: relógio inválido, carregando ou a lista. */
export function NoContactTabContent({ clockInvalid, data, ...panel }: NoContactTabContentProps) {
  if (clockInvalid) {
    return (
      <p role="alert" className="py-10 text-center text-sm text-text-secondary">
        <Trans>Confira a data e a hora do aparelho.</Trans>
      </p>
    );
  }
  if (data === undefined) {
    return (
      <div className="flex justify-center items-center h-48">
        <Spinner size="lg" />
      </div>
    );
  }
  return <NoContactPanel data={data} {...panel} />;
}
