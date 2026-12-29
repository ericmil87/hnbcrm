import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { memberListPath } from "@/lib/teamLinks";
import { api } from "../../../../../convex/_generated/api";
import { labelForCount, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { longestIsOverall, nobodyWaits, snapshotCut, statusOf, type MemberLeads, type MemberSnapshot, waitingUncut, waitInSentence } from "../data";
import { SummaryBlock, SummaryLink } from "../parts";
import { conversationPath, isStarting } from "../self";

export function MyDaySummaryCard({ organizationId, memberId, labels }: CardProps) {
  const { now } = useCardData();
  const result = useCardQuery(api.team.getMemberSnapshot, memberId ? { organizationId, memberId, now } : "skip");
  // Quem espera há mais tempo já vem na ficha. Só o servidor de antes (sem `waitingItems`) ainda pede a lista, a mesma
  // de "Esperando sua resposta" (uma leitura para os dois cartões).
  const legacy = result.data !== undefined && result.data.waitingItems === undefined;
  const waiting = useCardQuery(
    api.team.getMemberLeads,
    legacy && memberId && result.data && result.data.member.waiting.count > 0 ? { organizationId, memberKey: memberId, bucket: "waiting", now } : "skip",
  );
  const first = result.data?.waitingItems ? result.data.waitingItems[0] : waiting.data?.items[0];
  return <MyDaySummaryView status={statusOf(result)} data={result.data} first={first} labels={labels} onRetry={result.retry} />;
}

export interface MyDaySummaryViewProps {
  status: CardStatus;
  data?: MemberSnapshot;
  /** Quem espera há mais tempo; ausente = ainda sem nome. */
  first?: MemberLeads["items"][number];
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function MyDaySummaryView({ status, data, first, labels, onRetry }: MyDaySummaryViewProps) {
  return (
    <SummaryBlock
      title={cardCopy("my_day_summary", labels).title}
      status={status}
      onRetry={onRetry}
      notice={data && snapshotCut(data.truncated, labels, ["leads", "waiting", "waitingOld"])}
    >
      {data && <Sentence data={data} first={first} labels={labels} />}
    </SummaryBlock>
  );
}

function Sentence({ data, first, labels }: { data: MemberSnapshot; first?: MemberLeads["items"][number]; labels: ResolvedLabels }) {
  const { member, now, truncated, waitingMeasured } = data;
  const { waiting } = member;
  const contacts = labels.contact.many;
  const contact = labels.contact.one;
  if (isStarting(data)) {
    return phraseByGender(labels.contact, {
      m: t`Nada em atendimento com você agora. Quando alguém passar um ${contact} para você ou um cliente escrever no seu número, aparece aqui.`,
      f: t`Nada em atendimento com você agora. Quando alguém passar uma ${contact} para você ou um cliente escrever no seu número, aparece aqui.`,
    });
  }
  const list = (bucket: "waiting" | "waiting_old" | "stalled" | "no_first_reply") => memberListPath(member.key, { bucket, now });
  const count = formatCappedCount(waiting.count, truncated.waiting);
  const old = formatCappedCount(waiting.olderThanWindow, truncated.waitingOld);
  const nobody = nobodyWaits(waiting) && waitingUncut(truncated);
  const wait = waiting.longestSince === null ? "" : waitInSentence(now - waiting.longestSince);
  const firstName = first ? (first.contactName ?? first.title) : null;
  const open = formatCappedCount(member.open, truncated.leads);
  const openWord = labelForCount(labels.contact, member.open);
  const stalled = formatCappedCount(member.stalled, truncated.leads);
  const fresh = formatCappedCount(member.noFirstReply, truncated.leads);
  const freshWord = labelForCount(labels.contact, member.noFirstReply);

  return (
    <>
      {!waitingMeasured && <Trans>O tempo de espera dos clientes ainda não é medido nesta conta.</Trans>}
      {waitingMeasured && nobody && <Trans>Ninguém está esperando resposta sua.</Trans>}
      {waitingMeasured && waiting.count === 0 && waiting.olderThanWindow > 0 && (
        <>
          <SummaryLink to={list("waiting_old")}>
            {waiting.olderThanWindow === 1 ? (
              <Trans>{old} cliente espera sua resposta há mais de 2 dias</Trans>
            ) : (
              <Trans>{old} clientes esperam sua resposta há mais de 2 dias</Trans>
            )}
          </SummaryLink>
          .
        </>
      )}
      {waitingMeasured && waiting.count > 0 && (
        <SummaryLink to={list("waiting")}>
          {waiting.count === 1 ? <Trans>{count} cliente espera sua resposta</Trans> : <Trans>{count} clientes esperam sua resposta</Trans>}
        </SummaryLink>
      )}
      {waitingMeasured && waiting.count > 0 && ". "}
      {waitingMeasured && waiting.count > 0 && waiting.olderThanWindow > 0 && (
        <>
          <SummaryLink to={list("waiting_old")}>
            {waiting.olderThanWindow === 1 ? <Trans>Mais {old} espera há mais de 2 dias</Trans> : <Trans>Mais {old} esperam há mais de 2 dias</Trans>}
          </SummaryLink>
          .{" "}
        </>
      )}
      {waitingMeasured && waiting.count > 0 && first && firstName !== null && (
        <Trans>
          Comece por <SummaryLink to={conversationPath(first)}>{firstName}</SummaryLink>, há {wait}.
        </Trans>
      )}
      {waitingMeasured && waiting.count > 0 && firstName === null && longestIsOverall(waiting, truncated) && <Trans>A espera mais longa é de {wait}.</Trans>}{" "}
      {member.noFirstReply > 0 && (
        <Trans>
          Você também recebeu{" "}
          <SummaryLink to={list("no_first_reply")}>
            {fresh} {freshWord} que ainda não chamou
          </SummaryLink>
          .
        </Trans>
      )}
      {waitingMeasured && nobody && member.noFirstReply === 0 && member.stalled > 0 && (
        <>
          {member.stalled === 1 ? (
            <Trans>
              De {open} {openWord} com você, <SummaryLink to={list("stalled")}>{stalled} está na mesma etapa há mais de 7 dias</SummaryLink>: é uma boa hora
              para retomar.
            </Trans>
          ) : (
            phraseByGender(labels.contact, {
              m: (
                <Trans>
                  Dos {open} {contacts} com você, <SummaryLink to={list("stalled")}>{stalled} estão parados há mais de 7 dias</SummaryLink>: é uma boa hora para
                  retomar.
                </Trans>
              ),
              f: (
                <Trans>
                  Das {open} {contacts} com você, <SummaryLink to={list("stalled")}>{stalled} estão paradas há mais de 7 dias</SummaryLink>: é uma boa hora para
                  retomar.
                </Trans>
              ),
            })
          )}
        </>
      )}
    </>
  );
}
