/**
 * Agenda v2 (D1) — execução das tools de agenda do Atendente. Chamado por `schedulingAi.ts` (mutations/query
 * internas da action do atendente) e por `executeAttendantToolCore` (aprovação humana do rascunho).
 *
 * REGRAS (plano §3.4, §6.3; revisão de segurança D1):
 *  - o executor RECONFERE tudo (módulo, IA da org, política `schedSettings.ai`, serviço e recurso ativos, contato não
 *    "fora do comercial"): filtrar o registry da run não basta (precedente `allowMoveStages`);
 *  - nada que venha do texto do cliente vira argumento de escrita sem passar por CÓDIGO DE OFERTA emitido nesta
 *    conversa (`resolveOffer`: válido 30 min, emitido ANTES da última mensagem do cliente);
 *  - a reserva SÓ passa por `bookAppointmentCore` (a porta); aqui não há insert nem patch de agendamento. As únicas
 *    escritas são `schedConversationState` (via `schedAiState`), repasse (`createHandoffCore`) e as da própria porta;
 *  - a IA só sabe "livre"/"ocupado": `searchSlots` com audiência `ai` sanitiza (sem nome de recurso, de cliente,
 *    motivo ou pontuação); as `alternatives` da porta vêm no mesmo formato sanitizado;
 *  - nenhum `catch` em volta da porta: erro inesperado aborta a mutation (nada fica pela metade) e a action devolve
 *    ao modelo um erro genérico.
 *
 * CUSTO DE LEITURA por chamada (documentos): `findAvailableTimes` = acesso (org, settings, conversa, lead, contato,
 * ≤ 101 serviços, ≤ 101 recursos, estado da conversa) + `searchSlots` (`loadWindow`: ≈ 40–60 documentos para 1 dia,
 * 80–250 para 7 dias; + uma segunda janela de até 7 dias só quando a pedida veio vazia). D2: hora pedida e contagem não leem
 * nada a mais (saem da mesma busca); profissional pedido que existe e tem horário = a MESMA busca com o filtro (custo igual);
 * profissional sem horário, que não faz o serviço ou grupo com profissional = uma SEGUNDA busca sem filtro (+ o custo da janela,
 * 40–60 para 1 dia), só nesses casos. `bookOfferedTime` = acesso + estado + 1 leitura por idempotência + a leitura da porta (≈ 15–25
 * documentos; até 45 com fallback; grupo de N pessoas ≈ N vezes a porta, tudo na mesma mutation; uma leitura a mais só no retry
 * de grupo, para achar o `#0` da chave). O contexto do
 * prompt (`schedContextCore`) lê o acesso + o estado da conversa + até 100 linhas de agendamento do contato (lotes de 20). Nada disso assina (mutation/query avulsa).
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { createHandoffCore } from "../handoffs";
import { orgAiActive } from "./agentSecurity";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { getLeadRef } from "./leadRef";
import { modulesOf } from "./orgModules";
import { hasPermission, type Permissions, resolvePermissions, type Role } from "./permissions";
import {
  AI_CHANGES_PER_CONTACT_PER_DAY,
  bookedResult,
  type ChangeFacts,
  type ChangePolicy,
  changeAbilityOf,
  type FindArgs,
  findSlotsResult,
  reasonForProfessional,
  formatDayLabel,
  formatOfferLine,
  formatSlotText,
  MAX_FIND_CALLS_PER_HOUR,
  FIND_WINDOW_MS,
  MAX_SERVICES_IN_PROMPT,
  matchResource,
  matchService,
  shortProfessionalName,
  noSlotsResult,
  parseBookArgs,
  parseFindArgs,
  type ProfessionalNote,
  proposedResult,
  type SchedCurrentOffer,
  type SchedPromptService,
  type SchedDecided,
  type SchedUpcoming,
  serviceListText,
  ambiguousPeriod,
  askIfCameBefore,
  isCoupleUnit,
  type DepositNote,
  formatTimeLabel,
  newPeopleOf,
  noticeLimitLabel,
  offerTooSmall,
  type ToolText,
  toolError,
  type SchedPeriod,
} from "./schedAttendantTools";
import { loadConversationState, offersStateOf, pendingCancelOf, saveConversationState } from "./schedAiState";
import { type Alternative, type BookFailure, type BookResult, bookAppointmentCore, bookPartyCore, isDepositOpen, isExpiredProposalRow, isHouseClient } from "./schedBookingOps";
import { depositApplies, findDepositReceipt, receiptFromWithdrawn } from "./schedDepositOps";
import { setHouseClientCore } from "./houseClientOps";
import { DEPOSIT_RECEIPT_LOOKBACK_MS, MAX_RESOURCES_PER_ORG, MAX_SERVICES_PER_ORG } from "./schedConstants";
import { consumeOffer, currentOffers, invalidateOffers, issueOffers, type OfferPick, type OfferRecord, resolveOffer } from "./schedOffers";
import type { PartySignal } from "./schedIntent";
import { resolveDateRef } from "./schedRelativeDates";
import { type SearchSlotsResult, searchSlots, UNAVAILABLE_REASONS, type UnavailableReason } from "./schedSearch";
import { type ResolvedDeposit, resolveSchedSettings, type ResolvedSchedSettings } from "./schedSettingsDefaults";
import { assertValidTimezone, dayBounds, localDateOf, minutesOfDay } from "./schedTime";
import type { Slot } from "./schedViews";

type ReadCtx = { db: QueryCtx["db"] };

/** Resultado de uma tool + o que o RUNTIME precisa (nada disto vai ao modelo). */
export type SchedToolOutcome = {
  result: ToolText;
  control: {
    /** Horários (início, ms) devolvidos neste ato (busca, reserva, alternativas, prévia): alimentam o `schedClaimGuard`. */
    offeredTimes: number[];
    booked?: "pending" | "scheduled";
    /** Início do agendamento reservado neste ato (com `booked`). */
    bookedStartTime?: number;
    /** Um repasse para humano foi criado (ou já existia): a resposta do turno pode sair mesmo assim. */
    handoff: boolean;
    /** Só na prévia (`mode:"preview"`): o horário em texto, para o rótulo da ação proposta no rascunho. */
    slotText?: string;
    /** Horários devolvidos/reservados que o servidor NOMEOU (profissional pedido e honrado): o `schedClaimGuard` só deixa a IA ligar o nome a eles. */
    named?: Array<{ startTime: number; professional: string }>;
    /** Códigos de oferta EMITIDOS neste ato: o guard de saída só trata `hN` como vazamento se for um destes (ou do estado da conversa). */
    codes?: string[];
    /**
     * B3: mudança REAL feita neste ato (o guard e o texto seguro passam a ter lastro para "remarquei/cancelei"): `rescheduled` (troca feita,
     * novo `scheduled`), `proposed` (pedido de troca, o original continua valendo), `cancelled` (horário marcado cancelado), `withdrawn`
     * (pedido pendente desistido). `from` = início do horário antigo/cancelado; `to` = início do novo (troca).
     */
    change?: { kind: "rescheduled" | "proposed" | "cancelled" | "withdrawn"; from: number; to?: number };
    /**
     * B3 (re-revisão do PR #231): `requestCancel` aceito. `text` é a pergunta canônica do servidor (`cancelPromptText`), que SUBSTITUI o
     * texto do modelo no commit da rodada; `code` vai como marca da mensagem e só com ela (e esse texto exato) a intenção ganha `shownAt`.
     */
    cancelPrompt?: { code: string; text: string };
    /**
     * Simulação de 11/12: `askPresenceConfirmation` aceito. `text` é a pergunta de presença do servidor (`presenceAskText`), que SUBSTITUI o
     * texto do modelo no commit; a mensagem leva a marca `schedPresenceAsk` (agendamento + início) e só com ela o "sim" seguinte confirma.
     */
    presenceAsk?: { appointmentId: string; startTime: number; text: string };
    /**
     * Revisão do #267: ofertas de GRUPO emitidas neste ato (busca ou alternativas com `people` ≥ 2): o tamanho conferido e os horários. Só
     * estas o texto seguro de grupo pode reapresentar (oferta de uma pessoa reservaria uma pessoa só).
     */
    groupOffer?: { people: number; times: number[] };
  };
};

/** Revisão do #267: as ofertas emitidas que são de GRUPO (todas do mesmo tamanho, ≥ 2), para `control.groupOffer`. */
const groupOfferOf = (offers: ReadonlyArray<{ startTime: number; people?: number }>): { groupOffer?: { people: number; times: number[] } } => {
  const people = offers[0]?.people;
  if (people === undefined || people < 2 || offers.some((o) => o.people !== people)) return {};
  return { groupOffer: { people, times: offers.map((o) => o.startTime) } };
};

const namedOf = (offers: ReadonlyArray<{ startTime: number; professional?: string }>): { named?: Array<{ startTime: number; professional: string }> } => {
  const named = offers.flatMap((o) => (o.professional ? [{ startTime: o.startTime, professional: o.professional }] : []));
  return named.length > 0 ? { named } : {};
};

export const outcome = (result: ToolText, extra: Partial<SchedToolOutcome["control"]> = {}): SchedToolOutcome => ({
  result,
  control: { offeredTimes: [], handoff: false, ...extra },
});

// ---------------------------------------------------------------------------
// Acesso: as condições em que as tools existem (registro) e valem (execução)
// ---------------------------------------------------------------------------

export type SchedAiReason =
  | "org"
  | "modulo_desligado"
  | "ia_desligada"
  | "agente"
  | "sem_permissao"
  | "conversa"
  | "grupo"
  | "sem_contato"
  | "nao_cliente"
  | "politica"
  | "sem_servico"
  | "sem_recurso";

export type SchedAiAccess =
  | { ok: false; reason: SchedAiReason }
  | {
      ok: true;
      org: Doc<"organizations">;
      tz: string;
      settings: ResolvedSchedSettings;
      agent: Doc<"teamMembers">;
      conversation: Doc<"conversations"> | null;
      lead: Doc<"leads"> | null;
      contact: Doc<"contacts"> | null;
      services: Doc<"schedServices">[];
      /** Recursos ATIVOS da org (já lidos para o gate `sem_recurso`): a busca resolve o profissional pedido por eles. */
      resources: Doc<"schedResources">[];
      /** Política de reserva EFETIVA: `auto` só com o aceite do dono (`autoAck`); sem ele vale `propose`. */
      bookPolicy: "propose" | "auto";
      canBook: boolean;
      /**
       * B3: política EFETIVA das tools de remarcar/cancelar/desistir; `null` = elas não existem (interruptor `changeToolsEnabled` desligado,
       * simulador sem conversa, agente sem `agenda:edit`). Mesma condição para o registry e para o executor.
       */
      changePolicy: ChangePolicy | null;
    };

