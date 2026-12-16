/**
 * Marcos de ativação da plataforma (painel /admin): "canal conectado pela 1ª vez" e "org ativada".
 *
 * Definições (decisão em docs/architecture/platform-admin.md):
 *  - Canal conectado = a 1ª vez que um `channelConfigs` pode de fato falar com o cliente: sessão do
 *    bridge `connected` (já era carimbada em `bridgeConnectedAt`), número Meta WhatsApp gravado com as
 *    credenciais (`createChannelConfig`), Instagram/Messenger conectados pelo OAuth. Carimbo único
 *    `firstConnectedAt` no próprio canal: reconectar/oscilar nunca conta de novo.
 *  - Org ativada = o 1º canal conectado da org (carimbo único `organizations.activatedAt`): é o
 *    momento em que o produto passa a conversar com um cliente. Detectável de graça (mesma transição),
 *    ao contrário de "configurou o funil" ou "recebeu mensagem" (leituras em tabelas quentes).
 *
 * Idempotência: os dois carimbos só nascem uma vez; os contadores diários saem por `bumpPlatformStat`
 * (agendado, nunca escreve o doc do dia na transação do chamador). Org de demonstração não conta.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { bumpPlatformStat } from "./platformStats";

type ConfigLike = Pick<Doc<"channelConfigs">, "channel" | "provider" | "status" | "bridgeSessionState">;

/**
 * Instante em que um canal ficou conectado pela 1ª vez, a partir do que o dado guarda: o carimbo novo,
 * `bridgeConnectedAt` (bridge) ou, para Meta WhatsApp/Instagram/Messenger, a criação (o canal nasce
 * conectado). Bridge que nunca conectou = `null`. Pura.
 */
export function channelConnectedAtOf(c: Pick<Doc<"channelConfigs">, "channel" | "provider" | "firstConnectedAt" | "bridgeConnectedAt" | "createdAt">): number | null {
  if (c.firstConnectedAt !== undefined) return c.firstConnectedAt;
  if (c.bridgeConnectedAt !== undefined) return c.bridgeConnectedAt;
  if (c.channel === "whatsapp" && (c.provider ?? "meta") === "bridge") return null;
  return c.createdAt;
}

/** O canal está conectado AGORA (bridge: sessão `connected`; os demais: `status:"active"`). Pura. */
export function isChannelConnectedNow(c: ConfigLike): boolean {
  if (c.channel === "whatsapp" && (c.provider ?? "meta") === "bridge") return c.bridgeSessionState === "connected";
  return c.status === "active";
}

/**
 * Já houve conexão antes deste canal na mesma org? Usa a MESMA regra do backfill (`channelConnectedAtOf`:
 * carimbo, `bridgeConnectedAt` ou, para Meta/Instagram/Messenger, a criação), de modo que um canal antigo
 * ainda sem carimbo conta. Devolve o instante mais antigo, senão `null`. Pura.
 */
export function priorConnectionAt(
  others: readonly Pick<Doc<"channelConfigs">, "channel" | "provider" | "firstConnectedAt" | "bridgeConnectedAt" | "createdAt">[],
): number | null {
  let min: number | null = null;
  for (const o of others) {
    const at = channelConnectedAtOf(o);
    if (at !== null && (min === null || at < min)) min = at;
  }
  return min;
}

/**
 * Chame quando o canal acaba de ficar conectado (qualquer caminho). No-op se já carimbado. Carimba
 * `firstConnectedAt`, conta `channelsConnected` e, se a org ainda não tem `activatedAt`, carimba e
 * conta `orgsActivated`. Org com conexão anterior de OUTRO canal (dado de antes do carimbo) é
 * carimbada em silêncio, sem contar. Devolve `true` quando contou o canal.
 */
export async function noteChannelConnected(
  ctx: MutationCtx,
  configId: Id<"channelConfigs">,
  now: number,
): Promise<boolean> {
  const config = await ctx.db.get(configId);
  if (!config || config.firstConnectedAt !== undefined) return false;
  const org = await ctx.db.get(config.organizationId);
  const demo = org?.settings?.demoMode === true;
  // Bridge conectado antes do carimbo novo: carimba com a data real, sem contar de novo.
  if (config.bridgeConnectedAt !== undefined) {
    await ctx.db.patch(configId, { firstConnectedAt: config.bridgeConnectedAt });
    if (org && org.activatedAt === undefined) await ctx.db.patch(org._id, { activatedAt: config.bridgeConnectedAt });
    return false;
  }
  await ctx.db.patch(configId, { firstConnectedAt: now });
  if (demo) return false;
  await bumpPlatformStat(ctx, "channelsConnected", 1, now);
  if (org && org.activatedAt === undefined) {
    const siblings = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", config.organizationId))
      .take(50);
    const prior = priorConnectionAt(siblings.filter((s) => s._id !== configId));
    if (prior !== null) {
      await ctx.db.patch(org._id, { activatedAt: prior });
    } else {
      await ctx.db.patch(org._id, { activatedAt: now });
      await bumpPlatformStat(ctx, "orgsActivated", 1, now);
    }
  }
  return true;
}

/**
 * `firstAt` do atendimento da IA mais antigo da org (um `.first()` no índice cronológico; inclui as
 * linhas de modo `backfill`, que existem no ledger). Fonte ÚNICA do carimbo `firstAiAttendanceAt`:
 * o caminho ao vivo (`noteFirstAiAttendance`) e o backfill (`opsPlatformAdmin`) leem por aqui.
 */
export async function earliestAiAttendanceAt(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">): Promise<number | null> {
  const earliest = await ctx.db
    .query("aiAttendances")
    .withIndex("by_organization_and_month_and_firstAt", (q) => q.eq("organizationId", organizationId))
    .order("asc")
    .first();
  return earliest ? earliest.firstAt : null;
}

/**
 * Marco "1º atendimento da IA": chame logo depois de gravar um `aiAttendances` ao vivo. No-op se a org
 * já tem `firstAiAttendanceAt` ou é de demonstração. Carimba a data do atendimento mais antigo da org
 * (a de agora, ou a real se já havia atendimento antes do carimbo existir). Só carimba: o contador
 * diário `orgsFirstAiAttendance` é RECONTADO do carimbo pelo cron (`platformStats.ts`), então nada é
 * agendado na transação de cobrança. Devolve `true` quando o carimbo é o de agora.
 */
export async function noteFirstAiAttendance(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  at: number,
): Promise<boolean> {
  const org = await ctx.db.get(organizationId);
  if (!org || org.firstAiAttendanceAt !== undefined || org.settings?.demoMode === true) return false;
  const earliest = await earliestAiAttendanceAt(ctx, organizationId);
  if (earliest !== null && earliest < at) {
    await ctx.db.patch(organizationId, { firstAiAttendanceAt: earliest });
    return false;
  }
  await ctx.db.patch(organizationId, { firstAiAttendanceAt: at });
  return true;
}
