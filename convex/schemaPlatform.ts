// Tabelas da administração da PLATAFORMA (painel /admin, acima das organizações).
// Exceção deliberada ao invariante "toda tabela tem organizationId": são dados da
// plataforma (contadores do dia, auditoria do super-admin, presença por usuário, liberação de
// módulos), lidos só por funções que passam por `requirePlatformAdmin`
// (`convex/lib/platformAdmin.ts`) ou por internas; exceção: `platformModuleReleases`, lida também
// pela regra de liberação (`lib/catalogRelease.ts`) ao ligar o módulo. Decisões: docs/architecture/platform-admin.md.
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
  // Aditivos (fotografias antigas não os têm; leia com `?? 0`/`null`).
  /** Orgs com `billing.status === "trial"` (inclui as que o cron ainda não moveu para leitura). */
  trialsActive: v.optional(v.number()),
  /** Testes cujo fim efetivo (`trialEndOf`) cai em até 7 dias (ou já passou e o cron não rodou). */
  trialsExpiring7d: v.optional(v.number()),
  /** Canais conectados agora (bridge `connected`; Meta/Instagram/Messenger `status:"active"`), orgs não demo. */
  connectedChannels: v.optional(v.number()),
  /** Orgs com `activatedAt` (1º canal conectado). */
  activatedOrgs: v.optional(v.number()),
  /** Orgs com algum usuário visto nos últimos 7 / 30 dias (`platformOrgActivity`). */
  activeOrgs7d: v.optional(v.number()),
  activeOrgs30d: v.optional(v.number()),
  /** Atendimentos de IA do mês corrente (UTC) somados em todas as orgs (`orgUsageMonthly` + `aiUsageMonthly`). */
  aiAttendancesMonth: v.optional(v.number()),
  /** Orgs com ao menos uma prorrogação de teste concedida. */
  trialExtendedOrgs: v.optional(v.number()),
  /** Orgs pagantes (active/past_due) por ciclo/forma (só orgs contadas em `payingOrgs`). */
  payingAnnual: v.optional(v.number()),
  payingCard: v.optional(v.number()),
});

/** Uma linha de "Uso por funcionalidade" por org (ids e números, sem PII). */
export const featureUsageEntryValidator = v.object({
  key: v.string(),
  inUse: v.boolean(),
  volume: v.optional(v.number()),
  /** Contagem no teto ("n+"). */
  capped: v.optional(v.boolean()),
  lastUsedAt: v.optional(v.number()),
});

export const fleetFeatureEntryValidator = v.object({
  key: v.string(),
  orgs: v.number(),
  /** Só nas chaves de volume exato (`fleetVolume` do catálogo). */
  volume: v.optional(v.number()),
});

/** Módulos que dependem de liberação da plataforma. */
export const releasableModuleValidator = v.literal("catalog");
/** Quem pode LIGAR o módulo: ninguém, só as organizações liberadas (padrão sem documento) ou todas. */
export const moduleReleaseModeValidator = v.union(v.literal("closed"), v.literal("selected"), v.literal("all"));
/** Exceção por organização; `blocked` vence qualquer modo. */
export const moduleReleaseStateValidator = v.union(v.literal("released"), v.literal("blocked"), v.literal("default"));

export const platformTables = {
  // Modo global de liberação, uma linha por módulo. Leitura e escrita: `lib/catalogRelease.ts`.
  platformModuleReleases: defineTable({
    module: releasableModuleValidator,
    mode: moduleReleaseModeValidator,
    updatedAt: v.number(),
  }).index("by_module", ["module"]),

  // "Uso por funcionalidade" (painel /admin): UMA linha por org, recalculada pelo cron diário
  // `platformFeatureUsage.internalRefreshFeatureUsage` (lotes por cursor) e pela op
  // `opsPlatformAdmin.internalRecomputeFeatureUsage`. Só ids e números. Fica fora de backup/purge.
  platformOrgFeatureUsage: defineTable({
    organizationId: v.id("organizations"),
    computedAt: v.number(),
    /** Mês UTC dos medidores usados ("AAAA-MM"). */
    month: v.string(),
    /** Org de demonstração (fora da frota; o detalhe da org continua disponível). */
    demo: v.boolean(),
    features: v.array(featureUsageEntryValidator),
  }).index("by_organization", ["organizationId"]),

  // Agregado da frota (singleton `key:"fleet"`), gravado ao FIM de uma rodada completa do cron.
  platformFeatureUsageFleet: defineTable({
    key: v.literal("fleet"),
    computedAt: v.number(),
    /** Orgs não demo contadas na rodada. */
    totalOrgs: v.number(),
    /** Orgs que lançaram na rodada (puladas; mantêm o doc anterior). Ausente em docs antigos. */
    failedOrgs: v.optional(v.number()),
    features: v.array(fleetFeatureEntryValidator),
  }).index("by_key", ["key"]),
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
    // Aditivos (dias antigos não têm; leia com `?? 0`). Definições em docs/architecture/platform-admin.md.
    /** Canais que ficaram conectados pela 1ª vez no dia (carimbo `channelConfigs.firstConnectedAt`). */
    channelsConnected: v.optional(v.number()),
    /** Orgs que viraram "ativadas" no dia (1º canal conectado; carimbo `organizations.activatedAt`). */
    orgsActivated: v.optional(v.number()),
    /** Orgs com o 1º pagamento confirmado de sempre no dia (cliente novo pagante). */
    firstPayments: v.optional(v.number()),
    /** Orgs com o 1º atendimento da IA de sempre no dia: RECONTADO de `organizations.firstAiAttendanceAt` (cron de 30 min, hoje e ontem). */
    orgsFirstAiAttendance: v.optional(v.number()),
    /** Usuários distintos vistos no dia (1ª vista do dia no heartbeat). Sem histórico. */
    activeUsers: v.optional(v.number()),
    /** Orgs distintas com algum usuário visto no dia. Sem histórico. */
    activeOrgs: v.optional(v.number()),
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
    /** Retrato estruturado (JSON, sempre válido, ≤ 3000): campos de cobrança sem PII, p.ex. o `billing` antes do VIP, e — só aqui — os ids do provedor que o VIP desvinculou (`liveItems`/`providerIds`). */
    details: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_created", ["createdAt"])
    .index("by_target_and_created", ["targetId", "createdAt"]),

  // Atividade por org: UMA linha por org, tocada só na 1ª vista do dia de algum usuário dela (o
  // heartbeat já limita a escrita). Alimenta "orgs ativas 7/30 dias" por faixa de índice e a coluna
  // "última atividade" das listas do /admin. Sem PII. Fica fora de backup/purge (dado de plataforma).
  platformOrgActivity: defineTable({
    organizationId: v.id("organizations"),
    lastActiveAt: v.number(),
    /** Dia de SP ("AAAA-MM-DD") da última vista; ordena por dia. */
    lastActiveDay: v.string(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_last_active_day", ["lastActiveDay"])
    // lista de empresas ordenada por atividade mais recente (instante, não só o dia)
    .index("by_last_active_at", ["lastActiveAt"]),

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
