/**
 * Backfill dos carimbos de contato do lead (PR-B, 12/2026): `lastCustomerMessageAt`, `lastHumanMessageAt`,
 * `lastAiMessageAt`, `lastTeamContactAt`, `lastAutomatedMessageAt` (porta `lib/leadContact.ts`).
 *
 * `internalBackfillLeadContact` percorre `leads` (com `organizationId`, índice `by_organization`; sem, a tabela
 * toda), UMA `.paginate()` por execução. Para cada lead lê as conversas pelo índice `conversations.by_lead`
 * (as `CONVERSATIONS_PER_LEAD` mais novas; LIDAS na ordem de atividade, `lastMessageAt ?? createdAt` desc, para o
 * teto de mensagens não matar a conversa viva) e, de cada conversa 1 a 1, as últimas mensagens por
 * `messages.by_conversation_and_created` desc (até `MESSAGES_PER_CONVERSATION`, com teto de
 * `MESSAGES_PER_LEAD` somando as conversas). Cada mensagem é classificada pela função pura
 * `classifyMessageContact` e o maior `createdAt` de cada tipo vai para a porta (`stampLeadContact`, Math.max
 * contra o gravado). `conversations.lastMessageAt` NUNCA vira carimbo (sobe com nota interna e rascunho da IA):
 * serve só para decidir a ordem de leitura. Fora do carimbo: envio com `deliveryStatus: "failed"` (não chegou) e
 * `createdAt` no futuro (contados em `skipped.failed_delivery`/`skipped.future_date`).
 *
 * Idempotente: a porta só escreve o que cresce; a segunda passada não escreve nada (e o ao vivo, que já
 * carimba desde o deploy, nunca é regredido). Não toca `lastActivityAt` nem `updatedAt`. Os carimbos SAEM na API
 * (`GET /api/v1/leads` espalha o documento do lead), mas como o backfill não sobe `updatedAt`, quem sincroniza por
 * `updatedSince` não vê os valores preenchidos aqui até a próxima mudança do lead (aceito e documentado).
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
 *    estima o lido (`JSON.stringify`) e, passando de `BYTES_BUDGET` (6 MiB), para de ler e NÃO escreve nada da
 *    página. Com `pageSize` > 1, a cadeia reagenda o MESMO cursor com metade do tamanho e os mesmos totais
 *    (`budgetHalvings`; o log traz o cursor opaco); depois de uma página que passa, o tamanho volta a dobrar até o
 *    pedido. Com `pageSize` 1 e ainda acima, o lead é pulado (`leadsSkippedOverBudget`, cursor no log) e a cadeia
 *    segue. Dry run sem `countAll` só devolve `budgetHit` e o `nextPageSize` sugerido. Nada para em silêncio.
 *    Limite: o corte é checado entre conversas; uma única conversa com 20 mensagens perto de 1 MiB cada ainda pode
 *    estourar o teto real do Convex: a execução falha com erro visível, e o cursor está nos argumentos da função
 *    agendada (painel do Convex) para retomar com `pageSize` 1.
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
  LEAD_CONTACT_FIELDS,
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
/**
 * Leads que ganhariam/ganharam cada carimbo. Chaves curtas (não os nomes dos campos do lead) de propósito: este
 * arquivo grava os carimbos SÓ pela porta, e o guard `leadContactPort.test.ts` o vigia como qualquer outro.
 * Ordem alinhada com `LEAD_CONTACT_FIELDS`.
 */
const WOULD_WRITE_KEYS = ["customer", "human", "ai", "team", "automated"] as const;
const wouldWriteCounts = {
  customer: v.number(),
  human: v.number(),
  ai: v.number(),
  team: v.number(),
  automated: v.number(),
};
const skipCounts = {
  internal: v.number(),
  test_command: v.number(),
  demo: v.number(),
  imported_inbound: v.number(),
  /** Envio que falhou (`deliveryStatus: "failed"`): não chegou ao cliente. */
  failed_delivery: v.number(),
  /** `createdAt` no futuro (relógio errado): nunca vira carimbo. */
  future_date: v.number(),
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
  wouldWrite: v.object(wouldWriteCounts),
  leadsWithoutMessages: v.number(),
  leadsTruncatedMissingCustomer: v.number(),
  leadsConversationCapped: v.number(),
  /** Lead que sozinho (página de 1) passou do orçamento de bytes: pulado, sem carimbo (ver no log o cursor). */
  leadsSkippedOverBudget: v.number(),
  /** Vezes que a cadeia repetiu uma página com metade do tamanho por causa do orçamento de bytes. */
  budgetHalvings: v.number(),
  conversationsRead: v.number(),
  /** Conversa de grupo pendurada num lead (não deveria existir; defensivo). */
  conversationsSkippedGroup: v.number(),
  /** Conversa de outra org pendurada num lead (não deveria existir; defensivo). */
  conversationsSkippedOtherOrg: v.number(),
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
    wouldWrite: { customer: 0, human: 0, ai: 0, team: 0, automated: 0 },
    leadsWithoutMessages: 0,
    leadsTruncatedMissingCustomer: 0,
    leadsConversationCapped: 0,
    leadsSkippedOverBudget: 0,
    budgetHalvings: 0,
    conversationsRead: 0,
    conversationsSkippedGroup: 0,
    conversationsSkippedOtherOrg: 0,
    messagesRead: 0,
    classified: { customer: 0, human: 0, ai: 0, automated: 0 },
    skipped: { internal: 0, test_command: 0, demo: 0, imported_inbound: 0, failed_delivery: 0, future_date: 0 },
    unclassified: { inbound_not_contact: 0, outbound_contact_sender: 0, human_without_sender: 0, unknown_direction: 0 },
  };
}