/**
 * `conversationId` ausente = simulador (sem conversa nem contato). Com conversa: 1:1, contato da conversa presente e
 * não "fora do comercial". `need: "book"` exige também `ai.book !== "off"` e permissão `agenda:edit` do agente.
 */
export async function loadSchedAiAccess(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; agentMemberId: Id<"teamMembers">; conversationId?: Id<"conversations">; need: "consult" | "book" }
): Promise<SchedAiAccess> {
  const org = await ctx.db.get(args.organizationId);
  if (!org) return { ok: false, reason: "org" };
  if (!modulesOf(org).scheduling) return { ok: false, reason: "modulo_desligado" };
  if (!orgAiActive(org)) return { ok: false, reason: "ia_desligada" };
  const agent = await ctx.db.get(args.agentMemberId);
  if (!agent || agent.organizationId !== org._id || agent.type !== "ai" || agent.status !== "active") {
    return { ok: false, reason: "agente" };
  }
  // RBAC do agente (mesma regra de `assertAgentCan`, que exige o ctx completo): a IA precisa de `agenda`.
  const permissions = resolvePermissions(agent.role as Role, agent.permissions as Permissions | undefined);
  if (!hasPermission(permissions, "agenda", args.need === "book" ? "edit" : "view_own")) {
    return { ok: false, reason: "sem_permissao" };
  }

  let conversation: Doc<"conversations"> | null = null;
  let lead: Doc<"leads"> | null = null;
  let contact: Doc<"contacts"> | null = null;
  if (args.conversationId) {
    conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== org._id) return { ok: false, reason: "conversa" };
    if (conversation.kind === "group") return { ok: false, reason: "grupo" };
    lead = await getLeadRef(ctx.db, conversation.leadId);
    if (!lead || lead.organizationId !== org._id) return { ok: false, reason: "conversa" };
    contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
    if (!contact || contact.organizationId !== org._id) return { ok: false, reason: "sem_contato" };
    if (isOffBusiness(effectiveRelation(contact, conversation))) return { ok: false, reason: "nao_cliente" };
  }

  const doc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
    .first();
  const settings = resolveSchedSettings(doc);
  if (!settings.ai.consult) return { ok: false, reason: "politica" };
  const canBook = settings.ai.book !== "off";
  if (args.need === "book" && !canBook) return { ok: false, reason: "politica" };

  const all = await ctx.db
    .query("schedServices")
    .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
    .take(MAX_SERVICES_PER_ORG + 1);
  const services = all
    .filter((s) => s.active && s.aiBookable !== false)
    .sort((a, b) => a.sortOrder - b.sortOrder || (a._id < b._id ? -1 : 1));
  if (services.length === 0) return { ok: false, reason: "sem_servico" };
  const resources = await ctx.db
    .query("schedResources")
    .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
    .take(MAX_RESOURCES_PER_ORG + 1);
  const activeResources = resources.filter((r) => r.active);
  if (activeResources.length === 0) return { ok: false, reason: "sem_recurso" };

  const tz = assertValidTimezone(org.settings.timezone);
  const bookPolicy = settings.ai.book === "auto" && settings.ai.autoAck !== undefined ? "auto" : "propose";
  return { ok: true, org, tz, settings, agent, conversation, lead, contact, services, resources: activeResources, bookPolicy, canBook, changePolicy: changePolicyOf(settings, permissions, conversation !== null) };
}

/**
 * B3: política das tools de mudança. Desligada (`null`) sem o interruptor, sem conversa (simulador) ou sem `agenda:edit` do agente. Remarcar e
 * desistir dependem de `ai.book !== "off"` (a porta recusa marcação da IA com ela desligada); `auto` (remarcar) e cancelar marcado só com o aceite.
 */
export function changePolicyOf(settings: ResolvedSchedSettings, permissions: Permissions, hasConversation: boolean): ChangePolicy | null {
  if (!settings.ai.changeToolsEnabled || !hasConversation || !hasPermission(permissions, "agenda", "edit")) return null;
  const acked = settings.ai.autoAck !== undefined;
  const canBook = settings.ai.book !== "off";
  return {
    reschedule: !canBook || settings.ai.reschedule === "off" ? "off" : settings.ai.reschedule === "auto" && acked ? "auto" : "propose",
    cancel: settings.ai.cancel === "auto" && acked,
    withdraw: canBook,
    cancelMinNoticeHours: settings.ai.cancelMinNoticeHours,
  };
}

const ACCESS_MESSAGE: Record<SchedAiReason, string> = {
  org: "A agenda não está disponível.",
  modulo_desligado: "A agenda não está ligada neste negócio.",
  ia_desligada: "A agenda não está disponível para a IA.",
  agente: "A agenda não está disponível para este atendente.",
  sem_permissao: "A agenda não está disponível para este atendente.",
  conversa: "A agenda não está disponível nesta conversa.",
  grupo: "A agenda não está disponível em grupos.",
  sem_contato: "A agenda precisa do contato desta conversa.",
  nao_cliente: "A agenda não está disponível para este contato.",
  politica: "A IA não está autorizada a mexer na agenda neste negócio.",
  sem_servico: "Não há serviço liberado para marcação pela IA.",
  sem_recurso: "Não há sala ou profissional ativo na agenda.",
};

export const accessError = (reason: SchedAiReason): SchedToolOutcome =>
  outcome(toolError("agenda_desligada", `${ACCESS_MESSAGE[reason]} Diga ao cliente que a equipe confirma os horários e, se ele quiser marcar, chame requestHandoff.`));

// ---------------------------------------------------------------------------
// Contexto do prompt
// ---------------------------------------------------------------------------

export type SchedRunContext = {
  /** `change` (B3): presente só com as tools de remarcar/cancelar ligadas para esta conversa (política efetiva). */
  tools: { find: boolean; book: boolean; change?: ChangePolicy };
  book: "propose" | "auto";
  services: SchedPromptService[];
  moreServices: boolean;
  /** Próximos agendamentos ativos do contato (até 10; o prompt mostra 3). Alimentam o `schedClaimGuard` (E). */
  upcoming: SchedUpcoming[];
  /** Decisões das últimas 72 h sobre pedidos DESTE contato (recusado pela equipe, vencido, cancelado; até 3): a IA responde "e aí, confirmou?" com o estado real. */
  decided: SchedDecided[];
  /** Ofertas VIGENTES da conversa: já MOSTRADAS ao cliente (`shownAt`) e não vencidas. Só estes códigos valem. */
  offers: SchedCurrentOffer[];
  timezone: string;
  /** Nomes dos recursos ativos da org: SÓ para o `schedClaimGuard` (nunca entram no prompt nem no envelope). */
  guardNames: string[];
  /** A conversa tem repasse PENDENTE (lido pelo índice `by_conversation_and_status`): "já passei seu pedido para a equipe" é verdade. */
  handoffPending: boolean;
  /** Todos os códigos de oferta guardados na conversa (mostrados ou não): `hN` fora desta lista não é vazamento. */
  offerCodes: string[];
  /** Juiz de afirmação (D3) ligado para esta org (`schedSettings.ai.claimJudge`; ausente = ligado). */
  claimJudge: boolean;
  /**
   * O contato NÃO tem nenhum agendamento ativo (nem futuro nem em andamento nas últimas 72 h; leitura completa), com a IA na agenda desta
   * conversa. Liga o "nenhum horário" do envelope e a regra da premissa falsa do guard. Ausente = não sabemos.
   */
  noBookingOnFile?: boolean;
  /**
   * A recusa `pedido_de_grupo` já foi emitida nesta conversa (há menos de `GROUP_ASK_TTL_MS`): a IA já perguntou quantas pessoas são.
   * A busca seguinte vale como vier (`people` informado, inclusive 1); sem `people`, só conta o que o cliente disse DEPOIS.
   */
  groupAskedAt?: number;
  /**
   * B3: a pergunta "você confirma o cancelamento…?" já SAIU (`shownAt`) e vale (30 min, alvo ainda ativo no mesmo horário): o código vai no
   * envelope para a IA chamar `confirmCancel` na rodada seguinte (o resultado de `requestCancel` não volta no histórico).
   */
  pendingCancel?: { code: string; label: string; kind: "cancel" | "withdraw" };
  /**
   * Bloco 3: a confirmação de presença por resposta ao lembrete está ligada (`reminders.confirmByReply` efetivo). Só liga a regra de presença
   * do guard/juiz (lastro = o carimbo `confirmed` em `upcoming`) e uma linha do prompt (rodada de acertos: resposta vaga ao lembrete = perguntar
   * de volta, sem repasse só por isso); o envelope não muda. Ausente = desligado.
   */
  presenceConfirm?: boolean;
  /**
   * Simulação de 11/12: a tool `askPresenceConfirmation` existe (confirmação por resposta ligada e conversa). O registro tira em rascunho
   * (`suggest`); o executor reconfere tudo no ato (`presenceAskTarget`). Ausente = a tool não existe e o prompt é o de antes.
   */
  presenceAsk?: boolean;
  /** Prazo do sinal ligado: `trust` = a palavra do cliente vale (a tool pede `newPeople`); `house` = o contato já é da casa. Ausente = desligado. */
  deposit?: { trust: boolean; house: boolean; minutes: number };
};

const MINUTE_MS = 60_000;
const UPCOMING_STATUSES = ["pending_approval", "scheduled", "confirmed"] as const;
/** Ativo que já começou (janela de 72 h para trás): ainda é "horário do cliente" para a regra da premissa falsa. */
const ONGOING_STATUSES = ["pending_approval", "scheduled", "confirmed", "checked_in"] as const;
/** Validade da marca "a IA já perguntou quantas pessoas são" (`schedConversationState.groupAskedAt`). */
export const GROUP_ASK_TTL_MS = 6 * 3_600_000;
const UPCOMING_PAGE_SIZE = 20;
const UPCOMING_PAGES = 5;
const UPCOMING_SHOWN = 10;

