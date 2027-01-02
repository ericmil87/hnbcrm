import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import {
  bookOfferedTimeCore,
  coupleUnitOf,
  findAvailableTimesCore,
  loadSchedAiAccess,
  runFindSearch,
  schedContextCore,
  schedContextValidator,
  professionalNoteValidator,
  unavailableReasonValidator,
  schedToolOutcomeValidator,
  toolTextValidator,
} from "./lib/schedAiOps";
import { confirmCancelCore, findRescheduleTimesCore, requestCancelCore, rescheduleToOfferedTimeCore } from "./lib/schedAiChangeOps";
import { askPresenceConfirmationCore } from "./lib/schedAiPresenceOps";
import { endPendingCancelWindow, markGroupAsked } from "./lib/schedAiState";
import { parseFindArgs } from "./lib/schedAttendantTools";

/**
 * Agenda v2 (D1): funções internas das tools de agenda do Atendente. Finas: a regra mora em `lib/schedAiOps.ts`.
 *
 * - Só `internal*`: chamadas pela action do atendente (`attendant.ts`) com os ids do CLAIM; o modelo nunca fornece
 *   organização, conversa nem agente. Cada função reconfere módulo, IA, política e contato (`loadSchedAiAccess`).
 * - `internalContextBlock` (query): serviços + próximos horários do contato para o prompt. Sem `Date.now()`: o
 *   relógio entra por `now`. É também o gate de REGISTRO das tools (`null` = as tools não entram na run).
 * - `internalFindAvailableTimes` e `internalBookOfferedTime` (mutations): uma por chamada de tool; a reserva NÃO é
 *   atômica com a resposta ao cliente (idempotência + dedupe de negócio da porta cobrem a repetição do turno).
 * - `internalSimulateFind` (query): leitura da busca para o simulador (sem conversa, sem gravar ofertas).
 */

export const internalContextBlock = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    /** Ausente = simulador (sem conversa nem contato). */
    conversationId: v.optional(v.id("conversations")),
    now: v.number(),
  },
  returns: schedContextValidator,
  handler: async (ctx, args) => schedContextCore(ctx, args),
});

export const internalFindAvailableTimes = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    conversationId: v.id("conversations"),
    argsJson: v.string(),
    groupSize: v.optional(v.number()),
  },
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => findAvailableTimesCore(ctx, args),
});

export const internalBookOfferedTime = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    conversationId: v.id("conversations"),
    argsJson: v.string(),
    /** `preview` = rascunho do modo sugestão com a política `auto`: valida e não grava. */
    mode: v.optional(v.union(v.literal("commit"), v.literal("preview"))),
    /** O que a conversa diz sobre quantas pessoas vão (`partySignalOf`): número, grupo sem tamanho (`true`), só ele (`false`) ou dúvida. */
    groupSaid: v.optional(v.union(v.number(), v.boolean(), v.literal("duvida"), v.literal("casal"))),
    periodSaid: v.optional(v.union(v.literal("manha"), v.literal("tarde"), v.literal("noite"))),
    agentRunId: v.optional(v.string()),
  },
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => bookOfferedTimeCore(ctx, { ...args, mode: args.mode ?? "commit" }),
});

/**
 * B3: remarcar e cancelar pelo Atendente (`lib/schedAiChangeOps.ts`). Só existem com `ai.changeToolsEnabled` (o registry filtra pelo
 * contexto e cada core reconfere a política); a IA nunca manda id, só a ref `a1`… do envelope ou o código `h…`/`c…` emitido aqui.
 */
const changeToolArgs = {
  organizationId: v.id("organizations"),
  agentMemberId: v.id("teamMembers"),
  conversationId: v.id("conversations"),
  argsJson: v.string(),
  agentRunId: v.optional(v.string()),
};

export const internalFindRescheduleTimes = internalMutation({
  args: changeToolArgs,
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => findRescheduleTimesCore(ctx, args),
});

export const internalRescheduleToOfferedTime = internalMutation({
  args: changeToolArgs,
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => rescheduleToOfferedTimeCore(ctx, args),
});

export const internalRequestCancel = internalMutation({
  args: changeToolArgs,
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => requestCancelCore(ctx, args),
});

export const internalConfirmCancel = internalMutation({
  args: changeToolArgs,
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => confirmCancelCore(ctx, args),
});

/** Simulação de 11/12: pergunta de presença do servidor para resposta vaga ao lembrete (`lib/schedAiPresenceOps.ts`). Não grava nada. */
export const internalAskPresenceConfirmation = internalMutation({
  args: changeToolArgs,
  returns: schedToolOutcomeValidator,
  handler: async (ctx, args) => askPresenceConfirmationCore(ctx, args),
});