function addTotals(a: Totals, b: Totals): Totals {
  const sum = <T extends Record<string, number>>(x: T, y: T): T => {
    const out = { ...x };
    for (const k of Object.keys(y) as Array<keyof T>) out[k] = ((x[k] ?? 0) + y[k]) as T[keyof T];
    return out;
  };
  const scalar = (k: Exclude<keyof Totals, "wouldWrite" | "classified" | "skipped" | "unclassified">) => a[k] + b[k];
  return {
    pages: scalar("pages"),
    scanned: scalar("scanned"),
    leadsWritten: scalar("leadsWritten"),
    wouldWrite: sum(a.wouldWrite, b.wouldWrite),
    leadsWithoutMessages: scalar("leadsWithoutMessages"),
    leadsTruncatedMissingCustomer: scalar("leadsTruncatedMissingCustomer"),
    leadsConversationCapped: scalar("leadsConversationCapped"),
    leadsSkippedOverBudget: scalar("leadsSkippedOverBudget"),
    budgetHalvings: scalar("budgetHalvings"),
    conversationsRead: scalar("conversationsRead"),
    conversationsSkippedGroup: scalar("conversationsSkippedGroup"),
    conversationsSkippedOtherOrg: scalar("conversationsSkippedOtherOrg"),
    messagesRead: scalar("messagesRead"),
    classified: sum(a.classified, b.classified),
    skipped: sum(a.skipped, b.skipped),
    unclassified: sum(a.unclassified, b.unclassified),
  };
}

function approxBytes(doc: unknown): number {
  return JSON.stringify(doc).length;
}

/** Ordem de LEITURA das conversas: a mais ativa primeiro (o teto de mensagens por lead não pode matar a conversa viva). */
function byActivityDesc(a: Doc<"conversations">, b: Doc<"conversations">): number {
  return (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt);
}

const clampInt = (raw: number | undefined, fallback: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.floor(raw !== undefined && Number.isFinite(raw) ? raw : fallback)));

