/**
 * Feed de eventos para PUXAR (frente M): `GET /api/v1/events` e a tool MCP `crm_poll_events`.
 *
 * Quem grava é só a porta `scheduleWebhookEvent` (`lib/webhookDispatch.ts`), e só nas orgs que ligaram o feed aqui
 * (`eventFeedSettings`; desligado por padrão, ligar exige `settings: manage`). O payload chega já mascarado
 * (telefone/e-mail). Retenção de `EVENT_FEED_RETENTION_DAYS`, limpeza por cron em lotes.
 *
 * Leitura: ordem crescente por (`createdAt`, `_creationTime`), cursor opaco com a posição da ÚLTIMA linha LIDA (não
 * só da última devolvida), então filtrar por tipo/permissão nunca faz pular nem repetir evento, mesmo com vários
 * eventos no mesmo milissegundo. Só devolve eventos com mais de `EVENT_FEED_SETTLE_MS` (janela de consolidação).
 */
import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAccountWithEmail, requireAuth } from "./lib/auth";
import { hasPermission, resolvePermissions, type Role } from "./lib/permissions";
import { restActorScope } from "./lib/memberScopeRest";
import { EVENT_FEED_MAX_LIMIT, EVENT_FEED_RETENTION_DAYS } from "./lib/webhookEvents";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Linhas lidas no máximo por chamada (filtro por tipo/permissão): página curta com `hasMore` = continue. */
export const EVENT_FEED_SCAN_BUDGET = 1000;
/** Linhas apagadas por execução da limpeza (re-agenda enquanto houver). */
export const EVENT_FEED_CLEANUP_BATCH = 500;
/** `_creationTime` maior que qualquer real: "consumi tudo deste milissegundo". */
const AFTER_ALL = 1e15;

// ── Cursor ──

export type FeedCursor = { c: number; t: number; i: string[] };

export function encodeFeedCursor(cursor: FeedCursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `null` = cursor inválido (a rota responde 400). */
export function decodeFeedCursor(raw: string): FeedCursor | null {
  try {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    if (
      parsed &&
      typeof parsed.c === "number" &&
      Number.isFinite(parsed.c) &&
      typeof parsed.t === "number" &&
      Number.isFinite(parsed.t) &&
      Array.isArray(parsed.i) &&
      parsed.i.length <= EVENT_FEED_SCAN_BUDGET &&
      parsed.i.every((x: unknown) => typeof x === "string")
    ) {
      return { c: parsed.c, t: parsed.t, i: parsed.i };
    }
  } catch {
    // cai no null
  }
  return null;
}

/** Cursor "a partir de agora" (`after=now`): tudo até `before` conta como lido. */
export function cursorAtNow(before: number): FeedCursor {
  return { c: before, t: AFTER_ALL, i: [] };
}

// ── Configuração (tela) ──

const settingsValidator = v.object({
  enabled: v.boolean(),
  canManage: v.boolean(),
  retentionDays: v.number(),
  updatedAt: v.union(v.number(), v.null()),
});

async function loadSettings(ctx: { db: any }, organizationId: Id<"organizations">): Promise<Doc<"eventFeedSettings"> | null> {
  return await ctx.db
    .query("eventFeedSettings")
    .withIndex("by_organization", (q: any) => q.eq("organizationId", organizationId))
    .first();
}

export const getEventFeedSettings = query({
  args: { organizationId: v.id("organizations") },
  returns: v.union(settingsValidator, v.null()),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const permissions = resolvePermissions(member.role as Role, member.permissions ?? undefined);
    if (!hasPermission(permissions, "settings", "view")) return null;
    const row = await loadSettings(ctx, args.organizationId);
    return {
      enabled: row?.enabled === true,
      canManage: hasPermission(permissions, "settings", "manage"),
      retentionDays: EVENT_FEED_RETENTION_DAYS,
      updatedAt: row?.updatedAt ?? null,
    };
  },
});

