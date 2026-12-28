/**
 * Equipe, Relatórios e Painel: ÚNICA porta de escrita de `metricsMemberDaily` (guard `memberMetricsPort.test.ts`).
 * Uma linha larga por (conta, dia LOCAL da conta, pessoa).
 *
 * Interruptor: env `METRICS_MEMBER_ROLLUP`, mesmo formato de `METRICS_ROLLUP` (`parseMetricsRollupFlag`).
 * Desligada = nenhuma leitura, nenhuma escrita e nenhum agendamento.
 *
 * Quem chama é a tarefa agendada `memberMetrics:internalBumpMemberDaily`, FORA da transação da mensagem (os
 * ganchos de `lib/metricsHooks.ts` só agendam). Os `resolve*` daqui leem número e membros; não os chame numa
 * porta de mensagem. Exceção: a 1ª resposta pelo aparelho depois de uma atribuição (`lib/leadAssign.firstReplyPatch`)
 * chama `resolveDeviceMemberKey` na transação, por id e uma vez por espera aberta. Ver docs/architecture/dashboard.md.
 */
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { REPLY_TIME_BUCKETS, replyTimeBucket } from "./metricsCatalog";
import { DAY_RE, parseMetricsRollupFlag } from "./metricsRules";
import { creditedMember, effectiveChannelOwner, type CreditLead, type TeamCredit } from "./teamCredit";

/** Resposta pelo celular num número sem dono efetivo (linha "Pelo aparelho"). */
export const MEMBER_KEY_DEVICE = "device";
/** `metricsMemberDaily.memberKey`. "shared"/"none" só recebem ganhos e perdidos. */
export type MemberKey = TeamCredit | typeof MEMBER_KEY_DEVICE;

/** Moeda que não serve de chave de `v.record` (vazia, não ASCII): código ISO 4217 de "sem moeda". */
const UNKNOWN_CURRENCY = "XXX";

/** O rollup por pessoa está ligado para esta conta? */
export function memberRollupEnabled(organizationId: string): boolean {
  return parseMetricsRollupFlag(process.env.METRICS_MEMBER_ROLLUP, organizationId);
}

function clean(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
function currencyKey(raw: string): string {
  const key = raw.trim().toUpperCase();
  return /^[A-Z][\x20-\x7e]{0,9}$/.test(key) ? key : UNKNOWN_CURRENCY;
}

export type MemberDailyEvent =
  | { kind: "message"; via: "app" | "device"; /** ms desde a espera do cliente, quando a mensagem fecha uma. */ replyMs?: number }
  | { kind: "closure"; closedType: "won" | "lost"; value: number; currency: string };

/** Soma os eventos na linha (conta, dia, pessoa), com UMA leitura e UMA escrita. No-op com a env desligada. */
export async function bumpMemberDaily(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; day: string; memberKey: MemberKey; events: readonly MemberDailyEvent[] }
): Promise<void> {
  if (!memberRollupEnabled(args.organizationId)) return;
  if (!DAY_RE.test(args.day) || args.events.length === 0) return;
  const row = await ctx.db
    .query("metricsMemberDaily")
    .withIndex("by_organization_and_day_and_member", (q) =>
      q.eq("organizationId", args.organizationId).eq("day", args.day).eq("memberKey", args.memberKey)
    )
    .first();

  const next = {
    msgsApp: row?.msgsApp ?? 0,
    msgsDevice: row?.msgsDevice ?? 0,
    replyCount: row?.replyCount ?? 0,
    replySumMs: row?.replySumMs ?? 0,
    replyBuckets: REPLY_TIME_BUCKETS.map((_, i) => row?.replyBuckets[i] ?? 0),
    won: row?.won ?? 0,
    lost: row?.lost ?? 0,
    ...(row?.wonValue ? { wonValue: { ...row.wonValue } } : {}),
    updatedAt: Date.now(),
  } satisfies Partial<Doc<"metricsMemberDaily">>;

  for (const event of args.events) {
    if (event.kind === "message") {
      if (event.via === "app") next.msgsApp += 1;
      else next.msgsDevice += 1;
      const replyMs = event.replyMs;
      if (replyMs !== undefined && Number.isFinite(replyMs) && replyMs >= 0) {
        const bucket = replyTimeBucket(replyMs);
        next.replyCount += 1;
        next.replySumMs += replyMs;
        next.replyBuckets[REPLY_TIME_BUCKETS.findIndex((b) => b.key === bucket)] += 1;
      }
    } else if (event.closedType === "won") {
      next.won += 1;
      if (Number.isFinite(event.value) && event.value > 0) {
        const currency = currencyKey(event.currency);
        const wonValue: Record<string, number> = next.wonValue ?? {};
        next.wonValue = { ...wonValue, [currency]: clean((wonValue[currency] ?? 0) + event.value) };
      }
    } else {
      next.lost += 1;
    }
  }

  if (row) await ctx.db.patch(row._id, next);
  else await ctx.db.insert("metricsMemberDaily", { organizationId: args.organizationId, day: args.day, memberKey: args.memberKey, ...next });
}

type ReadCtx = { db: QueryCtx["db"] };

async function loadMembers(ctx: ReadCtx, organizationId: Id<"organizations">, ids: readonly Id<"teamMembers">[]) {
  const docs = await Promise.all([...new Set(ids)].map((id) => ctx.db.get(id)));
  return docs.filter((m): m is Doc<"teamMembers"> => m !== null && m.organizationId === organizationId);
}
async function loadOwnerIds(ctx: ReadCtx, organizationId: Id<"organizations">, channelConfigId: Id<"channelConfigs">) {
  const config = await ctx.db.get(channelConfigId);
  return config && config.organizationId === organizationId ? (config.ownerMemberIds ?? []) : [];
}

/** Mensagem digitada no celular do número: dono efetivo, ou "device" (compartilhado, sem dono, sem número). */
export async function resolveDeviceMemberKey(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; channelConfigId?: Id<"channelConfigs"> }
): Promise<MemberKey> {
  if (!args.channelConfigId) return MEMBER_KEY_DEVICE;
  const owners = await loadOwnerIds(ctx, args.organizationId, args.channelConfigId);
  const owner = effectiveChannelOwner(owners, await loadMembers(ctx, args.organizationId, owners));
  return owner === "shared" || owner === "none" ? MEMBER_KEY_DEVICE : owner;
}

/**
 * A pessoa do FECHAMENTO (ganho/perda): `creditedMember` com o responsável e o número do lead no momento em que
 * ele fechou. Única: `leads.closedOwnerId` grava o valor daqui, menos quando o responsável é um admin escolhido por falta
 * de opção que não agiu sobre o lead ("shared", `lib/leadAssign.leadClosurePatch`), e o rollup recebe o mesmo valor. Responsável humano resolve sem
 * ler o número.
 */
export async function resolveClosingMember(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; lead: CreditLead }
): Promise<TeamCredit> {
  const { organizationId, lead } = args;
  const assignee = lead.assignedTo ? await loadMembers(ctx, organizationId, [lead.assignedTo]) : [];
  if (!lead.channelConfigId || assignee[0]?.type === "human") return creditedMember(lead, new Map(), assignee);
  const owners = await loadOwnerIds(ctx, organizationId, lead.channelConfigId);
  const members = await loadMembers(ctx, organizationId, owners);
  // O responsável aqui é IA ou não existe mais: não muda o resultado, só o dono do número decide.
  return creditedMember(lead, new Map([[lead.channelConfigId, owners]]), members);
}