export const internalBackfillLeadContact = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    /** Tamanho pedido pelo operador; depois de uma página reduzida pelo orçamento, a cadeia volta a crescer até ele. */
    basePageSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    /** Orçamento estimado de bytes por execução (só para teste/diagnóstico; limitado a `BYTES_BUDGET`). */
    bytesBudget: v.optional(v.number()),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    /** Esta página (real: o que foi escrito; dry run: o que seria). Com `budgetHit`, o que foi lido antes do corte. */
    page: totalsValidator,
    /** Acumulado da cadeia (sem a página cortada). */
    totals: totalsValidator,
    /** Orçamento de bytes estourado com `pageSize` > 1: nada desta página foi escrito; a cadeia repete o MESMO cursor com metade do tamanho. */
    budgetHit: v.boolean(),
    /** Cursor desta execução. */
    cursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    /** Tamanho de página da próxima execução agendada (ou sugerido, num dry run sem `countAll`). */
    nextPageSize: v.number(),
    scheduledNext: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const chained = !dryRun || args.countAll === true;
    const pageSize = clampInt(args.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
    const basePageSize = clampInt(args.basePageSize, pageSize, pageSize, MAX_PAGE_SIZE);
    const delayMs = clampInt(args.delayMs, DEFAULT_DELAY_MS, 0, MAX_DELAY_MS);
    const bytesBudget = clampInt(args.bytesBudget, BYTES_BUDGET, 1, BYTES_BUDGET);
    const organizationId = args.organizationId;
    const cursor = args.cursor ?? null;
    const prevTotals = args.totals ?? emptyTotals();
    const now = Date.now();
    const base = organizationId
      ? ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      : ctx.db.query("leads");
    const result = await base.paginate({ cursor, numItems: pageSize });

    const scheduleNext = async (nextCursor: string | null, nextPageSize: number, totals: Totals) => {
      await ctx.scheduler.runAfter(dryRun ? 0 : delayMs, internal.opsLeadContact.internalBackfillLeadContact, {
        ...(organizationId ? { organizationId } : {}),
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: nextCursor,
        pageSize: nextPageSize,
        basePageSize,
        delayMs,
        ...(args.bytesBudget !== undefined ? { bytesBudget } : {}),
        totals,
      });
    };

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
      // `by_lead` desc = ordem de criação. Só para decidir a ORDEM DE LEITURA (o carimbo vem sempre das mensagens),
      // a conversa mais ativa vai primeiro: senão uma conversa velha e viva perde o teto de 40 para outras novas e paradas.
      conversations.sort(byActivityDesc);

      const latest: Partial<Record<LeadContactBy, number>> = {};
      let messagesForLead = 0;
      let truncated = false;
      for (const conversation of conversations) {
        if (bytes > bytesBudget) break; // já passou: não lê mais nada deste lead
        bytes += approxBytes(conversation);
        // Conversa de lead nunca é grupo nem de outra org; defensivo para dado antigo.
        if (conversation.kind === "group") {
          page.conversationsSkippedGroup++;
          continue;
        }
        if (conversation.organizationId !== lead.organizationId) {
          page.conversationsSkippedOtherOrg++;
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
          // Envio que falhou não chegou ao cliente (ao vivo o carimbo é gravado no commit: limite documentado).
          if (m.deliveryStatus === "failed") {
            page.skipped.failed_delivery++;
            continue;
          }
          if (m.createdAt > now) {
            page.skipped.future_date++;
            continue;
          }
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

      if (bytes > bytesBudget) {
        if (pageSize > 1) {
          // Página pesada demais: nada é escrito (as escritas ficam para depois do laço). A cadeia repete o MESMO
          // cursor com metade do tamanho e os MESMOS totais; nunca para em silêncio.
          const nextPageSize = Math.max(1, Math.floor(pageSize / 2));
          const totals = { ...prevTotals, budgetHalvings: prevTotals.budgetHalvings + 1 };
          // Cursor é opaco (posição no índice, sem PII).
          console.log(JSON.stringify({ op: "backfillLeadContact", budgetHit: true, byOrg: !!organizationId, cursor, pageSize, nextPageSize }));
          if (chained) await scheduleNext(cursor, nextPageSize, totals);
          return { dryRun, page, totals, budgetHit: true, cursor, isDone: false, continueCursor: cursor, nextPageSize, scheduledNext: chained };
        }
        // Página de 1 lead e ainda acima do orçamento: pula ESTE lead (contado e logado) e segue para o próximo.
        page.leadsSkippedOverBudget++;
        console.log(JSON.stringify({ op: "backfillLeadContact", leadSkippedOverBudget: true, byOrg: !!organizationId, cursor }));
        continue;
      }

      if (messagesForLead === 0) page.leadsWithoutMessages++;
      if (truncated && latest.customer === undefined && lead.lastCustomerMessageAt === undefined) page.leadsTruncatedMissingCustomer++;

      const stamps: LeadContactStamp[] = (Object.keys(latest) as LeadContactBy[]).map((by) => ({ by, at: latest[by]! }));
      if (stamps.length === 0) continue;
      const patch = leadContactPatch(lead, stamps);
      let grows = false;
      LEAD_CONTACT_FIELDS.forEach((field, i) => {
        if (patch[field] === undefined) return;
        page.wouldWrite[WOULD_WRITE_KEYS[i]]++;
        grows = true;
      });
      if (!grows) continue;
      page.leadsWritten++;
      writes.push({ lead, stamps });
    }

    // Escritas só depois de toda a leitura (o corte de orçamento acima devolve antes de escrever qualquer coisa).
    if (!dryRun) {
      for (const w of writes) await stampLeadContact(ctx, w.lead, w.stamps);
    }

    const totals = addTotals(prevTotals, page);
    // Página reduzida pelo orçamento que passou: volta a crescer até o tamanho pedido.
    const nextPageSize = Math.min(basePageSize, pageSize * 2);
    const chain = !result.isDone && chained;
    if (chain) await scheduleNext(result.continueCursor, nextPageSize, totals);
    if (result.isDone && chained) {
      console.log(JSON.stringify({ op: "backfillLeadContact", dryRun, byOrg: !!organizationId, ...totals }));
      if (!dryRun && organizationId && (totals.leadsWritten > 0 || totals.leadsSkippedOverBudget > 0)) {
        await ctx.db.insert("auditLogs", {
          organizationId,
          entityType: "organization",
          entityId: organizationId,
          action: "update",
          actorType: "system",
          metadata: {
            op: "opsLeadContact.internalBackfillLeadContact",
            scanned: totals.scanned,
            leadsWritten: totals.leadsWritten,
            leadsSkippedOverBudget: totals.leadsSkippedOverBudget,
            pages: totals.pages,
          },
          description: `Ops: carimbos de contato preenchidos em ${totals.leadsWritten} lead(s) de ${totals.scanned}`,
          severity: "low",
          createdAt: now,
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
      nextPageSize,
      scheduledNext: chain,
    };
  },
});
