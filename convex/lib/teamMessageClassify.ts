/**
 * Porta ÚNICA da fala HUMANA da equipe que arma o turno do atendente em "Só classificar"
 * (`agentProfile.mode === "classify"`). O corretor dizendo "fechado, visita sábado" muda a
 * classificação tanto quanto a fala do cliente.
 *
 * Regra de I/O (orgs sem classify não pagam nada): chamada pelos escritores de mensagem humana 1:1,
 * sai cedo e SEM ESCREVER:
 *  (a) descarta nota interna, grupo, canal fora de whatsapp|instagram|messenger e conversa sem
 *      `lastInboundAt` ou com `lastInboundAt` mais velho que 30 dias
 *      (`CLASSIFY_TEAM_TRIGGER_MAX_INBOUND_AGE_MS`) usando só o que o chamador já tem (zero leitura);
 *  (b) lê a org (1 leitura por mensagem humana de saída; nenhum chamador passa `org` hoje) e sai se
 *      `orgAiActive` é falso;
 *  (c) lê os membros IA (`by_organization_and_type`, até 20) e sai se nenhum atendente ativo está em classify;
 *  (d) só então agenda `internal.attendant.internalEnqueueFromTeamMessage` (runAfter 0), que faz o
 *      trabalho completo (canal, atendente da conversa, elegibilidade `classifyOnly`, debounce/coalescing).
 * O agendamento é por `internal.*` para não criar ciclo de import `attendant.ts` ↔ `conversations.ts`.
 *
 * Quem insere mensagem humana 1:1 chama esta porta (guard: `teamMessageClassifyPort.test.ts`).
 * Mensagem de IA/automação (atendente, campanha, boas-vindas, follow-up, grupo), nota interna e
 * histórico importado do aparelho NÃO chamam.
 */
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { orgAiActive } from "./agentSecurity";
import { isInboundRecentForTeamTrigger } from "./attendantClassify";

export async function maybeScheduleClassifyOnTeamMessage(
  ctx: MutationCtx,
  args: {
    conversation: Pick<Doc<"conversations">, "organizationId" | "kind" | "channel" | "lastInboundAt">;
    messageId: Id<"messages">;
    isInternal?: boolean;
    /** Doc da org quando o chamador já o tem (evita a leitura). `undefined` = ler aqui. */
    org?: Doc<"organizations"> | null;
  }
): Promise<boolean> {
  const { conversation } = args;
  if (args.isInternal === true) return false;
  if (conversation.kind === "group") return false;
  if (conversation.channel !== "whatsapp" && conversation.channel !== "instagram" && conversation.channel !== "messenger") {
    return false;
  }
  // Pré-condição: o cliente já falou. Corretor que inicia conversa fria não gera turno.
  // E falou há pouco (30 dias): conversa antiga reaberta pelo corretor não gera turno nem cobrança.
  if (!isInboundRecentForTeamTrigger({ lastInboundAt: conversation.lastInboundAt, now: Date.now() })) return false;

  const org = args.org !== undefined ? args.org : await ctx.db.get(conversation.organizationId);
  if (!org || !orgAiActive(org) || org.settings.aiConfig?.attendantEnabled === false) return false;

  const aiMembers = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", conversation.organizationId).eq("type", "ai"))
    .take(20);
  const anyClassify = aiMembers.some(
    (m) => m.status === "active" && m.agentProfile?.kind === "attendant" && m.agentProfile.mode === "classify"
  );
  if (!anyClassify) return false;

  await ctx.scheduler.runAfter(0, internal.attendant.internalEnqueueFromTeamMessage, { messageId: args.messageId });
  return true;
}
