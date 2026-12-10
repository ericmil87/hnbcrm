// Tabelas da administração da PLATAFORMA (painel /admin, acima das organizações).
// Exceção deliberada ao invariante "toda tabela tem organizationId": são dados da
// plataforma (contadores do dia, auditoria do super-admin, presença por usuário), lidos só
// por funções que passam por `requirePlatformAdmin` (`convex/lib/platformAdmin.ts`) ou por
// internas. Decisões: docs/architecture/platform-admin.md.
import { defineTable } from "convex/server";
import { v } from "convex/values";

/** Contagem de orgs por status do plano (chaves fixas: `v.record` com chave literal não sobe). */
export const orgsByStatusValidator = v.object({
  trial: v.number(),
  active: v.number(),
  past_due: v.number(),
  read_only: v.number(),
  canceled: v.number(),
  // Inclui org sem `billing` (o mesmo que legacy para entitlements).
  legacy: v.number(),
});

/** Fotografia diária (medidores), gravada pelo cron `platformStats.internalRefreshPlatformSnapshot`. */
export const platformSnapshotValidator = v.object({
  at: v.number(),
  totalUsers: v.number(),
  totalOrgs: v.number(),
  orgsByStatus: orgsByStatusValidator,
  payingOrgs: v.number(),
  /** MRR em centavos (definição em `monthlyRecurringCents`, `lib/platformStats.ts`). */
  mrrCents: v.number(),
});

export const platformTables = {
  // Um documento por dia CIVIL de São Paulo (`day` "AAAA-MM-DD"). Contadores de evento só pela
  // porta `bumpPlatformStat` (`lib/platformStats.ts`) ou recomputados (signups, backfill).
  platformDailyStats: defineTable({
    day: v.string(),
    signups: v.number(),
    orgsCreated: v.number(),
    trialsStarted: v.number(),
    subscriptionsActivated: v.number(),
    subscriptionsCanceled: v.number(),
    paymentsCount: v.number(),
    paymentsCents: v.number(),
    refundsCents: v.number(),
    ticketsOpened: v.optional(v.number()),
    snapshot: v.optional(platformSnapshotValidator),
    updatedAt: v.number(),
  }).index("by_day", ["day"]),

  // Ações de ESCRITA do super-admin (o painel v1 é só leitura). Sem PII no `summary`.
  platformAdminAudit: defineTable({
    actorUserId: v.id("users"),
    action: v.string(),
    targetType: v.string(),
    targetId: v.string(),
    summary: v.string(),
    createdAt: v.number(),
  }).index("by_created", ["createdAt"]),

  // Presença/último acesso: UMA linha por usuário (heartbeat com trava de ~45 s). `area` é uma
  // chave curta da allowlist (`PRESENCE_AREAS`), nunca URL, id ou query string.
  userPresence: defineTable({
    userId: v.id("users"),
    organizationId: v.optional(v.id("organizations")),
    area: v.string(),
    lastSeenAt: v.number(),
    /** Dia de SP do primeiro acesso registrado em `firstSeenToday`. */
    seenDay: v.optional(v.string()),
    firstSeenToday: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_last_seen", ["lastSeenAt"]),
};
