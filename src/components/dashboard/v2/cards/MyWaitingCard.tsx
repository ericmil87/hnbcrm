import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Kanban, Smartphone, type LucideIcon } from "lucide-react";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { Avatar } from "@/components/ui/Avatar";
import { Button, buttonClassName } from "@/components/ui/Button";
import { WaitRuler } from "@/components/ui/charts";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { usePermissions } from "@/hooks/usePermissions";
import { WAIT_LATE_MIN } from "@/lib/chartMath";
import { TAB_ROUTES } from "@/lib/routes";
import { memberListPath } from "@/lib/teamLinks";
import type { ListBucket } from "@/lib/teamSnapshotView";
import { cn } from "@/lib/utils";
import { api } from "../../../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { formatWait, nobodyWaits, snapshotCut, statusOf, type MemberLeads, type MemberSnapshot, waitingUncut } from "../data";
import { conversationPath, isStarting } from "../self";

/** Até 5 pessoas (o que a ficha traz, `MEMBER_PREVIEW_ITEMS`); o resto está na lista. */
const SHOWN = 5;
const preview = (items: MemberLeads["items"] | undefined) => items && { items };

export function MyWaitingCard({ organizationId, memberId, labels }: CardProps) {
  const { now } = useCardData();
  const { can } = usePermissions(organizationId);
  const result = useCardQuery(api.team.getMemberSnapshot, memberId ? { organizationId, memberId, now } : "skip");
  const member = result.data?.member;
  // A ficha já traz os primeiros das duas filas. Só o servidor de antes (sem esses campos) ainda pede as listas.
  const legacy = result.data !== undefined && result.data.waitingItems === undefined;
  const list = (bucket: "waiting" | "no_first_reply", count: number | undefined) =>
    legacy && memberId && count ? { organizationId, memberKey: memberId, bucket, now } : ("skip" as const);
  const waiting = useCardQuery(api.team.getMemberLeads, list("waiting", member?.waiting.count));
  const fresh = useCardQuery(api.team.getMemberLeads, list("no_first_reply", member?.noFirstReply));
  // Quem espera é o principal: a falha só na lista dos novos fica no bloco dela.
  const failed = [result, waiting].filter((r) => r.status === "error");
  const waitingFor = legacy && ((waiting.data === undefined && !!member?.waiting.count) || (fresh.status === "loading" && !!member?.noFirstReply));
  return (
    <MyWaitingView
      status={failed.length > 0 ? statusOf(failed[0]) : result.data && waitingFor ? "loading" : statusOf(result)}
      data={result.data}
      waiting={preview(result.data?.waitingItems) ?? waiting.data}
      fresh={preview(result.data?.noFirstReplyItems) ?? fresh.data}
      onRetryFresh={fresh.status === "error" ? fresh.retry : undefined}
      canConnect={can("settings", "manage")}
      labels={labels}
      onRetry={() => failed.forEach((r) => r.retry())}
    />
  );
}