function priceLabel(cents: number | undefined, currency: string): string | undefined {
  if (cents === undefined || !Number.isFinite(cents) || cents < 0) return undefined;
  const value = (cents / 100).toFixed(2).split(".").join(",");
  return currency === "BRL" ? `R$ ${value}` : `${currency} ${value}`;
}

/** Decisão recente da equipe (ou vencimento) que o cliente pode perguntar: o que a IA precisa saber para responder certo. */
const DECIDED_WINDOW_MS = 72 * 3_600_000;
const DECIDED_SHOWN = 3;

/** `declined` = cancelado pela equipe a partir de pedido que nunca foi aprovado; `cancelled` = qualquer outro cancelamento; `expired` = proposta vencida. */
function decidedKindOf(r: Doc<"schedAppointments">): SchedDecided["kind"] | null {
  // Recusado = a equipe cancelou um pedido que ainda estava `pending_approval` (carimbo `cancelledFromStatus`); sem carimbo, ou saído de outro status
  // (marcado direto pela equipe e depois cancelado, aprovado e cancelado), é só "cancelado".
  if (r.status === "cancelled") return r.cancelledByClass === "staff" && r.cancelledFromStatus === "pending_approval" ? "declined" : "cancelled";
  if (r.status === "pending_approval" && r.needsAttention?.code === "proposal_expired") return "expired";
  return null;
}

/**
 * Agendamentos do contato para a IA: os ATIVOS futuros (`upcoming`, até 10) e as decisões das últimas 72 h (`decided`, até 3: recusado pela
 * equipe, vencido, cancelado), para a IA responder "e aí, confirmou?" com o estado real. Uma leitura só pelo índice por contato, em lotes de
 * 20 por início a partir de `agora − 72 h` (até 5 lotes = 100 linhas, como antes): o custo a mais é só as linhas do contato na janela de 72 h
 * para trás (tipicamente 0 a 3 documentos). Cancelados/remarcados no meio não escondem os seguintes. Proposta vencida NÃO é ativa.
 */
export async function loadContactAgenda(
  ctx: ReadCtx,
  args: {
    organizationId: Id<"organizations">;
    contactId: Id<"contacts">;
    now: number;
    tz: string;
    limit?: number;
    /**
     * B3: só com as tools de mudança LIGADAS (`changePolicy`): a conversa cujas mudanças REAIS (`aiChange`, gravado pela porta) viram
     * lastro do guard (`decided[].byClient`, `upcoming[].rescheduledFrom`). Ausente = nenhum lastro (desligado = guard de antes).
     */
    changeBacking?: { conversationId: Id<"conversations"> };
    /** Prazo do sinal vigente: sem ele (opção desligada no meio) a vaga não cai, e a IA não promete prazo nenhum. */
    deposit?: ResolvedDeposit;
  }
): Promise<{ upcoming: SchedUpcoming[]; decided: SchedDecided[]; noneOnFile: boolean; activeRows: Doc<"schedAppointments">[] }> {
  const limit = args.limit ?? UPCOMING_SHOWN;
  // "Nada no sistema" (premissa falsa): só quando a leitura foi COMPLETA e nenhuma linha da janela está ativa, nem a que já começou
  // (em andamento, check-in): "meu horário de hoje às 10h" às 10h05 não pode virar "não encontrei horário no seu nome".
  let ongoing = false;
  let complete = false;
  const active: Doc<"schedAppointments">[] = [];
  const decided: Array<{ row: Doc<"schedAppointments">; kind: SchedDecided["kind"]; at: number }> = [];
  const seen = new Set<string>();
  const windowStart = args.now - DECIDED_WINDOW_MS;
  const today = localDateOf(args.now, args.tz);
  let from = windowStart;
  let inclusive = true;
  for (let page = 0; page < UPCOMING_PAGES && active.length < limit; page++) {
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_contact_and_start", (q) =>
        inclusive ? q.eq("contactId", args.contactId).gte("startTime", from) : q.eq("contactId", args.contactId).gt("startTime", from)
      )
      .take(UPCOMING_PAGE_SIZE);
    for (const r of rows) {
      if (seen.has(r._id)) continue;
      seen.add(r._id);
      if (r.organizationId !== args.organizationId) continue;
      const kind = decidedKindOf(r);
      if (kind) {
        const at = kind === "expired" ? (r.needsAttention?.at ?? r.statusChangedAt) : (r.cancelledAt ?? r.statusChangedAt);
        if (at >= windowStart) decided.push({ row: r, kind, at });
      } else if (r.startTime >= args.now && (UPCOMING_STATUSES as readonly string[]).includes(r.status)) active.push(r);
      else if (isOnFileRow(r, today, args.tz)) ongoing = true;
    }
    if (rows.length < UPCOMING_PAGE_SIZE) {
      complete = true;
      break;
    }
    from = rows[rows.length - 1].startTime;
    inclusive = false;
  }
  const activeRows = active.slice(0, limit);
  const labelOf = (startTime: number) => formatSlotText(startTime, args.now, args.tz);
  const upcoming: SchedUpcoming[] = [];
  for (const [i, r] of activeRows.entries()) {
    const item: SchedUpcoming = {
      ref: `a${i + 1}`,
      label: labelOf(r.startTime),
      startTime: r.startTime,
      serviceName: r.serviceName,
      status: r.status as SchedUpcoming["status"],
      // Nomes do retrato do agendamento: só o `schedClaimGuard` os lê (ligar "com o Léo" ao horário que de fato é com ele).
      resourceNames: r.resources.map((x) => x.name),
      ...(r.deposit && (r.deposit.receiptAt !== undefined || (isDepositOpen(r) && depositApplies(r, args.deposit))) ? { deposit: { due: formatTimeLabel(minutesOfDay(r.deposit.dueAt, args.tz)), receipt: r.deposit.receiptAt !== undefined } } : {}),
    };
    // B3: pedido de troca (proposta) ↔ o horário que ele substitui. O original quase sempre está na mesma lista; senão, 1 leitura.
    if (r.rescheduleOfId && r.status === "pending_approval") {
      const orig = activeRows.find((x) => x._id === r.rescheduleOfId) ?? (await ctx.db.get(r.rescheduleOfId));
      if (orig && orig.organizationId === args.organizationId) {
        item.rescheduleOf = labelOf(orig.startTime);
        // Rodada de acertos: pedido de troca da IA NESTA conversa (carimbo da porta) = lastro de "pedi a troca" no guard/juiz. Só com as tools ligadas.
        const backing = args.changeBacking;
        if (backing && r.aiChange?.kind === "proposed" && r.aiChange.conversationId === backing.conversationId) item.proposedFrom = orig.startTime;
      }
    }
    const proposal = activeRows.find((x) => x.rescheduleOfId === r._id && x.status === "pending_approval");
    if (proposal) item.pendingChangeTo = labelOf(proposal.startTime);
    // B3: remarcado PELA TOOL nesta conversa nas últimas 72 h (o guard aceita "remarquei de X para Y"): o início do antigo, 1 leitura só nesse caso.
    const backing = args.changeBacking;
    if (backing && r.rescheduledFromId && r.aiChange?.kind === "rescheduled" && r.aiChange.conversationId === backing.conversationId && r.aiChange.at >= windowStart) {
      const old = await ctx.db.get(r.rescheduledFromId);
      if (old && old.organizationId === args.organizationId) item.rescheduledFrom = old.startTime;
    }
    upcoming.push(item);
  }
  const recent = decided
    .sort((a, b) => b.at - a.at)
    .slice(0, DECIDED_SHOWN)
    .map((d, i) => ({
      ref: `d${i + 1}`,
      label: formatSlotText(d.row.startTime, args.now, args.tz),
      startTime: d.row.startTime,
      serviceName: d.row.serviceName,
      kind: d.kind,
      // B3: cancelado PELA TOOL nesta conversa (a IA confirmou com o cliente; carimbo da porta): "cancelei" passa a ser verdade. A equipe
      // registrar "o cliente cancelou" (`cancelledByClass: client`) NÃO é lastro.
      ...(d.kind === "cancelled" && args.changeBacking && d.row.aiChange?.kind === "cancelled" && d.row.aiChange.conversationId === args.changeBacking.conversationId
        ? { byClient: true }
        : {}),
      ...(d.kind === "expired" && d.row.deposit?.expiredAt !== undefined ? { noReceipt: { late: d.row.deposit.lateReceiptAt !== undefined } } : {}),
    }));
  return { upcoming, decided: recent, noneOnFile: complete && upcoming.length === 0 && !ongoing, activeRows };
}

/**
 * B3: os fatos de um agendamento ativo que decidem o que a IA pode fazer com ele (sempre do DOCUMENTO). `services` = os serviços que a IA
 * oferece (ativos e `aiBookable`); serviço fora dela bloqueia remarcar (a porta recusa serviço arquivado para a IA). `serviceDoc` serve à
 * política do serviço (cliente pode cancelar/remarcar, antecedência da remarcação), inclusive de serviço arquivado.
 */
export function changeFactsOf(
  r: Doc<"schedAppointments">,
  ctx: {
    services: ReadonlyArray<Doc<"schedServices">>;
    serviceDoc: Doc<"schedServices"> | null;
    activeRows: ReadonlyArray<Doc<"schedAppointments">>;
    /** Lead da conversa: agendamento de OUTRO lead do contato a porta recusa para o ator IA (`belongsToConversation`). */
    leadId?: Id<"leads"> | null;
    /** O contato já fez `AI_CHANGES_PER_CONTACT_PER_DAY` mudanças pela IA hoje. */
    limitReached?: boolean;
  }
): ChangeFacts {
  const svc = ctx.serviceDoc;
  return {
    ...(r.leadId !== undefined && (ctx.leadId === null || ctx.leadId === undefined || r.leadId !== ctx.leadId) ? { otherLead: true } : {}),
    ...(ctx.limitReached ? { limitReached: true } : {}),
    status: r.status as ChangeFacts["status"],
    startTime: r.startTime,
    proposal: r.rescheduleOfId !== undefined,
    hasPendingChange: ctx.activeRows.some((x) => x.rescheduleOfId === r._id && x.status === "pending_approval"),
    party: r.partyKey !== undefined,
    conflict: r.resources.some((x) => !x.allocated),
    serviceBlocked: !ctx.services.some((x) => x._id === r.serviceId),
    clientCanCancel: svc?.clientCanCancel !== false,
    clientCanReschedule: svc?.clientCanReschedule !== false,
    rescheduleNoticeMin: svc?.minRescheduleNoticeMin ?? 0,
  };
}