/**
 * B3: o turno que podia confirmar o cancelamento terminou SEM mensagem ao cliente e sem `confirmCancel` (silencioso, suspeita de robô, commit
 * recusado): fecha a janela de UM tiro da confirmação com este código. A escrita mora em `lib/schedAiState.ts`.
 */
export const internalEndPendingCancelWindow = internalMutation({
  args: { organizationId: v.id("organizations"), conversationId: v.id("conversations"), code: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => endPendingCancelWindow(ctx, { ...args, now: Date.now() }),
});

/**
 * Marca a recusa `pedido_de_grupo` emitida (a IA perguntou quantas pessoas são): a busca seguinte da conversa vale como vier (saída do
 * laço; revisão do PR #217). A escrita mora em `lib/schedAiState.ts` (confere a organização da conversa).
 */
export const internalMarkGroupAsked = internalMutation({
  args: { organizationId: v.id("organizations"), conversationId: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await markGroupAsked(ctx, { ...args, now: Date.now() });
    return null;
  },
});

/** O simulador confere a reserva com a MESMA regra da produção: uma vaga deste serviço já são as duas pessoas do casal? */
export const internalSimulateCoupleUnit = internalQuery({
  args: { organizationId: v.id("organizations"), agentMemberId: v.id("teamMembers"), serviceId: v.id("schedServices") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const access = await loadSchedAiAccess(ctx, { organizationId: args.organizationId, agentMemberId: args.agentMemberId, need: "consult" });
    return access.ok && coupleUnitOf(access, args.serviceId);
  },
});

/** Busca do simulador: devolve só os instantes (a action emite os códigos em memória e formata). */
export const internalSimulateFind = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    argsJson: v.string(),
    now: v.number(),
    groupSize: v.optional(v.number()),
  },
  returns: v.object({
    result: v.optional(toolTextValidator),
    found: v.optional(
      v.object({
        serviceId: v.id("schedServices"),
        echo: v.string(),
        timezone: v.string(),
        hasMore: v.boolean(),
        period: v.optional(v.string()),
        /** O turno pedido não tinha vaga: as ofertas são do mesmo dia, em outro turno (e `period` vem ausente). */
        periodMissed: v.optional(v.union(v.literal("manha"), v.literal("tarde"), v.literal("noite"), v.literal("qualquer"))),
        missedReason: v.optional(unavailableReasonValidator),
        noticeCut: v.optional(v.boolean()),
        noticeMin: v.number(),
        people: v.number(),
        startTimes: v.array(v.number()),
        /** Alinhado a `startTimes`, só para grupo em serviço que pode dividir. */
        placements: v.optional(v.array(v.union(v.literal("together"), v.literal("split")))),
        total: v.number(),
        wanted: v.optional(v.object({ timeMin: v.number(), available: v.boolean(), reason: v.optional(unavailableReasonValidator) })),
        professional: v.optional(professionalNoteValidator),
        named: v.optional(v.string()),
      })
    ),
  }),
  handler: async (ctx, args) => {
    const access = await loadSchedAiAccess(ctx, { organizationId: args.organizationId, agentMemberId: args.agentMemberId, need: "consult" });
    if (!access.ok) {
      return { result: { status: "erro", error: "agenda_desligada", proximo_passo: "A agenda não está disponível para a IA neste negócio." } };
    }
    const parsed = parseFindArgs(args.argsJson);
    if (!parsed.ok) return { result: { status: "erro", error: parsed.error, proximo_passo: parsed.proximo_passo } };
    const searched = await runFindSearch(ctx, access, parsed.args, args.now, args.groupSize);
    if (searched.kind !== "slots") return { result: searched.result };
    return {
      found: {
        serviceId: searched.service._id,
        echo: searched.echo,
        timezone: searched.tz,
        hasMore: searched.hasMore,
        // `searched.args`: a busca pode ter trocado o turno pedido pelo dia inteiro
        ...(searched.args.period ? { period: searched.args.period } : {}),
        ...(searched.periodMissed ? { periodMissed: searched.periodMissed } : {}),
        ...(searched.missedReason ? { missedReason: searched.missedReason } : {}),
        ...(searched.noticeCut ? { noticeCut: true } : {}),
        noticeMin: searched.noticeMin,
        people: searched.args.people,
        startTimes: searched.slots.map((s) => s.startTime),
        ...(searched.slots.some((s) => s.partyPlacement) ? { placements: searched.slots.map((s) => s.partyPlacement ?? "together") } : {}),
        total: searched.total,
        ...(searched.wanted ? { wanted: searched.wanted } : {}),
        ...(searched.professional ? { professional: searched.professional } : {}),
        ...(searched.named ? { named: searched.named } : {}),
      },
    };
  },
});