export interface MyWaitingViewProps {
  status: CardStatus;
  data?: MemberSnapshot;
  /** Os primeiros que esperam resposta (o total está na ficha). */
  waiting?: Pick<MemberLeads, "items">;
  /** Os primeiros recebidos sem a primeira mensagem. */
  fresh?: Pick<MemberLeads, "items">;
  /** Presente = a lista dos novos falhou. */
  onRetryFresh?: () => void;
  canConnect: boolean;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function MyWaitingView({ status, data, waiting, fresh, onRetryFresh, canConnect, labels, onRetry }: MyWaitingViewProps) {
  const { title, definition } = cardCopy("my_waiting", labels);
  const contacts = labels.contact.many;
  const starting = data !== undefined && isStarting(data);
  const notice = data && snapshotCut(data.truncated, labels, ["waiting", "waitingOld", "people"]);
  const old = data ? formatCappedCount(data.member.waiting.olderThanWindow, data.truncated.waitingOld) : "";
  const stageName = (stageId: string) => data?.stages.find((s) => s.stageId === stageId)?.name;
  return (
    <CardFrame
      title={starting ? t`Para começar` : title}
      definition={definition}
      status={status}
      truncated={notice !== undefined}
      truncatedText={notice}
      onRetry={onRetry}
    >
      {data && starting && <StartSteps canConnect={canConnect} />}
      {data && !starting && (
        <div className="space-y-4">
          {!data.waitingMeasured ? (
            <p className="text-sm text-text-muted">
              <Trans>O tempo de espera ainda não é medido nesta conta. As conversas continuam em Conversas.</Trans>
            </p>
          ) : data.member.waiting.count === 0 && data.member.waiting.olderThanWindow > 0 ? (
            <Link
              to={memberListPath(data.member.key, { bucket: "waiting_old", now: data.now })}
              className={buttonClassName("secondary", "md", "h-auto min-h-11 py-2 text-center")}
            >
              {data.member.waiting.olderThanWindow === 1 ? (
                <Trans>{old} cliente espera sua resposta há mais de 2 dias</Trans>
              ) : (
                <Trans>{old} clientes esperam sua resposta há mais de 2 dias</Trans>
              )}
            </Link>
          ) : nobodyWaits(data.member.waiting) ? (
            waitingUncut(data.truncated) && (
              <div className="py-3">
                <p className="text-sm font-semibold text-text-primary">
                  <Trans>Ninguém esperando</Trans>
                </p>
                <p className="text-sm text-text-secondary">
                  <Trans>Quando um cliente seu escrever, ele aparece aqui.</Trans>
                </p>
              </div>
            )
          ) : (
            <div>
              <WaitRuler waitsMs={data.member.waiting.since.map((since) => data.now - since)} showScale />
              <PeopleList
                items={waiting?.items ?? []}
                total={data.member.waiting.count}
                bucket="waiting"
                data={data}
                stageName={stageName}
                action={t`Responder`}
                timed
              />
            </div>
          )}
          {data.member.noFirstReply > 0 && (
            <div className="border-t border-border pt-4">
              <h3 className="text-base font-semibold text-text-primary">
                {capitalizeLabel(phraseByGender(labels.contact, { m: t`${contacts} novos para chamar`, f: t`${contacts} novas para chamar` }))}
              </h3>
              {onRetryFresh ? (
                <div role="alert" className="py-2">
                  <p className="mb-2 text-sm text-text-muted">
                    <Trans>Não foi possível carregar esta lista.</Trans>
                  </p>
                  <Button variant="secondary" size="sm" className="min-h-11" onClick={onRetryFresh}>
                    <Trans>Tentar de novo</Trans>
                  </Button>
                </div>
              ) : (
                <PeopleList
                  items={fresh?.items ?? []}
                  total={data.member.noFirstReply}
                  bucket="no_first_reply"
                  data={data}
                  stageName={stageName}
                  action={t`Chamar`}
                />
              )}
            </div>
          )}
        </div>
      )}
    </CardFrame>
  );
}

interface PeopleListProps {
  items: MemberLeads["items"];
  total: number;
  bucket: ListBucket;
  data: MemberSnapshot;
  stageName: (stageId: string) => string | undefined;
  action: string;
  /** Mostra há quanto tempo espera (só nas filas em que `since` é a espera). */
  timed?: boolean;
}

function PeopleList({ items, total, bucket, data, stageName, action, timed = false }: PeopleListProps) {
  return (
    <>
      <ul className="divide-y divide-border">
        {items.slice(0, SHOWN).map((item) => {
          const name = item.contactName ?? item.title;
          const wait = formatWait(data.now - item.since);
          const late = data.now - item.since > WAIT_LATE_MIN * 60_000;
          const stage = stageName(item.stageId);
          return (
            <li key={item.conversationId ?? item.leadId} className="flex min-h-[60px] items-center gap-3 py-1.5">
              <span aria-hidden="true">
                <Avatar name={name} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-text-primary">{name}</p>
                <p className="truncate text-xs text-text-muted tabular-nums">
                  {timed && (
                    <span className={cn(late && "font-semibold text-semantic-error")}>
                      <Trans>há {wait}</Trans>
                    </span>
                  )}
                  {timed && stage && ", "}
                  {stage}
                </p>
              </div>
              <Link to={conversationPath(item)} aria-label={`${action}: ${name}`} className={buttonClassName("secondary", "md", "min-h-11 shrink-0")}>
                {action}
              </Link>
            </li>
          );
        })}
      </ul>
      {total > SHOWN && (
        <Link to={memberListPath(data.member.key, { bucket, now: data.now })} className={buttonClassName("ghost", "md", "mt-1 min-h-11 w-full")}>
          <Trans>Ver todos</Trans>
        </Link>
      )}
    </>
  );
}

function StartSteps({ canConnect }: { canConnect: boolean }) {
  return (
    <ul className="divide-y divide-border">
      <StartStep
        icon={Smartphone}
        title={t`Conecte o seu WhatsApp`}
        hint={canConnect ? t`Assim as respostas pelo celular também contam como suas.` : t`Peça a quem administra a conta para conectar o seu número.`}
      >
        {canConnect && (
          <Link to={`${TAB_ROUTES.settings}?secao=channels`} className={buttonClassName("primary", "md", "min-h-11 shrink-0")}>
            <Trans>Conectar</Trans>
          </Link>
        )}
      </StartStep>
      <StartStep icon={Kanban} title={t`Veja como o funil está organizado`}>
        <Link to={TAB_ROUTES.board} className={buttonClassName("secondary", "md", "min-h-11 shrink-0")}>
          <Trans>Abrir funil</Trans>
        </Link>
      </StartStep>
    </ul>
  );
}

function StartStep({ icon: Icon, title, hint, children }: { icon: LucideIcon; title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <li className="flex min-h-[60px] items-center gap-3 py-2">
      <Icon size={20} className="shrink-0 text-text-muted" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-text-primary">{title}</p>
        {hint && <p className="text-xs text-text-muted">{hint}</p>}
      </div>
      {children}
    </li>
  );
}