const AI_CHANGES_SCAN_MAX = 100;

/**
 * B3: quantas mudanças a IA já fez hoje (dia local) para o contato (`aiChange.at` desde o início do dia: troca, pedido de troca, cancelamento,
 * desistência). Toda linha mudada hoje tem início >= início do dia (só se muda horário futuro), então basta a faixa do índice por contato a partir
 * dali. Lote cheio = não dá para afirmar: conta como teto atingido (fail-closed).
 */
export async function aiChangesToday(ctx: ReadCtx, args: { organizationId: Id<"organizations">; contactId: Id<"contacts">; now: number; tz: string }): Promise<number> {
  const dayStart = dayBounds(localDateOf(args.now, args.tz), args.tz).start;
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_contact_and_start", (q) => q.eq("contactId", args.contactId).gte("startTime", dayStart))
    .take(AI_CHANGES_SCAN_MAX);
  if (rows.length >= AI_CHANGES_SCAN_MAX) return Number.POSITIVE_INFINITY;
  return rows.filter((r) => r.organizationId === args.organizationId && r.aiChange !== undefined && r.aiChange.at >= dayStart).length;
}

/**
 * Linha que conta como "o cliente TEM registro" para a premissa falsa: ativo (inclusive o que já começou: em andamento, check-in) ou
 * atendido/faltou HOJE no dia local ("cheguei atrasada no meu horário das 10h" depois de marcado `no_show`).
 */
function isOnFileRow(r: Doc<"schedAppointments">, today: string, tz: string): boolean {
  if ((ONGOING_STATUSES as readonly string[]).includes(r.status)) return true;
  return (r.status === "completed" || r.status === "no_show") && localDateOf(r.startTime, tz) === today;
}

const OTHER_RECORD_TAKE = 20;

/** Compromisso legado de hoje em diante (dia local), ou série recorrente ainda valendo. */
function legacyAhead(e: Doc<"calendarEvents">, now: number, today: string, tz: string): boolean {
  if (localDateOf(e.startTime, tz) >= today) return true;
  return e.recurrence !== undefined && (e.recurrence.endDate === undefined || e.recurrence.endDate >= now);
}

/**
 * Outros lugares onde o horário do cliente pode estar e que `by_contact_and_start` não vê (revisão do PR #217): agendamento ligado só ao
 * LEAD (marcado pela tela/REST sem contato), e compromisso legado (`calendarEvents`) do lead ou do contato de hoje em diante. Lote
 * cheio = não dá para afirmar nada (conta como registro). Só roda quando o contato não tem nada (candidato a "nada no sistema").
 */
async function otherRecordOnFile(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; leadId: Id<"leads"> | null; contactId: Id<"contacts">; now: number; tz: string }
): Promise<boolean> {
  const today = localDateOf(args.now, args.tz);
  const leadId = args.leadId;
  if (leadId) {
    const rows = await ctx.db
      .query("schedAppointments")
      .withIndex("by_lead_and_start", (q) => q.eq("leadId", leadId).gte("startTime", args.now - DECIDED_WINDOW_MS))
      .take(OTHER_RECORD_TAKE);
    if (rows.length >= OTHER_RECORD_TAKE) return true;
    if (rows.some((r) => r.organizationId === args.organizationId && ((r.startTime >= args.now && (UPCOMING_STATUSES as readonly string[]).includes(r.status)) || isOnFileRow(r, today, args.tz)))) return true;
    const legacyByLead = await ctx.db.query("calendarEvents").withIndex("by_lead", (q) => q.eq("leadId", leadId)).take(OTHER_RECORD_TAKE);
    if (legacyByLead.length >= OTHER_RECORD_TAKE) return true;
    if (legacyByLead.some((e) => e.organizationId === args.organizationId && e.status !== "cancelled" && legacyAhead(e, args.now, today, args.tz))) return true;
  }
  const legacyByContact = await ctx.db.query("calendarEvents").withIndex("by_contact", (q) => q.eq("contactId", args.contactId)).take(OTHER_RECORD_TAKE);
  if (legacyByContact.length >= OTHER_RECORD_TAKE) return true;
  return legacyByContact.some((e) => e.organizationId === args.organizationId && e.status !== "cancelled" && legacyAhead(e, args.now, today, args.tz));
}

/** Próximos agendamentos ativos do contato (sem as decisões recentes). */
export async function loadUpcomingOfContact(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; contactId: Id<"contacts">; now: number; tz: string; limit?: number }
): Promise<SchedUpcoming[]> {
  return (await loadContactAgenda(ctx, args)).upcoming;
}

/** Contato da conversa 1:1 (sem exigir IA, serviço nem recurso): o guard de afirmação precisa dos agendamentos dele. */
async function contactOfConversation(
  ctx: ReadCtx,
  org: Doc<"organizations">,
  conversationId: Id<"conversations"> | undefined
): Promise<Doc<"contacts"> | null> {
  if (!conversationId) return null;
  const conversation = await ctx.db.get(conversationId);
  if (!conversation || conversation.organizationId !== org._id || conversation.kind === "group") return null;
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (!lead || lead.organizationId !== org._id || !lead.contactId) return null;
  const contact = await ctx.db.get(lead.contactId);
  return contact && contact.organizationId === org._id ? contact : null;
}

/**
 * `null` = módulo `scheduling` desligado (nada de agenda na run). Com o módulo ligado SEMPRE devolve o contexto: as
 * `tools` dizem se existem nesta run (mesmas condições do executor, `loadSchedAiAccess`), e `upcoming`/`offers` alimentam o
 * output guard (que fica LIGADO com o módulo, mesmo sem as tools) e o envelope do prompt.
 */
export async function schedContextCore(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; agentMemberId: Id<"teamMembers">; conversationId?: Id<"conversations">; now: number }
): Promise<SchedRunContext | null> {
  const org = await ctx.db.get(args.organizationId);
  if (!org || !modulesOf(org).scheduling) return null;
  const access = await loadSchedAiAccess(ctx, { ...args, need: "consult" });
  const contact = access.ok ? access.contact : await contactOfConversation(ctx, org, args.conversationId);
  let tz = "America/Sao_Paulo";
  try {
    tz = assertValidTimezone(org.settings.timezone);
  } catch {
    // fuso inválido: o guard e o prompt seguem no padrão do produto
  }
  const changeBacking = access.ok && access.changePolicy && args.conversationId ? { conversationId: args.conversationId } : undefined;
  const { upcoming, decided, noneOnFile, activeRows } = contact
    ? await loadContactAgenda(ctx, { organizationId: org._id, contactId: contact._id, now: args.now, tz, ...(changeBacking ? { changeBacking } : {}), ...(access.ok ? { deposit: access.settings.deposit } : {}) })
    : { upcoming: [] as SchedUpcoming[], decided: [] as SchedDecided[], noneOnFile: false, activeRows: [] as Doc<"schedAppointments">[] };
  const handoffPending = args.conversationId
    ? (await ctx.db.query("handoffs").withIndex("by_conversation_and_status", (q) => q.eq("conversationId", args.conversationId).eq("status", "pending")).first()) !== null
    : false;
  let offers: SchedCurrentOffer[] = [];
  let offerCodes: string[] = [];
  let groupAskedAt: number | undefined;
  let pendingCancel: SchedRunContext["pendingCancel"];
  if (access.ok && args.conversationId) {
    const state = await loadConversationState(ctx, args.conversationId);
    if (state?.groupAskedAt !== undefined && args.now - state.groupAskedAt < GROUP_ASK_TTL_MS) groupAskedAt = state.groupAskedAt;
    // B3: o código da confirmação de cancelamento em aberto (`c…`) também não pode vazar ao cliente.
    const intent = pendingCancelOf(state);
    offerCodes = [...offersStateOf(state).offers.map((o) => o.code), ...(intent ? [intent.code] : [])];
    if (access.changePolicy && intent && intent.shownAt !== undefined && args.now < intent.expiresAt) {
      const target = activeRows.find((r) => r._id === intent.appointmentId && r.startTime === intent.startTime);
      if (target) pendingCancel = { code: intent.code, label: formatSlotText(intent.startTime, args.now, tz), kind: intent.kind };
    }
    for (const o of currentOffers(offersStateOf(state), args.now)) {
      // B3: oferta de remarcação diz qual horário ela troca (o servidor sabe; a IA nunca recebe o id).
      let rescheduleOf: string | undefined;
      if (o.rescheduleOfId) {
        const target = activeRows.find((r) => r._id === o.rescheduleOfId);
        // alvo que já não está ativo (cancelado, remarcado): a oferta de troca não vale mais e sai do envelope
        if (!target) continue;
        rescheduleOf = formatSlotText(target.startTime, args.now, tz);
      }
      offers.push({
        code: o.code,
        label: formatSlotText(o.startTime, args.now, tz),
        startTime: o.startTime,
        ...(o.professional ? { professional: o.professional } : {}),
        ...(o.placement ? { placement: o.placement } : {}),
        ...(rescheduleOf ? { rescheduleOf } : {}),
      });
    }
  }
  if (!access.ok) {
    return { tools: { find: false, book: false }, book: "propose", services: [], moreServices: false, upcoming, decided, offers, timezone: tz, guardNames: [], handoffPending, offerCodes, claimJudge: false };
  }
  const listed = access.services.slice(0, MAX_SERVICES_IN_PROMPT);
  const currency = org.settings.currency;
  // B3: o que cada horário permite (remarcar/cancelar/desistir), escrito pelo servidor para o envelope. Só com as tools ligadas (senão o envelope é o de antes).
  const changePolicy = access.changePolicy;
  if (changePolicy && upcoming.length > 0) {
    const limitReached = contact !== null && (await aiChangesToday(ctx, { organizationId: org._id, contactId: contact._id, now: args.now, tz })) >= AI_CHANGES_PER_CONTACT_PER_DAY;
    for (const [i, u] of upcoming.entries()) {
      const row = activeRows[i];
      const serviceDoc = access.services.find((x) => x._id === row.serviceId) ?? (await ctx.db.get(row.serviceId));
      u.change = changeAbilityOf(changeFactsOf(row, { services: access.services, serviceDoc, activeRows, leadId: access.lead?._id ?? null, limitReached }), changePolicy, args.now);
    }
  }
  // "Nada no sistema": o contato sem nada E nenhum outro registro (lead, compromisso legado). Contato duplicado não é visível daqui:
  // por isso o envelope e o texto seguro dizem "por este número" e nunca que o horário não existe.
  const nothingOnFile =
    noneOnFile && contact !== null && !(await otherRecordOnFile(ctx, { organizationId: org._id, leadId: access.lead?._id ?? null, contactId: contact._id, now: args.now, tz }));
  return {
    tools: { find: true, book: access.canBook, ...(changePolicy ? { change: changePolicy } : {}) },
    book: access.bookPolicy,
    services: listed.map((sv) => ({ name: sv.name, durationMin: sv.durationMin, ...(priceLabel(sv.priceCents, currency) ? { priceLabel: priceLabel(sv.priceCents, currency) } : {}) })),
    moreServices: access.services.length > MAX_SERVICES_IN_PROMPT,
    upcoming,
    decided,
    offers,
    timezone: access.tz,
    guardNames: access.resources.map((r) => r.name),
    handoffPending,
    offerCodes,
    claimJudge: access.settings.ai.claimJudge,
    // Só com a IA na agenda desta conversa (`access.ok`: contato presente, módulo, serviço e recurso): fora disso o cliente pode ter
    // horário em outro lugar e ninguém afirma "nada no sistema".
    ...(nothingOnFile ? { noBookingOnFile: true } : {}),
    ...(groupAskedAt !== undefined ? { groupAskedAt } : {}),
    ...(pendingCancel ? { pendingCancel } : {}),
    ...(access.settings.reminders.confirmByReply ? { presenceConfirm: true } : {}),
    ...(access.settings.reminders.confirmByReply && args.conversationId ? { presenceAsk: true } : {}),
    ...(access.settings.deposit && access.canBook ? { deposit: { trust: access.settings.deposit.trustClientWord, minutes: access.settings.deposit.holdMin, house: await isHouseClient(ctx, contact) } } : {}),
  };
}

