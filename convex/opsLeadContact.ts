/**
 * Backfill dos carimbos de contato do lead (PR-B, 12/2026): `lastCustomerMessageAt`, `lastHumanMessageAt`,
 * `lastAiMessageAt`, `lastTeamContactAt`, `lastAutomatedMessageAt` (porta `lib/leadContact.ts`).
 *
 * `internalBackfillLeadContact` percorre `leads` (com `organizationId`, índice `by_organization`; sem, a tabela
 * toda), UMA `.paginate()` por execução. Para cada lead lê as conversas pelo índice `conversations.by_lead`
 * (mais novas primeiro, até `CONVERSATIONS_PER_LEAD`) e, de cada conversa 1 a 1, as últimas mensagens por
 * `messages.by_conversation_and_created` desc (até `MESSAGES_PER_CONVERSATION`, com teto de
 * `MESSAGES_PER_LEAD` somando as conversas). Cada mensagem é classificada pela função pura
 * `classifyMessageContact` e o maior `createdAt` de cada tipo vai para a porta (`stampLeadContact`, Math.max
 * contra o gravado). NUNCA usa `conversations.lastMessageAt` (sobe com nota interna e rascunho da IA).
 *
 * Idempotente: a porta só escreve o que cresce; a segunda passada não escreve nada (e o ao vivo, que já
 * carimba desde o deploy, nunca é regredido). Não toca `lastActivityAt` nem `updatedAt` (`updatedAt` alimenta
 * `GET /leads?updatedSince=`; os carimbos ainda não saem na API).
 *
 * Limites conhecidos (aparecem nas contagens do dry run):
 *  - Só as últimas `MESSAGES_PER_CONVERSATION` mensagens de cada conversa: se a equipe mandou mais que isso
 *    depois da última fala do cliente, `lastCustomerMessageAt` fica vazio (ou mais antigo que o real) — contado
 *    em `leadsTruncatedMissingCustomer`. O alerta trata "nunca respondido" e "já contatado" por faixas
 *    diferentes, então o efeito é o lead entrar pelo carimbo da equipe (o que interessa ao alerta).
 *  - Lead com mais de `CONVERSATIONS_PER_LEAD` conversas: as mais antigas ficam de fora (`leadsConversationCapped`).
 *  - Envio pela API com chave `actsAs:"agent"` de membro HUMANO: a mensagem não guarda a chave, então aqui conta
 *    como `human` (ao vivo conta `ai`). Os dois alimentam `lastTeamContactAt`.
 *  - Inbound importado do histórico do aparelho: pulado (`createdAt` é a hora da importação; `skipped.imported_inbound`).
 *  - Mensagens de exemplo do onboarding/seed não têm marca: contam como mensagens normais do lead de exemplo.
 *
 * Conta por transação, contra METADE dos limites do Convex (32k docs lidos → 16k; 16 MiB → 8 MiB;
 * 4.096 faixas → 2.048; 16k escritas → 8k), no pior caso de `pageSize` = 150:
 *  - faixas: 1 (página de leads) + 150 × (1 conversas + até 10 mensagens) = 1.651 ≤ 2.048;
 *  - docs: 150 leads + 150 × 10 conversas + 150 × 40 mensagens (teto por lead) = 7.650 ≤ 16.000;
 *  - escritas: ≤ 150 patches de lead + 1 agendamento (+ 1 audit no fim) ≤ 8.000;
 *  - bytes: 7.650 docs; o que pesa são as 6.000 mensagens. Como não há teto de tamanho por mensagem, a execução
 *    estima o lido (`JSON.stringify`) e, passando de `BYTES_BUDGET` (6 MiB), PARA a página antes do próximo lead,
 *    não escreve nada da página (rola de volta), e devolve `budgetHit: true` com o MESMO cursor: rode de novo com
 *    `pageSize` menor (ex.: 50). Nada é pulado em silêncio.
 *
 * Saída e logs: só contagens (nunca nome, telefone, e-mail ou texto de mensagem). A execução real encadeia as
 * páginas (`delayMs` entre elas, padrão 500) e, no fim, grava UM `auditLogs` quando há `organizationId` e um
 * resumo em `console.log`. Dry run devolve as contagens de UMA página (`countAll: true` encadeia também o dry
 * run, sem escrever; o total sai no log da última página).
 *
 * Rollout: deploy (campos + índice + escritores ao vivo) → dry run → real. Os leitores (PR-C/D/E) só depois do
 * real em PROD: o índice novo não tem fallback.
 *
 *   npx convex run opsLeadContact:internalBackfillLeadContact '{"dryRun":true}'
 *   npx convex run opsLeadContact:internalBackfillLeadContact '{"dryRun":true,"countAll":true}'
 *   npx convex run opsLeadContact:internalBackfillLeadContact '{"dryRun":false}'
 *   npx convex run opsLeadContact:internalBackfillLeadContact '{"organizationId":"<id>","dryRun":true}'
 * PROD (sempre depois do dry run em PROD):
 *   npx convex run --prod opsLeadContact:internalBackfillLeadContact '{"dryRun":true,"countAll":true}'
 *   npx convex run --prod opsLeadContact:internalBackfillLeadContact '{"dryRun":false}'
 *
 * Cursor: o de uma execução COM `organizationId` não vale numa SEM (índices diferentes) e vice-versa.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  classifyMessageContact,
  leadContactPatch,
  stampLeadContact,
  type ContactSkipReason,
  type ContactUnknownReason,
  type LeadContactBy,
  type LeadContactStamp,
} from "./lib/leadContact";

export const DEFAULT_PAGE_SIZE = 150;
export const MAX_PAGE_SIZE = 150;
/** Conversas lidas por lead (mais novas primeiro). Quase todo lead tem 1 ou 2; o teto segura as faixas. */
export const CONVERSATIONS_PER_LEAD = 10;
/** Últimas mensagens lidas por conversa. */
export const MESSAGES_PER_CONVERSATION = 20;
/** Teto de mensagens por lead somando as conversas (segura os docs lidos: 150 × 40 = 6.000). */
export const MESSAGES_PER_LEAD = 40;
/** Orçamento ESTIMADO de bytes lidos por execução (metade de 16 MiB, com folga para leads e conversas). */
export const BYTES_BUDGET = 6 * 1024 * 1024;
const DEFAULT_DELAY_MS = 500;
const MAX_DELAY_MS = 60_000;

