/**
 * Ops de repasse (`dryRun` padrão TRUE).
 *
 * `internalAcceptAnsweredHandoffs` (Painel v2, PR-3, achado 13.1): limpa o
 * acumulado de repasses que alguém JÁ respondeu (quase sempre pelo celular)
 * mas que ficaram `pending` porque ninguém tocou em "Aceitar". Mesmo critério
 * e mesma escolha de quem assume do gancho ao vivo (`lib/handoffOnReply.ts`),
 * aceitando pela porta (`acceptHandoffCore`).
 *
 * Percorre os repasses pendentes (`by_organization_and_status` com
 * `organizationId`; senão `by_status_and_created`), UMA `.paginate()` por
 * execução, `pageSize` ≤ 25. Para cada um lê até 50 mensagens da conversa
 * depois de `createdAt` (`messages.by_conversation_and_created`) e aceita se
 * houver resposta humana de verdade (`isRealHumanReply`, o mesmo critério do
 * gancho ao vivo; limite documentado lá). NÃO fecha repasse sem resposta (fila
 * legítima), de grupo nem sem `conversationId` (legado).
 *
 * Env `HANDOFF_ACCEPT_ON_REPLY`: o DRY RUN ignora a env (mostra o que SERIA
 * aceito em cada conta, para conferir antes de ligar); a execução REAL só aceita
 * nas contas com a env ligada (as outras são contadas em `flagOff` e puladas),
 * para a op nunca discordar do gancho ao vivo.
 *
 * Silenciosa: aceita com `silent: true` (sem e-mail nem sino "repasse aceito"
 * para quem pediu — dezenas de avisos de casos antigos de uma vez) e grava
 * `metadata.op` no audit e na activity de cada aceite. O silêncio NÃO cobre o
 * resto do aceite, igual ao botão: a conversa é desarquivada, os follow-ups da
 * IA viram tarefa de quem assumiu (`resolveFollowUpOutcome` pode avisar), sai o
 * webhook `handoff.accepted` (só com webhook ativo), os cartões do Telegram são
 * atualizados e os avisos de "repasse pedido" são baixados.
 *
 * Idempotente: repasse aceito sai do índice de pendentes. Saída só com
 * contagens por conta e ids (nunca telefone, e-mail ou texto). Execução real
 * encadeia as páginas e, no fim, grava UM `auditLogs` por conta afetada (a
 * tabela exige org) e um resumo em `console.log`. `countAll: true` encadeia
 * também o dry run (o total por conta sai no log da última página).
 *
 *   npx convex run opsHandoffs:internalAcceptAnsweredHandoffs '{"dryRun":true,"countAll":true}'   # pode vir antes de ligar a env
 *   npx convex run opsHandoffs:internalAcceptAnsweredHandoffs '{"dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  acceptHandoffForReply,
  isHandoffAcceptOnReplyEnabled,
  isRealHumanReply,
  resolveReplyAcceptor,
} from "./lib/handoffOnReply";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 25;
const OP_NAME = "opsHandoffs.internalAcceptAnsweredHandoffs";
const MESSAGES_PER_HANDOFF = 50;
const MAX_IDS_PER_PAGE = 50;

const orgTotalsValidator = v.object({
  organizationId: v.id("organizations"),
  pending: v.number(),
  answered: v.number(),
  accepted: v.number(),
  unanswered: v.number(),
  /** Pendentes em conta com a env desligada (real: pulados; dry run: avaliados mesmo assim). */
  flagOff: v.number(),
  skippedOther: v.number(),
  noAcceptor: v.number(),
});
type OrgTotals = typeof orgTotalsValidator.type;

function emptyOrg(organizationId: Id<"organizations">): OrgTotals {
  return { organizationId, pending: 0, answered: 0, accepted: 0, unanswered: 0, flagOff: 0, skippedOther: 0, noAcceptor: 0 };
}

function mergeOrgs(a: OrgTotals[], b: OrgTotals[]): OrgTotals[] {
  const map = new Map<string, OrgTotals>();
  for (const row of [...a, ...b]) {
    const cur = map.get(row.organizationId) ?? emptyOrg(row.organizationId);
    map.set(row.organizationId, {
      organizationId: row.organizationId,
      pending: cur.pending + row.pending,
      answered: cur.answered + row.answered,
      accepted: cur.accepted + row.accepted,
      unanswered: cur.unanswered + row.unanswered,
      flagOff: cur.flagOff + row.flagOff,
      skippedOther: cur.skippedOther + row.skippedOther,
      noAcceptor: cur.noAcceptor + row.noAcceptor,
    });
  }
  return [...map.values()];
}