// ---------------------------------------------------------------------------
// findAvailableTimes
// ---------------------------------------------------------------------------

export type FindSearchOutcome =
  | { kind: "error"; result: ToolText }
  | { kind: "none"; result: ToolText }
  | {
      kind: "slots";
      service: Doc<"schedServices">;
      args: FindArgs;
      echo: string;
      tz: string;
      now: number;
      /** Os horários a oferecer, na ordem (o pedido, quando livre, vem primeiro). */
      slots: Slot[];
      hasMore: boolean;
      /** Horários livres distintos na janela pedida. */
      total: number;
      /** Hora pedida: `available` = o primeiro de `slots` é o horário pedido. */
      wanted?: { timeMin: number; available: boolean; reason?: UnavailableReason };
      /** Por que o turno pedido não tinha vaga (com `periodMissed`) e se havia vaga em cima da hora (`searchSlots` com `explain`). */
      missedReason?: UnavailableReason;
      noticeCut?: boolean;
      /** Antecedência mínima aplicada: curta vira encaixe com a equipe, longa é regra da casa. */
      noticeMin: number;
      /** O que o servidor fez com o profissional/sala pedido (só com `args.professional`). */
      professional?: ProfessionalNote;
      /** O turno pedido não tinha vaga: os `slots` são do mesmo dia, em outro turno. */
      periodMissed?: SchedPeriod;
      /** Nome do recurso que TODAS as ofertas têm (filtro honrado); as ofertas e a reserva o fixam. */
      named?: string;
    };

/** Leitura pura da busca (serve ao executor e ao simulador): serviço, data, profissional, hora, `searchSlots` com audiência `ai`. */
export async function runFindSearch(
  ctx: ReadCtx,
  access: Extract<SchedAiAccess, { ok: true }>,
  asked: FindArgs,
  now: number,
  /** O tamanho que o cliente disse com certeza (`statedPartySize`): vale quando a IA omitiu `people`. */
  groupSize?: number
): Promise<FindSearchOutcome> {
  let args = asked;
  const idPicked = ctx.db.normalizeId("schedServices", args.service);
  const byId = idPicked ? access.services.find((s) => s._id === idPicked) : undefined;
  const service =
    byId ??
    (() => {
      const m = matchService(
        access.services.map((s) => ({ id: s._id as string, name: s.name, durationMin: s.durationMin })),
        args.service
      );
      return m ? access.services.find((s) => s._id === m.id) : undefined;
    })();
  if (!service) {
    return {
      kind: "error",
      result: toolError(
        "servico_desconhecido",
        `Serviços disponíveis: ${serviceListText(access.services)}. Pergunte ao cliente qual deles ele quer e use o nome exato.`
      ),
    };
  }
  // Na vaga de casal, 1 já são os dois.
  if (args.peopleOmitted && groupSize !== undefined && !(groupSize === 2 && coupleUnitOf(access, service._id))) args = { ...args, people: groupSize };
  const maxAdvanceDays = service.maxAdvanceDays ?? access.settings.maxAdvanceDays;
  const when = resolveDateRef(args.dateRef, now, access.tz, { maxAdvanceDays });
  if (!when.ok) return { kind: "error", result: toolError("data_invalida", when.error) };
  const base = {
    organizationId: access.org._id,
    serviceId: service._id,
    fromLocalDate: when.from,
    toLocalDate: when.to,
    period: args.period,
    audience: "ai" as const,
    now,
    limit: 3,
    explain: true,
    ...(args.people > 1 ? { partySize: args.people } : {}),
    ...(args.timeMin !== undefined ? { wantTimeMin: args.timeMin } : {}),
  };

  // Profissional/sala pedido: o SERVIDOR resolve o nome para um recurso ativo da org (nunca id vindo do modelo). Achou um só: a busca
  // filtra por ele e a oferta o nomeia. Ambíguo, desconhecido, que não faz o serviço ou sem horário: busca sem filtro e a resposta diz isso.
  let found: SearchSlotsResult;
  let professional: ProfessionalNote | undefined;
  let named: string | undefined;
  if (args.professional && args.people > 1) {
    professional = { kind: "ignored_group" };
    found = await searchSlots(ctx, base);
  } else if (args.professional) {
    const m = matchResource(access.resources.map((r) => ({ id: r._id as string, name: r.name })), args.professional);
    if (m.kind === "found") {
      const filtered = await searchSlots(ctx, { ...base, resourceIds: [m.resource.id as Id<"schedResources">] });
      // "Honrado" = o recurso pedido FAZ PARTE do plano de cada horário (uma sala pedida para um serviço que só usa profissional não
      // restringe nada: dizer "com a Sala Rosa" seria falso).
      const filteredSlots = filtered.slots.length > 0 ? filtered.slots : filtered.wanted?.slot ? [filtered.wanted.slot] : [];
      const honored = filteredSlots.length > 0 && filteredSlots.every((x) => x.resourceIds.includes(m.resource.id as Id<"schedResources">));
      if (honored || (filteredSlots.length === 0 && filtered.reason === "unverifiable")) {
        found = filtered;
        // o nome que volta à IA é o que o CLIENTE disse (curto), nunca o do cadastro
        const shown = shortProfessionalName(args.professional) || shortProfessionalName(m.resource.name).split(/\s+/)[0] || m.resource.name.trim();
        professional = { kind: "filtered", name: shown };
        named = shown;
      } else {
        professional =
          filtered.reason === "no_matching_resource" || filteredSlots.length > 0
            ? { kind: "not_for_service", name: m.resource.name }
            : { kind: "not_available", name: m.resource.name };
        found = await searchSlots(ctx, base);
      }
    } else {
      professional = m.kind === "ambiguous" ? { kind: "ambiguous" } : { kind: "not_found" };
      found = await searchSlots(ctx, base);
    }
  } else {
    found = await searchSlots(ctx, base);
  }
  // A hora pedida e livre vale mesmo quando o modo esconde o dia inteiro das ofertas padrão (slots vazio): checa ANTES do "sem horário".
  const wantedHit = found.wanted?.slot;
  if (found.reason === "unverifiable" && found.slots.length === 0 && !wantedHit) {
    return {
      kind: "error",
      result: toolError(
        "agenda_indisponivel",
        "Não consegui verificar a agenda agora. Diga ao cliente que a equipe confirma o horário e chame requestHandoff."
      ),
    };
  }
  // "Tem hoje à tarde?" com só 18h livre: a busca por turno vinha vazia e a IA dizia "hoje está cheio" (simulação de 29/12). Turno sem vaga
  // = oferece o que há no MESMO dia em outro turno, avisando. Só data de um dia: em faixa de dias a próxima data já responde.
  const askedPeriod = args.period && args.period !== "qualquer" ? args.period : undefined;
  let wholeDaySeen = false;
  if (found.slots.length === 0 && !wantedHit && askedPeriod && args.timeMin === undefined && !args.professional && when.from === when.to) {
    const sameDay = await searchSlots(ctx, { ...base, period: undefined });
    if (sameDay.slots.length > 0) {
      return {
        kind: "slots",
        service,
        args: { ...args, period: undefined },
        echo: when.echo,
        tz: access.tz,
        now,
        slots: sameDay.slots,
        hasMore: sameDay.totalFree > sameDay.slots.length,
        total: sameDay.totalFree,
        noticeMin: found.noticeMin,
        periodMissed: askedPeriod,
        ...(found.emptyReason ? { missedReason: found.emptyReason } : {}),
        ...(sameDay.noticeCut ? { noticeCut: true } : {}),
      };
    }
    wholeDaySeen = sameDay.reason !== "unverifiable";
  }
  // Com o profissional pedido honrado, o motivo não pode contar se ELE está ocupado ou de folga.
  const why = (r: UnavailableReason | undefined) => (named ? reasonForProfessional(r) : r);
  if (found.slots.length === 0 && !wantedHit) {
    const next = found.firstPossible ? formatDayLabel(found.firstPossible.startTime, now, access.tz) : undefined;
    return {
      kind: "none",
      result: noSlotsResult({
        echo: when.echo,
        period: args.period,
        people: args.people,
        nextDateLabel: next,
        ...(args.timeMin !== undefined ? { wanted: { timeMin: args.timeMin, reason: why(found.wanted?.reason) } } : {}),
        reason: why(found.emptyReason),
        noticeMin: found.noticeMin,
        ...(professional ? { professional } : {}),
        ...(wholeDaySeen ? { wholeDaySeen } : {}),
      }),
    };
  }
  // Hora pedida e livre: vem como PRIMEIRA oferta; senão as mais próximas dela (e a resposta diz que o pedido está indisponível).
  let slots = found.slots;
  let wanted: { timeMin: number; available: boolean; reason?: UnavailableReason } | undefined;
  if (found.wanted) {
    const hit = found.wanted.slot;
    const reason = why(found.wanted.reason);
    wanted = { timeMin: found.wanted.timeMin, available: hit !== undefined, ...(reason ? { reason } : {}) };
    slots = hit ? [hit, ...found.slots.filter((x) => x.startTime !== hit.startTime)].slice(0, 3) : found.wanted.nearest.length > 0 ? found.wanted.nearest : found.slots;
  }
  return {
    kind: "slots",
    service,
    args,
    echo: when.echo,
    tz: access.tz,
    now,
    slots,
    hasMore: found.totalFree > slots.length,
    total: found.totalFree,
    noticeMin: found.noticeMin,
    ...(wanted ? { wanted } : {}),
    ...(found.noticeCut ? { noticeCut: true } : {}),
    ...(professional ? { professional } : {}),
    ...(named ? { named } : {}),
  };
}