const kindCounts = {
  customer: v.number(),
  human: v.number(),
  ai: v.number(),
  automated: v.number(),
};
const fieldCounts = {
  lastCustomerMessageAt: v.number(),
  lastHumanMessageAt: v.number(),
  lastAiMessageAt: v.number(),
  lastTeamContactAt: v.number(),
  lastAutomatedMessageAt: v.number(),
};
const skipCounts = {
  internal: v.number(),
  test_command: v.number(),
  demo: v.number(),
  imported_inbound: v.number(),
};
const unknownCounts = {
  inbound_not_contact: v.number(),
  outbound_contact_sender: v.number(),
  human_without_sender: v.number(),
  unknown_direction: v.number(),
};

const totalsValidator = v.object({
  pages: v.number(),
  scanned: v.number(),
  leadsWritten: v.number(),
  wouldWrite: v.object(fieldCounts),
  leadsWithoutMessages: v.number(),
  leadsTruncatedMissingCustomer: v.number(),
  leadsConversationCapped: v.number(),
  conversationsRead: v.number(),
  groupConversationsSkipped: v.number(),
  messagesRead: v.number(),
  classified: v.object(kindCounts),
  skipped: v.object(skipCounts),
  unclassified: v.object(unknownCounts),
});
type Totals = typeof totalsValidator.type;