export const internalAcceptAnsweredHandoffs = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    totals: v.optional(v.array(orgTotalsValidator)),
    pages: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    /** Contagens desta página, por conta. Dry run: `accepted` = os que seriam aceitos. */
    byOrganization: v.array(orgTotalsValidator),
    /** Até 50 ids de repasse aceitos (ou que seriam) nesta página. */
    acceptedHandoffIds: v.array(v.id("handoffs")),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    /** Acumulado das páginas encadeadas, por conta. */
    totals: v.array(orgTotalsValidator),
    pages: v.number(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(args.pageSize ?? DEFAULT_PAGE_SIZE)));
    const organizationId = args.organizationId;
    const base = organizationId
      ? ctx.db
          .query("handoffs")
          .withIndex("by_organization_and_status", (q) => q.eq("organizationId", organizationId).eq("status", "pending"))
      : ctx.db.query("handoffs").withIndex("by_status_and_created", (q) => q.eq("status", "pending"));
    const page = await base.paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    const byOrg = new Map<string, OrgTotals>();
    const acceptedHandoffIds: Array<Id<"handoffs">> = [];

    for (const handoff of page.page) {
      if (handoff.status !== "pending") continue;
      const row = byOrg.get(handoff.organizationId) ?? emptyOrg(handoff.organizationId);
      byOrg.set(handoff.organizationId, row);
      row.pending++;

      if (!isHandoffAcceptOnReplyEnabled(handoff.organizationId)) {
        row.flagOff++;
        if (!dryRun) continue;
      }
      const conversation = handoff.conversationId ? await ctx.db.get(handoff.conversationId) : null;
      if (
        !conversation ||
        conversation.organizationId !== handoff.organizationId ||
        conversation.kind === "group" ||
        conversation.groupChatId !== undefined ||
        !conversation.leadId
      ) {
        row.skippedOther++;
        continue;
      }

      const messages = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) =>
          q.eq("conversationId", conversation._id).gt("createdAt", handoff.createdAt)
        )
        .order("asc")
        .take(MESSAGES_PER_HANDOFF);
      const reply = messages.find((m) =>
        isRealHumanReply({
          direction: m.direction,
          senderType: m.senderType,
          senderId: m.senderId,
          isInternal: m.isInternal,
          metadata: (m.metadata ?? undefined) as Record<string, unknown> | undefined,
        })
      );
      if (!reply) {
        row.unanswered++;
        continue;
      }
      row.answered++;

      const replyArgs = {
        handoff,
        via: reply.senderId ? ("reply_app" as const) : ("reply_device" as const),
        at: reply.createdAt,
        senderMemberId: reply.senderId,
        channelConfigId: conversation.channelConfigId,
      };
      if (dryRun) {
        if (await resolveReplyAcceptor(ctx, replyArgs)) {
          row.accepted++;
          if (acceptedHandoffIds.length < MAX_IDS_PER_PAGE) acceptedHandoffIds.push(handoff._id);
        } else {
          row.noAcceptor++;
        }
        continue;
      }
      const result = await acceptHandoffForReply(ctx, { ...replyArgs, silent: true, op: OP_NAME });
      if (result.accepted) {
        row.accepted++;
        if (acceptedHandoffIds.length < MAX_IDS_PER_PAGE) acceptedHandoffIds.push(handoff._id);
      } else {
        row.noAcceptor++;
      }
    }

    const byOrganization = [...byOrg.values()];
    const totals = mergeOrgs(args.totals ?? [], byOrganization);
    const pages = (args.pages ?? 0) + 1;

    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsHandoffs.internalAcceptAnsweredHandoffs, {
        ...(organizationId ? { organizationId } : {}),
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        totals,
        pages,
      });
    }
    if (page.isDone && (!dryRun || args.countAll === true)) {
      console.log(JSON.stringify({ op: "acceptAnsweredHandoffs", dryRun, byOrg: !!organizationId, pages, totals }));
      if (!dryRun) {
        const now = Date.now();
        for (const row of totals) {
          if (row.accepted === 0) continue;
          await ctx.db.insert("auditLogs", {
            organizationId: row.organizationId,
            entityType: "organization",
            entityId: row.organizationId,
            action: "update",
            actorType: "system",
            metadata: { op: OP_NAME, ...row },
            description: `Ops: ${row.accepted} repasse(s) já respondido(s) aceito(s) em nome de quem respondeu (${row.unanswered} sem resposta continuam pendentes)`,
            severity: "medium",
            createdAt: now,
          });
        }
      }
    }

    return {
      dryRun,
      scanned: page.page.length,
      byOrganization,
      acceptedHandoffIds,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
      pages,
    };
  },
});