/** Fixação do plano da oferta na reserva (ver `bookOfferedTimeCore`). */
function pinOf(
  people: number,
  offer: { resourceIds: string[]; professional?: string },
  resources: ReadonlyArray<Doc<"schedResources">>
): { allowResourceFallback: false; resourceIds: Id<"schedResources">[] } | Record<string, never> {
  if (people !== 1 || offer.resourceIds.length === 0) return {};
  if (offer.professional) return { allowResourceFallback: false, resourceIds: offer.resourceIds as Id<"schedResources">[] };
  const persons = offer.resourceIds.filter((id) => resources.find((r) => r._id === id)?.kind === "person") as Id<"schedResources">[];
  // sem pessoa no plano (sala/equipamento): a troca equivalente vale como sempre
  return persons.length > 0 ? { allowResourceFallback: false, resourceIds: persons } : {};
}

const picksOf = (service: Doc<"schedServices">, slots: readonly Slot[], people: number, professional?: string): OfferPick[] =>
  slots.map((s) => ({
    serviceId: service._id,
    startTime: s.startTime,
    resourceIds: s.resourceIds,
    ...(people > 1 ? { people } : {}),
    ...(s.partyPlacement ? { placement: s.partyPlacement } : {}),
    ...(professional ? { professional } : {}),
  }));

export async function openHandoff(
  ctx: MutationCtx,
  access: Extract<SchedAiAccess, { ok: true }>,
  conversationId: Id<"conversations">,
  reason: string,
  summary: string
): Promise<boolean> {
  if (!access.lead) return false;
  await createHandoffCore(ctx, {
    leadId: access.lead._id,
    conversationId,
    fromMemberId: access.agent._id,
    reason,
    summary,
    suggestedActions: ["Conferir a agenda e responder o cliente sobre o horário"],
    origin: "ai_tool",
    onDuplicate: "skip",
  });
  return true;
}

/**
 * Teto de consultas por conversa (modelo que entra em laço): conta a busca e, estourado, repassa para humano (`null` = pode buscar).
 * A busca de remarcação (B3) divide o MESMO teto.
 */
export async function chargeFindCall(
  ctx: MutationCtx,
  access: Extract<SchedAiAccess, { ok: true }>,
  args: { organizationId: Id<"organizations">; conversationId: Id<"conversations"> },
  now: number
): Promise<SchedToolOutcome | null> {
  const state = await loadConversationState(ctx, args.conversationId);
  const prev = state?.findCalls;
  const windowStart = prev && now - prev.windowStart < FIND_WINDOW_MS ? prev.windowStart : now;
  const count = (windowStart === prev?.windowStart ? prev.count : 0) + 1;
  if (count > MAX_FIND_CALLS_PER_HOUR) {
    const handoff = await openHandoff(ctx, access, args.conversationId, "Muitas consultas de horário na conversa", "A IA consultou a agenda várias vezes sem fechar um horário. A equipe precisa assumir.");
    return outcome(
      toolError("limite_de_consultas", "Foram muitas consultas de horário nesta conversa. Diga ao cliente que a equipe vai ajudar com o horário; um repasse foi criado."),
      { handoff }
    );
  }
  await saveConversationState(ctx, {
    organizationId: args.organizationId,
    conversationId: args.conversationId,
    existing: state,
    // Busca ACEITA pelo atendente: a pergunta de quantas pessoas (se houve) foi respondida; sem a marca, a rede de grupo volta a olhar
    // desde a última oferta (um pedido de grupo em duas falas dentro das 6 h não passa sem `people`). Marca posta DEPOIS da última fala do
    // cliente fica: a pergunta ainda não foi respondida (recusa e busca no mesmo turno), e sem ela a resposta vaga reabria a pergunta.
    patch: {
      findCalls: { windowStart, count },
      ...(state?.groupAskedAt !== undefined && state.groupAskedAt < (access.conversation?.lastInboundAt ?? Infinity) ? { clearGroupAsked: true } : {}),
    },
    now,
  });
  return null;
}

export async function findAvailableTimesCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; agentMemberId: Id<"teamMembers">; conversationId: Id<"conversations">; argsJson: string; groupSize?: number }
): Promise<SchedToolOutcome> {
  const now = Date.now(); // a tool lê o relógio UMA vez
  const access = await loadSchedAiAccess(ctx, { ...args, need: "consult" });
  if (!access.ok) return accessError(access.reason);

  const capped = await chargeFindCall(ctx, access, args, now);
  if (capped) return capped;

  const parsed = parseFindArgs(args.argsJson);
  if (!parsed.ok) return outcome(toolError(parsed.error, parsed.proximo_passo));
  const searched = await runFindSearch(ctx, access, parsed.args, now, args.groupSize);
  if (searched.kind !== "slots") return outcome(searched.result);

  const fresh = await loadConversationState(ctx, args.conversationId);
  const issued = issueOffers(offersStateOf(fresh), picksOf(searched.service, searched.slots, searched.args.people, searched.named), now);
  await saveConversationState(ctx, {
    organizationId: args.organizationId,
    conversationId: args.conversationId,
    existing: fresh,
    patch: { offers: issued.state },
    now,
  });
  const lines = issued.issued.map((o) => formatOfferLine(o.code, o.startTime, now, searched.tz, o.professional, o.placement));
  return outcome(
    findSlotsResult({
      echo: searched.echo,
      period: searched.args.period,
      people: searched.args.people,
      lines,
      ...(searched.periodMissed ? { periodMissed: searched.periodMissed } : {}),
      ...(searched.missedReason ? { missedReason: searched.missedReason } : {}),
      ...(searched.noticeCut ? { noticeCut: true } : {}),
      noticeMin: searched.noticeMin,
      noticeLimit: noticeLimitLabel(now, searched.tz, searched.noticeMin),
      hasMore: searched.hasMore,
      total: searched.total,
      placement: issued.issued.some((o) => o.placement !== undefined),
      ...(searched.wanted ? { wanted: searched.wanted } : {}),
      ...(searched.professional ? { professional: searched.professional } : {}),
    }),
    { offeredTimes: issued.issued.map((o) => o.startTime), codes: issued.issued.map((o) => o.code), ...namedOf(issued.issued), ...groupOfferOf(issued.issued) }
  );
}

// ---------------------------------------------------------------------------
// bookOfferedTime
// ---------------------------------------------------------------------------

export const TAKEN_CODES = new Set([
  "CAPACITY_EXCEEDED",
  "RESOURCE_CLOSED",
  "OUTSIDE_HOURS",
  "RESOURCE_BLOCKED",
  "BUFFER_OVERLAP",
  "INTERNAL_EVENT_OVERLAP",
  "MIN_NOTICE",
  "MAX_ADVANCE",
  "OFF_GRID",
  "PAST_START",
]);
export const ALREADY_HAS_CODES = new Set(["MAX_ACTIVE_PER_CONTACT", "CLIENT_OVERLAP"]);
const ACTIVE_BOOKED = ["pending_approval", "scheduled", "confirmed", "checked_in", "completed"] as const;

/** Chave de idempotência da reserva: conversa + código da oferta (o código nunca é reaproveitado na conversa). */
export const offerIdempotencyKey = (conversationId: string, code: string) => `ai:${conversationId}:${code}`;

const OFFER_ERROR_TEXT = {
  desconhecida: toolError(
    "oferta_desconhecida",
    "Esse código não é de uma oferta desta conversa. Consulte os horários de novo com findAvailableTimes e só reserve o que o cliente escolher."
  ),
  expirada: toolError(
    "oferta_expirada",
    "A oferta venceu (vale 30 minutos). Consulte os horários de novo, ofereça e peça a confirmação do cliente."
  ),
  sem_resposta_do_cliente: toolError(
    "aguarde_resposta_do_cliente",
    "O cliente ainda não respondeu a esta oferta. Apresente os horários, espere a escolha dele e só então reserve (em outra rodada)."
  ),
} as const;