function emptyTotals(): Totals {
  return {
    pages: 0,
    scanned: 0,
    leadsWritten: 0,
    wouldWrite: { lastCustomerMessageAt: 0, lastHumanMessageAt: 0, lastAiMessageAt: 0, lastTeamContactAt: 0, lastAutomatedMessageAt: 0 },
    leadsWithoutMessages: 0,
    leadsTruncatedMissingCustomer: 0,
    leadsConversationCapped: 0,
    conversationsRead: 0,
    groupConversationsSkipped: 0,
    messagesRead: 0,
    classified: { customer: 0, human: 0, ai: 0, automated: 0 },
    skipped: { internal: 0, test_command: 0, demo: 0, imported_inbound: 0 },
    unclassified: { inbound_not_contact: 0, outbound_contact_sender: 0, human_without_sender: 0, unknown_direction: 0 },
  };
}

function addTotals(a: Totals, b: Totals): Totals {
  const sum = <T extends Record<string, number>>(x: T, y: T): T => {
    const out = { ...x };
    for (const k of Object.keys(y) as Array<keyof T>) out[k] = ((x[k] ?? 0) + y[k]) as T[keyof T];
    return out;
  };
  return {
    pages: a.pages + b.pages,
    scanned: a.scanned + b.scanned,
    leadsWritten: a.leadsWritten + b.leadsWritten,
    wouldWrite: sum(a.wouldWrite, b.wouldWrite),
    leadsWithoutMessages: a.leadsWithoutMessages + b.leadsWithoutMessages,
    leadsTruncatedMissingCustomer: a.leadsTruncatedMissingCustomer + b.leadsTruncatedMissingCustomer,
    leadsConversationCapped: a.leadsConversationCapped + b.leadsConversationCapped,
    conversationsRead: a.conversationsRead + b.conversationsRead,
    groupConversationsSkipped: a.groupConversationsSkipped + b.groupConversationsSkipped,
    messagesRead: a.messagesRead + b.messagesRead,
    classified: sum(a.classified, b.classified),
    skipped: sum(a.skipped, b.skipped),
    unclassified: sum(a.unclassified, b.unclassified),
  };
}

function approxBytes(doc: unknown): number {
  return JSON.stringify(doc).length;
}