export const setEventFeedEnabled = mutation({
  args: { organizationId: v.id("organizations"), enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const permissions = resolvePermissions(member.role as Role, member.permissions ?? undefined);
    if (!hasPermission(permissions, "settings", "manage")) throw new Error("Permissão insuficiente");
    // Porta de saída de dados da org (como criar chave de API): conta com e-mail.
    if (args.enabled) await requireAccountWithEmail(ctx);
    const row = await loadSettings(ctx, args.organizationId);
    if ((row?.enabled === true) === args.enabled) return null;
    const now = Date.now();
    if (row) {
      await ctx.db.patch(row._id, { enabled: args.enabled, updatedAt: now, updatedBy: member._id });
    } else {
      await ctx.db.insert("eventFeedSettings", {
        organizationId: args.organizationId,
        enabled: args.enabled,
        updatedAt: now,
        updatedBy: member._id,
      });
    }
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { before: { eventFeedEnabled: row?.enabled === true }, after: { eventFeedEnabled: args.enabled } },
      description: args.enabled ? "Ligou o feed de eventos da API" : "Desligou o feed de eventos da API",
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

// ── Leitura (REST/MCP) ──

const feedEventValidator = v.object({
  id: v.string(),
  type: v.string(),
  createdAt: v.number(),
  data: v.any(),
});

export const internalPollEvents = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    actorMemberId: v.optional(v.id("teamMembers")),
    /** Cursor já decodificado pela rota (ausente = desde o início da retenção). */
    after: v.optional(v.object({ c: v.number(), t: v.number(), i: v.array(v.string()) })),
    /** Tipos que a chave PODE ler e pediu (a rota cruza `types` com a permissão por área). */
    types: v.array(v.string()),
    limit: v.number(),
    /** Teto de `createdAt` (agora − janela de consolidação), calculado na rota: query não lê o relógio. */
    before: v.number(),
  },
  returns: v.union(
    v.object({ status: v.literal("disabled") }),
    v.object({ status: v.literal("restricted") }),
    v.object({
      status: v.literal("ok"),
      events: v.array(feedEventValidator),
      nextCursor: v.string(),
      hasMore: v.boolean(),
    })
  ),
  handler: async (ctx, args) => {
    const settings = await loadSettings(ctx, args.organizationId);
    if (settings?.enabled !== true) return { status: "disabled" as const };
    // Carteira por responsável: o evento não carrega dono e filtrar cada um pela carteira custaria uma leitura por
    // evento (lead, conversa, contato…). O feed é só para quem vê a org inteira.
    const scope = await restActorScope(ctx, args.organizationId, args.actorMemberId);
    if (!scope.all) return { status: "restricted" as const };

    const limit = Math.max(1, Math.min(Math.floor(args.limit), EVENT_FEED_MAX_LIMIT));
    const allowed = new Set(args.types);
    const after = args.after;
    const seenAtCursor = new Set(after?.i ?? []);

    const events: { id: string; type: string; createdAt: number; data: unknown }[] = [];
    let scanned = 0;
    // Posição da última linha LIDA: começa no cursor recebido (com os ids já lidos daquele instante exato).
    let pos: FeedCursor | null = after ? { c: after.c, t: after.t, i: [...after.i] } : null;
    let stoppedEarly = false;

    const consume = (row: Doc<"eventFeed">): void => {
      scanned += 1;
      if (pos && pos.c === row.createdAt && pos.t === row._creationTime) pos.i.push(row._id);
      else pos = { c: row.createdAt, t: row._creationTime, i: [row._id] };
      if (allowed.has(row.event)) {
        events.push({ id: row.eventId, type: row.event, createdAt: row.createdAt, data: row.payload });
      }
    };
    const full = () => events.length >= limit || scanned >= EVENT_FEED_SCAN_BUDGET;

    // Parte A: o resto do milissegundo do cursor (linhas com o mesmo `createdAt` e `_creationTime` >= o do cursor).
    if (after && after.c <= args.before) {
      const sameMs = ctx.db
        .query("eventFeed")
        .withIndex("by_organization_and_created", (q) =>
          q.eq("organizationId", args.organizationId).eq("createdAt", after.c).gte("_creationTime", after.t)
        );
      for await (const row of sameMs) {
        if (row._creationTime === after.t && seenAtCursor.has(row._id)) continue;
        if (full()) {
          stoppedEarly = true;
          break;
        }
        consume(row);
      }
    }
    // Parte B: tudo depois do milissegundo do cursor, até o teto da janela de consolidação.
    if (!stoppedEarly) {
      const rest = ctx.db
        .query("eventFeed")
        .withIndex("by_organization_and_created", (q) =>
          after
            ? q.eq("organizationId", args.organizationId).gt("createdAt", after.c).lte("createdAt", args.before)
            : q.eq("organizationId", args.organizationId).lte("createdAt", args.before)
        );
      for await (const row of rest) {
        if (full()) {
          stoppedEarly = true;
          break;
        }
        consume(row);
      }
    }

    // Sem cursor e nada lido: o próximo pedido recomeça do início (não havia nada até `before`).
    const nextCursor = encodeFeedCursor(pos ?? cursorAtNow(-1));
    return { status: "ok" as const, events, nextCursor, hasMore: stoppedEarly };
  },
});

// ── Retenção ──

const CLEANUP_LEASE_KEY = "cleanup";
/** Validade do arrendamento da cadeia de limpeza: cada elo renova; cadeia morta = o cron seguinte assume depois disto. */
export const EVENT_FEED_CLEANUP_LEASE_MS = 10 * 60 * 1000;

/**
 * Limpeza da retenção em lotes. Uma cadeia por vez: o cron (sem `token`) abre um arrendamento novo só se não houver
 * outro vivo; cada elo agendado leva o `token` e para se ele não for mais o atual (cron atrasado, job duplicado).
 */
export const internalCleanupEventFeed = internalMutation({
  args: { token: v.optional(v.string()) },
  returns: v.object({ deleted: v.number(), more: v.boolean(), skipped: v.optional(v.boolean()) }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const lease = await ctx.db
      .query("eventFeedMaintenance")
      .withIndex("by_key", (q) => q.eq("key", CLEANUP_LEASE_KEY))
      .unique();
    let token: string;
    if (args.token === undefined) {
      if (lease && lease.leaseUntil > now) return { deleted: 0, more: false, skipped: true };
      token = `${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    } else {
      if (!lease || lease.token !== args.token) return { deleted: 0, more: false, skipped: true };
      token = args.token;
    }

    const cutoff = now - EVENT_FEED_RETENTION_DAYS * DAY_MS;
    const rows = await ctx.db
      .query("eventFeed")
      .withIndex("by_created", (q) => q.lt("createdAt", cutoff))
      .take(EVENT_FEED_CLEANUP_BATCH);
    for (const row of rows) await ctx.db.delete(row._id);
    const more = rows.length === EVENT_FEED_CLEANUP_BATCH;

    // Fim da cadeia: libera (leaseUntil = agora); senão renova e passa o token adiante.
    const leaseUntil = more ? now + EVENT_FEED_CLEANUP_LEASE_MS : now;
    if (lease) await ctx.db.patch(lease._id, { token, leaseUntil });
    else await ctx.db.insert("eventFeedMaintenance", { key: CLEANUP_LEASE_KEY, token, leaseUntil });
    if (more) await ctx.scheduler.runAfter(0, internal.eventFeed.internalCleanupEventFeed, { token });
    return { deleted: rows.length, more };
  },
});