export async function bookOfferedTimeCore(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    agentMemberId: Id<"teamMembers">;
    conversationId: Id<"conversations">;
    argsJson: string;
    /** `preview`: valida tudo e NÃO grava (rascunho do modo sugestão com a política `auto`). */
    mode: "commit" | "preview";
    /** O que a conversa diz sobre quantas pessoas vão (`partySignalOf`); ver `offerTooSmall`. */
    groupSaid?: PartySignal;
    /** O cliente respondeu só o turno (`periodOnlyAnswer`): com mais de um horário ofertado nele, a IA pergunta qual. */
    periodSaid?: "manha" | "tarde" | "noite";
    approvedBy?: Id<"teamMembers">;
    agentRunId?: string;
    /** Relógio do chamador (a aprovação do rascunho lê UMA vez e passa adiante). */
    now?: number;
  }
): Promise<SchedToolOutcome> {
  const now = args.now ?? Date.now();
  const access = await loadSchedAiAccess(ctx, { ...args, need: "book" });
  if (!access.ok) return accessError(access.reason);
  const conversation = access.conversation!;
  const contact = access.contact!;

  const parsed = parseBookArgs(args.argsJson);
  if (!parsed.ok) return outcome(toolError(parsed.error, parsed.proximo_passo));
  const code = parsed.offer;

  // Retry da mesma reserva (o commit da resposta abortou e o turno rodou de novo): devolve o MESMO agendamento.
  const key = offerIdempotencyKey(args.conversationId, code);
  const existing = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_idempotency", (q) => q.eq("organizationId", args.organizationId).eq("idempotencyKey", key))
    .first();
  if (existing && existing.conversationId === args.conversationId && (ACTIVE_BOOKED as readonly string[]).includes(existing.status) && !isExpiredProposalRow(existing)) {
    const slotText = formatSlotText(existing.startTime, now, access.tz);
    const kind = existing.status === "pending_approval" ? "pending" : "scheduled";
    return outcome(bookedResult(kind, slotText, true, { deposit: access.settings.deposit ? depositNoteOf(existing, now) : undefined }), { booked: kind, bookedStartTime: existing.startTime, offeredTimes: [existing.startTime] });
  }

  const state = await loadConversationState(ctx, args.conversationId);
  const offers = offersStateOf(state);
  const resolved = resolveOffer(offers, code, now, conversation.lastInboundAt);
  if (!resolved.ok) {
    // Retry de um GRUPO já reservado: a oferta foi consumida e o 1º agendamento do grupo guarda a chave com o sufixo `#0` da porta.
    if (resolved.error === "desconhecida") {
      const party = await ctx.db
        .query("schedAppointments")
        .withIndex("by_organization_and_idempotency", (q) => q.eq("organizationId", args.organizationId).eq("idempotencyKey", `${key}#0`))
        .first();
      if (party && party.conversationId === args.conversationId && (ACTIVE_BOOKED as readonly string[]).includes(party.status) && !isExpiredProposalRow(party)) {
        const kind = party.status === "pending_approval" ? "pending" : "scheduled";
        return outcome(bookedResult(kind, formatSlotText(party.startTime, now, access.tz), true, { deposit: access.settings.deposit ? depositNoteOf(party, now) : undefined }), { booked: kind, bookedStartTime: party.startTime, offeredTimes: [party.startTime] });
      }
    }
    return outcome(OFFER_ERROR_TEXT[resolved.error]);
  }
  const offer = resolved.offer;
  // B3: oferta de REMARCAÇÃO não marca horário novo (e a de marcação não troca horário: ver `rescheduleToOfferedTimeCore`).
  if (offer.rescheduleOfId) {
    return outcome(toolError("oferta_de_remarcacao", "Este código é de uma TROCA de horário: use rescheduleToOfferedTime com ele (ou, para marcar um horário novo, consulte com findAvailableTimes)."));
  }

  const people = offer.people ?? 1;
  // Rascunho aprovado por uma pessoa: isto já foi conferido na prévia, com a conversa na mão (a aprovação não a relê).
  const tooSmall =
    args.approvedBy === undefined
      ? offerTooSmall({ people, said: parsed.newPeople, party: args.groupSaid, coupleUnit: coupleUnitOf(access, offer.serviceId) })
      : null;
  if (tooSmall) {
    // Marca a pergunta: no próximo turno a resposta do cliente vale mesmo que a IA pergunte com outras palavras (a recusa não vira laço).
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { groupAskedAt: now }, now });
    return outcome(tooSmall);
  }
  const ambiguous = args.approvedBy === undefined ? ambiguousPeriod(offer, currentOffers(offers, now), args.periodSaid, now, access.tz) : null;
  if (ambiguous) return outcome(ambiguous);
  // Prazo do sinal (`schedSettings.deposit`): só pessoa nova paga. O servidor decide quem é novo; a IA só repassa o que o cliente disse.
  const sinal = access.settings.deposit;
  let deposit: NonNullable<Parameters<typeof bookAppointmentCore>[1]["deposit"]> | undefined;
  if (sinal) {
    const who = newPeopleOf({ people, said: parsed.newPeople, house: await isHouseClient(ctx, contact), trustClientWord: sinal.trustClientWord && contact.houseClientDeniedAt === undefined });
    if (who.ask) return outcome(askIfCameBefore(people));
    if (who.markHouse && args.mode === "commit") await setHouseClientCore(ctx, { contact, house: true, source: "ai", actor: access.agent, now });
    if (who.newPeople > 0) {
      const receipt = await findDepositReceipt(ctx, args.conversationId, now - DEPOSIT_RECEIPT_LOOKBACK_MS) ?? (await receiptFromWithdrawn(ctx, args.organizationId, contact._id, now));
      deposit = {
        newPeople: who.newPeople,
        holdMs: sinal.holdMin * MINUTE_MS,
        ...(sinal.remindMin !== undefined ? { remindMs: sinal.remindMin * MINUTE_MS } : {}),
        ...(receipt ? { receipt } : {}),
      };
    }
  }
  const auditMetadata = {
    conversationId: args.conversationId,
    offer: code,
    ...(people > 1 ? { people } : {}),
    ...(args.agentRunId ? { agentRunId: args.agentRunId } : {}),
    ...(args.approvedBy ? { approvedBy: args.approvedBy } : {}),
  };
  const book = {
    organizationId: args.organizationId,
    actor: { type: "ai" as const, member: access.agent, conversationId: args.conversationId },
    origin: "ai" as const,
    serviceId: offer.serviceId as Id<"schedServices">,
    variantKey: offer.variantKey,
    startTime: offer.startTime,
    contactId: contact._id,
    leadId: access.lead?._id,
    conversationId: args.conversationId,
    resourceIds: offer.resourceIds as Id<"schedResources">[],
    idempotencyKey: key,
    auditMetadata,
    // Rascunho aprovado por uma pessoa (modo sugestão): não é "a IA marcou sozinha" (teto e aviso ficam de fora).
    humanApproved: args.approvedBy !== undefined,
    ...(deposit ? { deposit } : {}),
    now,
  };

  // Grupo (2–4 pessoas): o tamanho vem da OFERTA (o servidor o guardou na busca; a IA não o informa na escrita). A porta de grupo
  // (`bookPartyCore`) aloca uma pessoa por vez, tudo ou nada, com a mesma checagem de capacidade; o grupo da IA SEMPRE fica
  // aguardando a equipe (nunca `scheduled`), e os acompanhantes entram com nome genérico (a IA não tem o nome de terceiros).
  let result: BookResult | { ok: true; party: true; duplicate: boolean; appointmentId: Id<"schedAppointments"> } | BookFailure;
  if (people > 1 && args.mode === "commit") {
    const party = await bookPartyCore(ctx, {
      ...book,
      initialStatus: "pending_approval",
      requireTogether: offer.placement === "together",
      companions: Array.from({ length: people - 1 }, (_, i) => ({ guestName: `Acompanhante ${i + 1}` })),
    });
    result = party.ok ? { ok: true, party: true, duplicate: party.duplicate, appointmentId: party.appointmentIds[0] } : party;
  } else {
    result = await bookAppointmentCore(ctx, {
      ...book,
      mode: args.mode,
      // Só `auto` com aceite pede `scheduled`; a porta ainda recusa (vira pending) em primeira visita ou com aviso. Grupo: sempre a equipe.
      initialStatus: people === 1 && access.bookPolicy === "auto" ? "scheduled" : "pending_approval",
      // Reserva = o plano da OFERTA, sem trocar PROFISSIONAL em silêncio: oferta com profissional NOMEADO fixa o plano inteiro (tomado = "horário
      // tomado" com alternativas); oferta sem nome fixa só as PESSOAS do plano e deixa sala/equipamento equivalente trocar (regra existente da porta).
      // Grupo só marca a pessoa principal na prévia.
      ...pinOf(people, offer, access.resources),
    });
  }

  if (result.ok) {
    const professionalLabel = offer.professional;
    if ("preview" in result) {
      const slotText = formatSlotText(offer.startTime, now, access.tz);
      const note = deposit && sinal ? { newPeople: deposit.newPeople, minutes: sinal.holdMin, receipt: deposit.receipt !== undefined } : undefined;
      return outcome(proposedResult(slotText, { people, professional: professionalLabel, placement: offer.placement, deposit: note }), { slotText, offeredTimes: [offer.startTime], ...namedOf([{ startTime: offer.startTime, professional: professionalLabel }]) });
    }
    const slotText = formatSlotText(offer.startTime, now, access.tz);
    const kind = "party" in result || result.status === "pending_approval" ? "pending" : "scheduled";
    await saveConversationState(ctx, {
      organizationId: args.organizationId,
      conversationId: args.conversationId,
      existing: state,
      // Reserva fechada: o contador de "horário tomado" recomeça (o repasse é para quem perdeu 2 horários SEGUIDOS).
      patch: { offers: consumeOffer(offers, code), slotTakenCount: 0, clearGroupAsked: true },
      now,
    });
    const row = await ctx.db.get(result.appointmentId);
    return outcome(bookedResult(kind, slotText, result.duplicate, { people, professional: professionalLabel, placement: offer.placement, deposit: row ? depositNoteOf(row, now) : undefined }), {
      booked: kind,
      bookedStartTime: offer.startTime,
      offeredTimes: [offer.startTime],
      ...namedOf([{ startTime: offer.startTime, professional: professionalLabel }]),
    });
  }

  const codes = new Set(result.violations.map((x) => x.code as string));
  if (codes.has("AI_DAILY_LIMIT")) {
    const handoff = await openHandoff(ctx, access, args.conversationId, "Limite diário de marcações da IA", "A IA atingiu o limite diário de marcações para este cliente. A equipe precisa conferir.");
    return outcome(
      toolError("precisa_de_pessoa", "O limite de marcações da IA para este cliente hoje foi atingido: um repasse foi criado. Diga ao cliente que a equipe confirma."),
      { handoff }
    );
  }
  if ([...codes].some((c) => ALREADY_HAS_CODES.has(c))) {
    const upcoming = await loadUpcomingOfContact(ctx, { organizationId: args.organizationId, contactId: contact._id, now, tz: access.tz });
    const list = upcoming.map((u) => `${u.label} (${u.serviceName})`).join("; ");
    return outcome(
      toolError(
        "ja_tem_marcado",
        `Este cliente já tem horário${list ? `: ${list}` : " ativo nesse período"}. Não reserve outro; se ele quer trocar, chame requestHandoff para a equipe remarcar.`
      ),
      { offeredTimes: upcoming.map((u) => u.startTime) }
    );
  }
  if ([...codes].some((c) => TAKEN_CODES.has(c))) {
    return await slotTaken(ctx, { access, args, state, offers, code, offer, alternatives: result.alternatives, now });
  }
  const handoff = await openHandoff(ctx, access, args.conversationId, "Reserva de horário não concluída", "A IA não conseguiu registrar o horário escolhido pelo cliente. A equipe precisa conferir.");
  return outcome(
    toolError("precisa_de_pessoa", "Não foi possível registrar este horário: um repasse foi criado. Diga ao cliente que a equipe confirma."),
    { handoff }
  );
}