export const internalBackfillLeadContact = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    /** Esta página (real: o que foi escrito; dry run: o que seria). */
    page: totalsValidator,
    /** Acumulado da cadeia (inclui esta página). */
    totals: totalsValidator,
    /** Orçamento de bytes estourado: nada desta página foi escrito; rode de novo com o MESMO cursor e `pageSize` menor. */
    budgetHit: v.boolean(),
    /** Cursor desta execução (para repetir a página quando `budgetHit`). */
    cursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(Number.isFinite(args.pageSize) ? args.pageSize! : DEFAULT_PAGE_SIZE)));
    const delayMs = Math.max(0, Math.min(MAX_DELAY_MS, Math.floor(Number.isFinite(args.delayMs) ? args.delayMs! : DEFAULT_DELAY_MS)));
    const organizationId = args.organizationId;
    const cursor = args.cursor ?? null;
    const base = organizationId
      ? ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      : ctx.db.query("leads");
    const result = await base.paginate({ cursor, numItems: pageSize });

    const page = emptyTotals();
    page.pages = 1;
    let bytes = 0;
    const writes: Array<{ lead: Doc<"leads">; stamps: LeadContactStamp[] }> = [];

    for (const lead of result.page) {
      page.scanned++;
      bytes += approxBytes(lead);
      const conversations = await ctx.db
        .query("conversations")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .order("desc")
        .take(CONVERSATIONS_PER_LEAD);
      if (conversations.length >= CONVERSATIONS_PER_LEAD) page.leadsConversationCapped++;
      page.conversationsRead += conversations.length;

      const latest: Partial<Record<LeadContactBy, number>> = {};
      let messagesForLead = 0;
      let truncated = false;
      for (const conversation of conversations) {
        bytes += approxBytes(conversation);
        // Conversa de lead nunca é grupo (grupo não tem lead); defensivo para dado antigo.
        if (conversation.kind === "group" || conversation.organizationId !== lead.organizationId) {
          page.groupConversationsSkipped++;
          continue;
        }
        const room = Math.min(MESSAGES_PER_CONVERSATION, MESSAGES_PER_LEAD - messagesForLead);
        if (room <= 0) {
          truncated = true;
          break;
        }
        const messages = await ctx.db
          .query("messages")
          .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id))
          .order("desc")
          .take(room);
        if (messages.length >= room) truncated = true;
        messagesForLead += messages.length;
        page.messagesRead += messages.length;
        for (const m of messages) {
          bytes += approxBytes(m);
          const c = classifyMessageContact(m);
          if (c.by) {
            page.classified[c.by]++;
            latest[c.by] = Math.max(latest[c.by] ?? 0, m.createdAt);
          } else if ("skip" in c) {
            page.skipped[c.skip as ContactSkipReason]++;
          } else {
            page.unclassified[c.unknown as ContactUnknownReason]++;
          }
        }
      }

      if (bytes > BYTES_BUDGET) {
        // Página pesada demais: nada é escrito (as escritas ficam para depois do laço) e a mesma página é devolvida.
        console.log(JSON.stringify({ op: "backfillLeadContact", budgetHit: true, byOrg: !!organizationId, scannedBeforeStop: page.scanned }));
        const totals = args.totals ?? emptyTotals();
        return { dryRun, page, totals, budgetHit: true, cursor, isDone: false, continueCursor: cursor, scheduledNext: false };
      }

      if (messagesForLead === 0) page.leadsWithoutMessages++;
      if (truncated && latest.customer === undefined && lead.lastCustomerMessageAt === undefined) page.leadsTruncatedMissingCustomer++;

      const stamps: LeadContactStamp[] = (Object.keys(latest) as LeadContactBy[]).map((by) => ({ by, at: latest[by]! }));
      if (stamps.length === 0) continue;
      const patch = leadContactPatch(lead, stamps);
      const fields = Object.keys(patch) as Array<keyof typeof page.wouldWrite>;
      if (fields.length === 0) continue;
      for (const f of fields) page.wouldWrite[f]++;
      page.leadsWritten++;
      writes.push({ lead, stamps });
    }

    // Escritas só depois de toda a leitura (o corte de orçamento acima devolve antes de escrever qualquer coisa).
    if (!dryRun) {
      for (const w of writes) await stampLeadContact(ctx, w.lead, w.stamps);
    }

    const totals = addTotals(args.totals ?? emptyTotals(), page);
    const chain = !result.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(dryRun ? 0 : delayMs, internal.opsLeadContact.internalBackfillLeadContact, {
        ...(organizationId ? { organizationId } : {}),
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: result.continueCursor,
        pageSize,
        delayMs,
        totals,
      });
    }
    if (result.isDone && (!dryRun || args.countAll === true)) {
      console.log(JSON.stringify({ op: "backfillLeadContact", dryRun, byOrg: !!organizationId, ...totals }));
      if (!dryRun && organizationId && totals.leadsWritten > 0) {
        await ctx.db.insert("auditLogs", {
          organizationId,
          entityType: "organization",
          entityId: organizationId,
          action: "update",
          actorType: "system",
          metadata: { op: "opsLeadContact.internalBackfillLeadContact", scanned: totals.scanned, leadsWritten: totals.leadsWritten, pages: totals.pages },
          description: `Ops: carimbos de contato preenchidos em ${totals.leadsWritten} lead(s) de ${totals.scanned}`,
          severity: "low",
          createdAt: Date.now(),
        });
      }
    }

    return {
      dryRun,
      page,
      totals,
      budgetHit: false,
      cursor,
      isDone: result.isDone,
      continueCursor: result.isDone ? null : result.continueCursor,
      scheduledNext: chain,
    };
  },
});
