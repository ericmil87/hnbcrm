import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { formatCount } from "@/lib/format";
import { memberListPath, memberSheetPath } from "@/lib/teamLinks";
import { api } from "../../../../../convex/_generated/api";
import { phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { longestIsOverall, nobodyWaits, snapshotCut, statusOf, type TeamSnapshot, waitingUncut, waitInSentence } from "../data";
import { SummaryBlock, SummaryLink } from "../parts";

export function DaySummaryCard({ organizationId, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  return <DaySummaryView status={statusOf(result)} data={result.data} labels={labels} onRetry={result.retry} />;
}

export interface DaySummaryViewProps {
  status: CardStatus;
  data?: TeamSnapshot;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

/** Frase por regra: quem espera, a maior espera e com quem, o que está sem responsável, quem está em dia. */
export function DaySummaryView({ status, data, labels, onRetry }: DaySummaryViewProps) {
  const { title } = cardCopy("day_summary", labels);
  return (
    <SummaryBlock
      title={title}
      status={status}
      onRetry={onRetry}
      notice={data && snapshotCut(data.truncated, labels, ["leads", "waiting", "waitingOld", "people"])}
    >
      {data && <Sentence data={data} labels={labels} />}
    </SummaryBlock>
  );
}

function Sentence({ data, labels }: { data: TeamSnapshot; labels: ResolvedLabels }) {
  const { totals, needsYou, now, rows, truncated } = data;
  const { waiting } = totals;
  const team = data.activePeople >= 2;
  const contacts = labels.contact.many;
  const contact = labels.contact.one;
  const member = labels.member.one;

  if (totals.open === 0 && nobodyWaits(waiting) && waitingUncut(truncated)) {
    return phraseByGender(labels.contact, {
      m: t`Nada em atendimento agora. Quando um cliente escrever ou alguém criar um ${contact}, aparece aqui.`,
      f: t`Nada em atendimento agora. Quando um cliente escrever ou alguém criar uma ${contact}, aparece aqui.`,
    });
  }

  const longest = waiting.longestSince === null || !longestIsOverall(waiting, truncated) ? null : waitInSentence(now - waiting.longestSince);
  const owner = rows.find((r) => r.waiting.longestSince !== null && r.waiting.longestSince === waiting.longestSince);
  const ownerName = team && owner?.kind === "person" ? owner.name : null;
  const free = rows.filter((r) => r.kind === "person" && nobodyWaits(r.waiting)).length;
  const freeText = formatCount(free);
  const count = formatCappedCount(waiting.count, truncated.waiting);
  const old = formatCappedCount(waiting.olderThanWindow, truncated.waitingOld);
  const unassigned = formatCappedCount(needsYou.unassigned, truncated.leads);
  const waitingHref = memberListPath("all", { bucket: "waiting", now });

  return (
    <>
      {!data.waitingMeasured && <Trans>O tempo de espera dos clientes ainda não é medido nesta conta.</Trans>}
      {data.waitingMeasured && nobodyWaits(waiting) && waitingUncut(truncated) && <Trans>Ninguém está esperando resposta.</Trans>}
      {data.waitingMeasured && waiting.count === 0 && waiting.olderThanWindow > 0 && (
        <>
          <SummaryLink to={memberListPath("all", { bucket: "waiting_old", now })}>
            {waiting.olderThanWindow === 1 ? (
              <Trans>{old} cliente espera resposta há mais de 2 dias</Trans>
            ) : (
              <Trans>{old} clientes esperam resposta há mais de 2 dias</Trans>
            )}
          </SummaryLink>
          .
        </>
      )}
      {data.waitingMeasured && waiting.count > 0 && (
        <SummaryLink to={waitingHref}>
          {waiting.count === 1 ? <Trans>{count} cliente espera resposta</Trans> : <Trans>{count} clientes esperam resposta</Trans>}
        </SummaryLink>
      )}
      {data.waitingMeasured && waiting.count > 0 && ". "}
      {data.waitingMeasured && waiting.count > 0 && waiting.olderThanWindow > 0 && (
        <>
          <SummaryLink to={memberListPath("all", { bucket: "waiting_old", now })}>
            {waiting.olderThanWindow === 1 ? <Trans>Mais {old} espera há mais de 2 dias</Trans> : <Trans>Mais {old} esperam há mais de 2 dias</Trans>}
          </SummaryLink>
          .
        </>
      )}
      {data.waitingMeasured && longest !== null && ownerName !== null && owner && (
        <Trans>
          A espera mais longa, de {longest}, está com <SummaryLink to={memberSheetPath(owner.key, { now })}>{ownerName}</SummaryLink>.
        </Trans>
      )}
      {data.waitingMeasured && longest !== null && ownerName === null && <Trans>A espera mais longa é de {longest}.</Trans>}{" "}
      {team && needsYou.unassigned > 0 && (
        <SummaryLink to={memberListPath("none", { bucket: "open", now })}>
          {needsYou.unassigned === 1 ? (
            <Trans>
              {unassigned} {contact} ainda está sem {member}
            </Trans>
          ) : (
            <Trans>
              {unassigned} {contacts} ainda estão sem {member}
            </Trans>
          )}
        </SummaryLink>
      )}
      {team && needsYou.unassigned > 0 && ". "}
      {team && data.waitingMeasured && waiting.count > 0 && waitingUncut(truncated) && free > 0 && (
        <>{free === 1 ? t`Uma pessoa da equipe não tem ninguém esperando.` : t`${freeText} pessoas da equipe não têm ninguém esperando.`}</>
      )}
    </>
  );
}