/** Serviço de casal em que uma vaga já são as duas pessoas (nenhum recurso do requisito recebe dois atendimentos ao mesmo tempo). */
export function coupleUnitOf(access: Extract<SchedAiAccess, { ok: true }>, serviceId: string): boolean {
  const service = access.services.find((x) => x._id === serviceId);
  if (!service) return false;
  const groupRoom = service.requirements.some(
    (r) =>
      r.exclusive !== true &&
      access.resources.some(
        (x) => (r.resourceIds?.length ? r.resourceIds.includes(x._id) : x.kind === r.kind && (r.tag === undefined || (x.tags ?? []).includes(r.tag))) && x.capacity >= 2 * (r.units ?? 1)
      )
  );
  return isCoupleUnit(service, groupRoom);
}

/** O sinal do agendamento REAL (o retry devolve os minutos que faltam, não o prazo inteiro). */
function depositNoteOf(a: Doc<"schedAppointments">, now: number): DepositNote | undefined {
  if (!a.deposit || a.status !== "pending_approval" || (a.deposit.receiptAt === undefined && !isDepositOpen(a))) return undefined;
  return { newPeople: a.deposit.newPeople, minutes: Math.max(0, Math.ceil((a.deposit.dueAt - now) / MINUTE_MS)), receipt: a.deposit.receiptAt !== undefined };
}

/** `horario_tomado`: invalida as ofertas antigas, reemite até 2 das alternativas e conta (no 2º, repasse). */
async function slotTaken(
  ctx: MutationCtx,
  input: {
    access: Extract<SchedAiAccess, { ok: true }>;
    args: { organizationId: Id<"organizations">; conversationId: Id<"conversations"> };
    state: Doc<"schedConversationState"> | null;
    offers: ReturnType<typeof offersStateOf>;
    code: string;
    offer: OfferRecord;
    alternatives: Alternative[];
    now: number;
  }
): Promise<SchedToolOutcome> {
  const { access, args, offer, now } = input;
  // Grupo: as alternativas da porta são de UMA pessoa; para o grupo a IA consulta de novo (`findAvailableTimes` com people).
  const group = (offer.people ?? 1) > 1;
  const picks: OfferPick[] = group ? [] : input.alternatives.slice(0, 2).map((s) => ({ serviceId: offer.serviceId, variantKey: offer.variantKey, startTime: s.startTime, resourceIds: s.resourceIds }));
  const cleared = invalidateOffers(input.offers);
  const next = picks.length > 0 ? issueOffers(cleared, picks, now) : { state: cleared, issued: [] as OfferRecord[] };
  const takenCount = (input.state?.slotTakenCount ?? 0) + 1;
  await saveConversationState(ctx, {
    organizationId: args.organizationId,
    conversationId: args.conversationId,
    existing: input.state,
    patch: { offers: next.state, slotTakenCount: takenCount },
    now,
  });
  const lines = next.issued.map((o) => formatOfferLine(o.code, o.startTime, now, access.tz));
  if (takenCount >= 2) {
    const handoff = await openHandoff(ctx, access, args.conversationId, "Horário tomado duas vezes na conversa", "Dois horários escolhidos pelo cliente foram tomados antes da reserva. A equipe precisa assumir.");
    return outcome(
      toolError("horario_tomado", "Esse horário acabou de ser ocupado, e já foi a segunda vez nesta conversa: um repasse foi criado. Diga ao cliente que a equipe vai ajudar a escolher o horário."),
      { handoff }
    );
  }
  const alt =
    lines.length > 0
      ? `Alternativas livres (os códigos antigos deixaram de valer):\n${lines.join("\n")}`
      : group
        ? `Não há alternativa livre para o grupo de ${offer.people} pessoas neste horário.`
        : "Não há alternativas livres no mesmo dia.";
  return outcome(
    {
      status: "erro",
      error: "horario_tomado",
      resultado: alt,
      proximo_passo:
        lines.length > 0
          ? `Diga que esse horário acabou de ser ocupado, ofereça as alternativas (sem o código) e espere o cliente escolher; só então reserve.${offer.professional ? ` Estas alternativas NÃO são com ${offer.professional}: diga que a equipe confirma quem atende.` : ""}`
          : group
            ? `Diga que esse horário acabou de ser ocupado e consulte de novo com findAvailableTimes (o mesmo dia ou outro) com o MESMO people: ${offer.people}. O cliente já disse quantas pessoas são: NÃO pergunte de novo; mostre as opções novas.`
            : "Diga que esse horário acabou de ser ocupado e consulte outra data com findAvailableTimes.",
    },
    { offeredTimes: next.issued.map((o) => o.startTime), codes: next.issued.map((o) => o.code), ...groupOfferOf(next.issued) }
  );
}

// ---------------------------------------------------------------------------
// Validators de retorno das internas (o convex-test não valida `returns`: ver os testes)
// ---------------------------------------------------------------------------

export const unavailableReasonValidator = v.union(...UNAVAILABLE_REASONS.map((r) => v.literal(r)));

export const professionalNoteValidator = v.union(
  v.object({ kind: v.literal("filtered"), name: v.string() }),
  v.object({ kind: v.literal("not_found") }),
  v.object({ kind: v.literal("ambiguous") }),
  v.object({ kind: v.literal("not_available"), name: v.string() }),
  v.object({ kind: v.literal("not_for_service"), name: v.string() }),
  v.object({ kind: v.literal("ignored_group"), name: v.optional(v.string()) })
);
export const toolTextValidator = v.object({
  status: v.string(),
  resultado: v.optional(v.string()),
  error: v.optional(v.string()),
  proximo_passo: v.optional(v.string()),
  ha_mais: v.optional(v.union(v.literal("sim"), v.literal("nao"))),
});
export const schedToolOutcomeValidator = v.object({
  result: toolTextValidator,
  control: v.object({
    offeredTimes: v.array(v.number()),
    booked: v.optional(v.union(v.literal("pending"), v.literal("scheduled"))),
    bookedStartTime: v.optional(v.number()),
    handoff: v.boolean(),
    slotText: v.optional(v.string()),
    named: v.optional(v.array(v.object({ startTime: v.number(), professional: v.string() }))),
    codes: v.optional(v.array(v.string())),
    change: v.optional(
      v.object({
        kind: v.union(v.literal("rescheduled"), v.literal("proposed"), v.literal("cancelled"), v.literal("withdrawn")),
        from: v.number(),
        to: v.optional(v.number()),
      })
    ),
    cancelPrompt: v.optional(v.object({ code: v.string(), text: v.string() })),
    presenceAsk: v.optional(v.object({ appointmentId: v.string(), startTime: v.number(), text: v.string() })),
    groupOffer: v.optional(v.object({ people: v.number(), times: v.array(v.number()) })),
  }),
});
const changeBlockValidator = v.union(
  v.literal("politica"),
  v.literal("prazo"),
  v.literal("grupo"),
  v.literal("pedido_pendente"),
  v.literal("troca_pendente"),
  v.literal("conflito"),
  v.literal("servico"),
  v.literal("ja_comecou"),
  v.literal("outro_cadastro"),
  v.literal("limite_diario")
);
const changeVerdictValidator = v.union(
  v.object({ ok: v.literal(true), kind: v.optional(v.union(v.literal("cancel"), v.literal("withdraw"))) }),
  v.object({ ok: v.literal(false), why: changeBlockValidator, noticeHours: v.optional(v.number()) })
);
const changePolicyValidator = v.object({
  reschedule: v.union(v.literal("off"), v.literal("propose"), v.literal("auto")),
  cancel: v.boolean(),
  withdraw: v.boolean(),
  cancelMinNoticeHours: v.number(),
});

export const schedContextValidator = v.union(
  v.null(),
  v.object({
    tools: v.object({ find: v.boolean(), book: v.boolean(), change: v.optional(changePolicyValidator) }),
    book: v.union(v.literal("propose"), v.literal("auto")),
    services: v.array(v.object({ name: v.string(), durationMin: v.number(), priceLabel: v.optional(v.string()) })),
    moreServices: v.boolean(),
    upcoming: v.array(
      v.object({
        ref: v.string(),
        label: v.string(),
        startTime: v.number(),
        serviceName: v.string(),
        status: v.union(v.literal("pending_approval"), v.literal("scheduled"), v.literal("confirmed")),
        resourceNames: v.optional(v.array(v.string())),
        rescheduleOf: v.optional(v.string()),
        pendingChangeTo: v.optional(v.string()),
        rescheduledFrom: v.optional(v.number()),
        proposedFrom: v.optional(v.number()),
        deposit: v.optional(v.object({ due: v.string(), receipt: v.boolean() })),
        change: v.optional(v.object({ reschedule: changeVerdictValidator, cancel: changeVerdictValidator })),
      })
    ),
    decided: v.array(
      v.object({
        ref: v.string(),
        label: v.string(),
        startTime: v.number(),
        serviceName: v.string(),
        kind: v.union(v.literal("declined"), v.literal("expired"), v.literal("cancelled")),
        byClient: v.optional(v.boolean()),
        noReceipt: v.optional(v.object({ late: v.boolean() })),
      })
    ),
    offers: v.array(v.object({ code: v.string(), label: v.string(), startTime: v.number(), professional: v.optional(v.string()), placement: v.optional(v.union(v.literal("together"), v.literal("split"))), rescheduleOf: v.optional(v.string()) })),
    timezone: v.string(),
    guardNames: v.array(v.string()),
    handoffPending: v.boolean(),
    offerCodes: v.array(v.string()),
    claimJudge: v.boolean(),
    noBookingOnFile: v.optional(v.boolean()),
    groupAskedAt: v.optional(v.number()),
    pendingCancel: v.optional(v.object({ code: v.string(), label: v.string(), kind: v.union(v.literal("cancel"), v.literal("withdraw")) })),
    presenceConfirm: v.optional(v.boolean()),
    presenceAsk: v.optional(v.boolean()),
    deposit: v.optional(v.object({ trust: v.boolean(), house: v.boolean(), minutes: v.number() })),
  })
);
