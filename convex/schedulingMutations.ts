import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { isMembershipRevoked, requirePermission } from "./lib/auth";
import { slotValidator } from "./lib/schedViews";
import { assertModule } from "./lib/orgModules";
import { completeLegacyPermissions, hasPermission, resolvePermissions, type Permissions, type Role } from "./lib/permissions";
import { permissionsValidator } from "./schema";
import { canSeeContactId, canSeeConversationId, canSeeLeadId, loadMemberScope } from "./lib/memberScopeDb";
import { memberSeesAppointment } from "./lib/schedRead";
import {
  type BookFailure,
  type BookResult,
  bookAppointmentCore,
  bookPartyCore,
  cancelAppointmentCore,
  changeResourceCore,
  depositPaidOf,
  linkAppointmentContactCore,
  rescheduleAppointmentCore,
  type SchedActor,
  setAppointmentStatusCore,
  setDepositPaidCore,
  throwSchedRules,
  undoAppointmentStatusCore,
  undoBookingCore,
} from "./lib/schedBookingOps";
import { unambiguousContactByName } from "./lib/schedContactLink";
import { isActiveStatus } from "./lib/schedStatus";
import { applyCustomerNoticeChoice } from "./lib/schedCustomerNoticeOps";
import { agentBookCore, agentCancelCore, agentRescheduleCore } from "./lib/schedAgentRestOps";

/**
 * Agenda v2 (A3b): mutations de reserva. Finas: validam permissão, módulo e que todo id é da MESMA
 * org, e chamam os cores de `lib/schedBookingOps.ts` (a porta única; ver o cabeçalho de lá).
 *
 * - Erros de regra: `ConvexError({ code: "sched_rules", violations, alternatives })`.
 * - Toda mutation lê o relógio UMA vez e o passa adiante (`now`).
 * - `organizationId` entra também nas mutations "por id" (divergência do §3.1 do plano): a org do
 *   documento é conferida contra ela e "não existe" e "é de outra org" dão a mesma resposta.
 * - As `internal*` (tools de IA, REST, mensagem do humano) recebem o ATOR explícito e chamam os
 *   mesmos cores; quem chama já autenticou (RBAC do REST, política da IA).
 */

// ---------------------------------------------------------------------------
// Validators (exportados: o teste compara as chaves devolvidas com eles)
// ---------------------------------------------------------------------------

const violationV = v.object({
  code: v.string(),
  severity: v.union(v.literal("block"), v.literal("warn")),
  message: v.string(),
  detail: v.optional(v.record(v.string(), v.any())),
});
/** `alternatives` no formato ÚNICO `Slot` da busca (`lib/schedViews`), sanitizado pela audiência do ator. */
const alternativeV = slotValidator;
const planItemV = v.object({
  role: v.string(),
  resourceId: v.id("schedResources"),
  units: v.number(),
  resourceName: v.optional(v.string()),
});

/** Resultado achatado de reservar/remarcar/trocar recurso (prévia e internas). */
export const bookResultValidator = v.object({
  ok: v.boolean(),
  preview: v.boolean(),
  appointmentId: v.optional(v.id("schedAppointments")),
  status: v.optional(v.string()),
  created: v.boolean(),
  duplicate: v.boolean(),
  inConflict: v.boolean(),
  plan: v.array(planItemV),
  warnings: v.array(violationV),
  violations: v.array(violationV),
  alternatives: v.array(alternativeV),
  duplicateOf: v.optional(v.id("schedAppointments")),
});
export const bookReturnValidator = v.object({
  appointmentIds: v.array(v.id("schedAppointments")),
  created: v.boolean(),
  duplicate: v.boolean(),
  inConflict: v.boolean(),
  warnings: v.array(violationV),
});
export const rescheduleReturnValidator = v.object({ appointmentId: v.id("schedAppointments") });
export const undoReturnValidator = v.object({ restoredTo: v.string() });
export const undoResultValidator = v.object({
  ok: v.boolean(),
  restoredTo: v.optional(v.string()),
  violations: v.array(violationV),
  alternatives: v.array(alternativeV),
});
export const cancelResultValidator = v.object({ lateCancel: v.boolean() });

const statusTargetV = v.union(
  v.literal("scheduled"),
  v.literal("confirmed"),
  v.literal("checked_in"),
  v.literal("completed"),
  v.literal("no_show")
);
const originV = v.union(
  v.literal("staff"),
  v.literal("ai"),
  v.literal("public"),
  v.literal("api"),
  v.literal("human_message"),
  v.literal("waitlist"),
  v.literal("import")
);
const actorArgV = v.union(
  v.object({
    type: v.literal("human"),
    memberId: v.id("teamMembers"),
    via: v.optional(v.union(v.literal("app"), v.literal("copilot"), v.literal("telegram"), v.literal("rest"), v.literal("mcp"))),
    /**
     * REST/MCP: permissões da CHAVE (já completas), que vencem as do membro (mesmo modelo de `calendar/events` e das leituras
     * em `schedulingRest.ts`). Ausente = as do membro. Sempre passa por `completeLegacyPermissions`.
     */
    permissions: v.optional(permissionsValidator),
  }),
  v.object({ type: v.literal("ai"), memberId: v.id("teamMembers"), conversationId: v.id("conversations") }),
  v.object({ type: v.literal("system"), via: v.union(v.literal("human_message"), v.literal("public_link"), v.literal("job")) })
);

const bookFields = {
  organizationId: v.id("organizations"),
  serviceId: v.id("schedServices"),
  variantKey: v.optional(v.string()),
  startTime: v.number(),
  contactId: v.optional(v.id("contacts")),
  leadId: v.optional(v.id("leads")),
  conversationId: v.optional(v.id("conversations")),
  resourceIds: v.optional(v.array(v.id("schedResources"))),
  allowResourceFallback: v.optional(v.boolean()),
  force: v.optional(v.array(v.string())),
  notes: v.optional(v.string()),
  idempotencyKey: v.optional(v.string()),
};
/** Só nas públicas: quem marca é uma pessoa na tela. `guestName` = nome de quem não tem contato (em grupo, o da pessoa principal). */
const staffBookFields = {
  ...bookFields,
  guestName: v.optional(v.string()),
  /** Sinal pago (centavos), registrado junto com a marcação. */
  depositPaidCents: v.optional(v.number()),
  /** Sem contato, lead nem conversa: liga ao contato se o nome completo for inequívoco (`lib/schedContactLink.ts`). */
  linkByName: v.optional(v.boolean()),
};
/** "Marcar de novo": o agendamento de origem (herda a conversa dele quando `conversationId` não vem; ver `inheritedConversation`). */
const fromAppointmentArg = v.optional(v.id("schedAppointments"));
const companionV = v.object({ guestName: v.string(), resourceIds: v.optional(v.array(v.id("schedResources"))) });

/**
 * Item 8: "Não avisar desta vez". Ausente = segue a configuração da org (o ato da equipe já enfileirou o aviso nos efeitos);
 * `false` = o aviso que ESTE ato enfileirou é marcado `skipped_by_actor` na mesma transação. `true` não força nada.
 */
const notifyCustomerArg = v.optional(v.boolean());

// ---------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------

/** Item 8: aplica `notifyCustomer` aos avisos que o ato desta transação enfileirou (REST/MCP só avisam com `true`). */
async function applyNotifyChoice(ctx: MutationCtx, via: string | undefined, now: number, notifyCustomer: boolean | undefined): Promise<void> {
  await applyCustomerNoticeChoice(ctx, { notifyCustomer, via, now });
}
type ActorArg = { type: "human"; via?: string } | { type: "ai" } | { type: "system" };
const viaOfActorArg = (a: ActorArg): string | undefined => (a.type === "human" ? a.via : undefined);

function throwRules(failure: BookFailure): never {
  throwSchedRules(failure.violations, failure.alternatives);
}

/** Todo id de entrada é da org (inexistente e de outra org dão a MESMA mensagem). */
async function assertEntitiesInOrg(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  ids: {
    serviceId?: Id<"schedServices">;
    contactId?: Id<"contacts">;
    leadId?: Id<"leads">;
    conversationId?: Id<"conversations">;
    resourceIds?: Id<"schedResources">[];
  }
): Promise<void> {
  const same = (doc: { organizationId: Id<"organizations"> } | null) => doc !== null && doc.organizationId === organizationId;
  if (ids.serviceId && !same(await ctx.db.get(ids.serviceId))) throw new ConvexError("Serviço não encontrado");
  if (ids.contactId && !same(await ctx.db.get(ids.contactId))) throw new ConvexError("Contato não encontrado");
  if (ids.leadId && !same(await ctx.db.get(ids.leadId))) throw new ConvexError("Lead não encontrado");
  if (ids.conversationId && !same(await ctx.db.get(ids.conversationId))) throw new ConvexError("Conversa não encontrada");
  for (const id of ids.resourceIds ?? []) {
    if (!same(await ctx.db.get(id))) throw new ConvexError("Recurso não encontrado");
  }
}

async function loadAppointmentInOrg(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  appointmentId: Id<"schedAppointments">
): Promise<Doc<"schedAppointments">> {
  const a = await ctx.db.get(appointmentId);
  if (!a || a.organizationId !== organizationId) throw new ConvexError("Agendamento não encontrado");
  return a;
}

/**
 * Carteira por responsável (só as mutations PÚBLICAS; as `internal*` não mudam): o membro restrito só
 * age sobre agendamento que ele vê (próprio ou de lead/conversa/contato da carteira). Invisível = a
 * MESMA resposta de inexistente/de outra org.
 */
async function loadVisibleAppointment(
  ctx: MutationCtx,
  member: Doc<"teamMembers">,
  organizationId: Id<"organizations">,
  appointmentId: Id<"schedAppointments">
): Promise<Doc<"schedAppointments">> {
  const a = await loadAppointmentInOrg(ctx, organizationId, appointmentId);
  if (!(await memberSeesAppointment(ctx, member, a))) throw new ConvexError("Agendamento não encontrado");
  return a;
}

/** Carteira: marcar para lead/contato/conversa exige vê-los (mesmas mensagens de `assertEntitiesInOrg`). */
async function assertEntitiesInScope(
  ctx: MutationCtx,
  member: Doc<"teamMembers">,
  ids: { contactId?: Id<"contacts">; leadId?: Id<"leads">; conversationId?: Id<"conversations"> }
): Promise<void> {
  const scope = await loadMemberScope(ctx, member);
  if (scope.all) return;
  if (ids.contactId && !(await canSeeContactId(ctx, scope, ids.contactId))) throw new ConvexError("Contato não encontrado");
  if (ids.leadId && !(await canSeeLeadId(ctx, scope, ids.leadId))) throw new ConvexError("Lead não encontrado");
  if (ids.conversationId && !(await canSeeConversationId(ctx, scope, ids.conversationId))) throw new ConvexError("Conversa não encontrada");
}

function humanMember(actor: SchedActor): Doc<"teamMembers"> {
  if (actor.type !== "human") throw new ConvexError("Ator inesperado.");
  return actor.member;
}

/** Entrada comum das mutations públicas: permissão primeiro, depois o módulo, depois o relógio. */
async function enter(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<{ actor: SchedActor; now: number }> {
  const member = await requirePermission(ctx, organizationId, "agenda", "edit");
  await assertModule(ctx, organizationId, "scheduling");
  return { actor: { type: "human", member, via: "app" }, now: Date.now() };
}

/** Ator das `internal*`: membro da org (humano com `agenda:edit`, IA da conversa) ou sistema. */
async function resolveActor(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  arg: typeof actorArgV.type
): Promise<SchedActor> {
  if (arg.type === "system") return { type: "system", via: arg.via };
  const member = await ctx.db.get(arg.memberId);
  if (!member || member.organizationId !== organizationId || isMembershipRevoked(member)) {
    throw new ConvexError("Responsável não encontrado nesta organização");
  }
  if (arg.type === "ai") {
    if (member.type !== "ai") throw new ConvexError("O ator de IA precisa ser um membro de IA.");
    const conv = await ctx.db.get(arg.conversationId);
    if (!conv || conv.organizationId !== organizationId) throw new ConvexError("Conversa não encontrada");
    return { type: "ai", member, conversationId: arg.conversationId };
  }
  if (member.type === "ai") throw new ConvexError("O ator humano precisa ser um membro humano.");
  const permissions =
    arg.permissions !== undefined
      ? (completeLegacyPermissions(arg.permissions) as Permissions)
      : resolvePermissions(member.role as Role, member.permissions as Permissions | undefined);
  if (!hasPermission(permissions, "agenda", "edit")) throw new Error("Permissão insuficiente");
  return { type: "human", member, via: arg.via };
}

/** Achata o resultado do núcleo no formato único de `bookResultValidator`. */
function flatten(result: BookResult): typeof bookResultValidator.type {
  const empty = { created: false, duplicate: false, inConflict: false, plan: [], warnings: [], violations: [], alternatives: [] };
  if (!result.ok) return { ...empty, ok: false, preview: false, violations: result.violations, alternatives: result.alternatives };
  if ("preview" in result) {
    return { ...empty, ok: true, preview: true, plan: result.plan, warnings: result.warnings, ...(result.duplicateOf ? { duplicateOf: result.duplicateOf } : {}) };
  }
  return {
    ...empty,
    ok: true,
    preview: false,
    appointmentId: result.appointmentId,
    status: result.status,
    created: result.created,
    duplicate: result.duplicate,
    inConflict: result.inConflict,
    warnings: result.warnings,
  };
}

function committed(result: BookResult): Extract<BookResult, { ok: true; appointmentId: Id<"schedAppointments"> }> {
  if (!result.ok) throwRules(result);
  if ("preview" in result) throw new ConvexError("Resposta inesperada da prévia.");
  return result;
}

type BookInput = {
  organizationId: Id<"organizations">;
  serviceId: Id<"schedServices">;
  variantKey?: string;
  startTime: number;
  contactId?: Id<"contacts">;
  leadId?: Id<"leads">;
  conversationId?: Id<"conversations">;
  resourceIds?: Id<"schedResources">[];
  allowResourceFallback?: boolean;
  force?: string[];
  notes?: string;
  idempotencyKey?: string;
  guestName?: string;
  depositPaidCents?: number;
  linkByName?: boolean;
  /** Só na prévia (`BookArgs.partySize`). */
  partySize?: number;
};

/**
 * "Marcar de novo" (acabamento do #258): quem não vê a conversa recebe o agendamento SEM `conversationId` e a tela não tem
 * o que devolver. Com `fromAppointmentId` (o agendamento de origem, carregado na org e na VISIBILIDADE de quem marca) e sem
 * `conversationId`, a marcação nova herda a conversa da origem, do MESMO contato. O id não volta na resposta.
 */
async function inheritedConversation(
  ctx: MutationCtx,
  member: Doc<"teamMembers">,
  args: { organizationId: Id<"organizations">; contactId?: Id<"contacts">; conversationId?: Id<"conversations">; fromAppointmentId?: Id<"schedAppointments"> }
): Promise<Id<"conversations"> | undefined> {
  if (args.conversationId !== undefined || args.fromAppointmentId === undefined) return undefined;
  const source = await loadVisibleAppointment(ctx, member, args.organizationId, args.fromAppointmentId);
  if (!source.conversationId || (args.contactId !== undefined && source.contactId !== args.contactId)) return undefined;
  const conversation = await ctx.db.get(source.conversationId);
  return conversation && conversation.organizationId === args.organizationId ? conversation._id : undefined;
}

/**
 * `inheritedConversation` para as `internal*` (REST/MCP): só o ator HUMANO marca "de novo" (a IA já marca na própria
 * conversa; o sistema não tem visibilidade para conferir a origem). Mesmas checagens do app, DEPOIS das de escopo.
 */
async function inheritedConversationForActor(
  ctx: MutationCtx,
  actor: SchedActor,
  args: { organizationId: Id<"organizations">; contactId?: Id<"contacts">; conversationId?: Id<"conversations">; fromAppointmentId?: Id<"schedAppointments"> }
): Promise<Id<"conversations"> | undefined> {
  if (args.fromAppointmentId === undefined) return undefined;
  if (actor.type !== "human") throw new ConvexError("fromAppointmentId só vale para ator humano.");
  return await inheritedConversation(ctx, actor.member, args);
}

async function bookAsStaff(
  ctx: MutationCtx,
  args: BookInput & { companions?: Array<{ guestName: string; resourceIds?: Id<"schedResources">[] }>; requireTogether?: boolean; fromAppointmentId?: Id<"schedAppointments"> },
  mode: "commit" | "preview"
): Promise<BookResult | Awaited<ReturnType<typeof bookPartyCore>>> {
  const { actor, now } = await enter(ctx, args.organizationId);
  const { companions, requireTogether, fromAppointmentId, depositPaidCents, linkByName, ...rest } = args;
  await assertEntitiesInOrg(ctx, args.organizationId, {
    ...rest,
    resourceIds: [...(args.resourceIds ?? []), ...(companions ?? []).flatMap((c) => c.resourceIds ?? [])],
  });
  await assertEntitiesInScope(ctx, humanMember(actor), rest);
  // Herdada da origem DEPOIS das checagens de escopo: quem marca vê o agendamento de origem, não precisa ver a conversa.
  const inherited = await inheritedConversation(ctx, humanMember(actor), { ...rest, fromAppointmentId });
  const depositPaid = depositPaidOf(depositPaidCents, humanMember(actor)._id, now);
  const nameOnly = rest.contactId === undefined && rest.leadId === undefined && rest.conversationId === undefined && !inherited;
  if (nameOnly && rest.guestName !== undefined && rest.guestName.trim() === "") throw new ConvexError("Informe o nome de quem vai ser atendido.");
  const linked = linkByName === true && nameOnly && mode === "commit" ? await unambiguousContactByName(ctx, args.organizationId, rest.guestName, await loadMemberScope(ctx, humanMember(actor))) : null;
  // Homônimo digitado só pelo nome, com o contato já marcado nessa hora: não é o mesmo pedido repetido. Fica sem ligação (a lista de conferência mostra).
  const busy = linked
    ? await ctx.db.query("schedAppointments").withIndex("by_contact_and_start", (q) => q.eq("contactId", linked._id).eq("startTime", rest.startTime)).take(20)
    : [];
  const contact = linked && !busy.some((x) => isActiveStatus(x.status)) ? linked : null;
  const base = { ...rest, ...(contact ? { contactId: contact._id } : {}), ...(depositPaid ? { depositPaid } : {}), ...(inherited ? { conversationId: inherited } : {}), actor, origin: "staff" as const, mode, now };
  if (companions && companions.length > 0) return bookPartyCore(ctx, { ...base, companions, requireTogether });
  return bookAppointmentCore(ctx, base);
}

// ---------------------------------------------------------------------------
// Mutations públicas (agenda:edit)
// ---------------------------------------------------------------------------

/**
 * Prévia de REMARCAÇÃO: o agendamento é carregado da org (mesma resposta para inexistente e de outra org), o serviço
 * informado tem de ser o dele e o contato/lead/conversa/variação são os DELE (como na remarcação real). Passa pelo
 * MESMO core (`rescheduleAppointmentCore`, `mode:"preview"`): antecedência de remarcação, proposta não remarcável,
 * status, ator e capacidade com as alocações do próprio agendamento ignoradas. Não grava nada.
 */
async function previewRescheduleAs(
  ctx: MutationCtx,
  actor: SchedActor,
  now: number,
  args: { organizationId: Id<"organizations">; appointmentId: Id<"schedAppointments">; serviceId: Id<"schedServices">; startTime: number; resourceIds?: Id<"schedResources">[]; allowResourceFallback?: boolean; force?: string[] }
): Promise<BookResult> {
  await assertEntitiesInOrg(ctx, args.organizationId, { serviceId: args.serviceId, resourceIds: args.resourceIds });
  const appointment = await loadAppointmentInOrg(ctx, args.organizationId, args.appointmentId);
  if (appointment.serviceId !== args.serviceId) throw new ConvexError("O serviço não é o do agendamento.");
  return rescheduleAppointmentCore(ctx, { appointment, actor, startTime: args.startTime, resourceIds: args.resourceIds, allowResourceFallback: args.allowResourceFallback, force: args.force, mode: "preview", now });
}

/**
 * Prévia: devolve plano, avisos, violações e alternativas SEM gravar nada. Com `rescheduleAppointmentId`,
 * simula a remarcação desse agendamento (ver `previewRescheduleAs`).
 */
export const previewBooking = mutation({
  args: {
    ...staffBookFields,
    rescheduleAppointmentId: v.optional(v.id("schedAppointments")),
    fromAppointmentId: fromAppointmentArg,
    /** Pessoas que virão juntas (1 a 4): a prévia segue sendo a da principal, mas as alternativas da recusa servem para todas. Ignorado ao remarcar. */
    partySize: v.optional(v.number()),
  },
  returns: bookResultValidator,
  handler: async (ctx, args) => {
    const { rescheduleAppointmentId, ...rest } = args;
    if (rescheduleAppointmentId) {
      const { actor, now } = await enter(ctx, args.organizationId);
      await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, rescheduleAppointmentId);
      return flatten(
        await previewRescheduleAs(ctx, actor, now, { organizationId: args.organizationId, appointmentId: rescheduleAppointmentId, serviceId: args.serviceId, startTime: args.startTime, resourceIds: args.resourceIds, allowResourceFallback: args.allowResourceFallback, force: args.force })
      );
    }
    const result = (await bookAsStaff(ctx, rest, "preview")) as BookResult;
    return flatten(result);
  },
});

export const bookAppointment = mutation({
  args: { ...staffBookFields, companions: v.optional(v.array(companionV)), /** O horário escolhido dizia "todos na mesma sala": recusa em vez de separar. */ requireTogether: v.optional(v.boolean()), fromAppointmentId: fromAppointmentArg },
  returns: bookReturnValidator,
  handler: async (ctx, args) => {
    const result = await bookAsStaff(ctx, args, "commit");
    if ("appointmentIds" in result) {
      return { appointmentIds: result.appointmentIds, created: !result.duplicate, duplicate: result.duplicate, inConflict: false, warnings: [] };
    }
    const one = committed(result);
    return { appointmentIds: [one.appointmentId], created: one.created, duplicate: one.duplicate, inConflict: one.inConflict, warnings: one.warnings };
  },
});

/** Registra, corrige ou tira (`null`) o sinal pago. */
export const setDepositPaid = mutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), cents: v.union(v.number(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    await setDepositPaidCore(ctx, { appointment, actor, cents: args.cents, now });
    return null;
  },
});

/** Liga (ou desliga, `null`) ao contato um horário marcado só pelo nome. `overlaps`: o contato já tem outro horário que se cruza. */
export const linkAppointmentContact = mutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), contactId: v.union(v.id("contacts"), v.null()) },
  returns: v.object({ overlaps: v.boolean() }),
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    const contactId = args.contactId ?? undefined;
    await assertEntitiesInOrg(ctx, args.organizationId, { contactId });
    await assertEntitiesInScope(ctx, humanMember(actor), { contactId });
    return await linkAppointmentContactCore(ctx, { appointment, contact: contactId ? await ctx.db.get(contactId) : null, actor, now });
  },
});

export const rescheduleAppointment = mutation({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    startTime: v.number(),
    resourceIds: v.optional(v.array(v.id("schedResources"))),
    /** `false` = o recurso pedido em `resourceIds` não é trocado por outro (ver `BookArgs.allowResourceFallback`). */
    allowResourceFallback: v.optional(v.boolean()),
    force: v.optional(v.array(v.string())),
    idempotencyKey: v.optional(v.string()),
    notifyCustomer: notifyCustomerArg,
  },
  returns: rescheduleReturnValidator,
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    await assertEntitiesInOrg(ctx, args.organizationId, { resourceIds: args.resourceIds });
    const result = committed(
      await rescheduleAppointmentCore(ctx, { appointment, actor, startTime: args.startTime, resourceIds: args.resourceIds, allowResourceFallback: args.allowResourceFallback, force: args.force, idempotencyKey: args.idempotencyKey, now })
    );
    await applyNotifyChoice(ctx, "app", now, args.notifyCustomer);
    return { appointmentId: result.appointmentId };
  },
});

export const cancelAppointment = mutation({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    reason: v.optional(v.string()),
    /** Quem cancelou de fato: a equipe (padrão) ou o cliente, avisando a equipe. */
    cancelledBy: v.optional(v.union(v.literal("staff"), v.literal("client"))),
    notifyCustomer: notifyCustomerArg,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    await cancelAppointmentCore(ctx, { appointment, actor, byClass: args.cancelledBy ?? "staff", reason: args.reason, now });
    await applyNotifyChoice(ctx, "app", now, args.notifyCustomer);
    return null;
  },
});

export const undoBookingReturnValidator = v.object({
  /** Agendamentos desfeitos (cancelados como `system`). */
  undoneIds: v.array(v.id("schedAppointments")),
  /** Agendamentos antigos restaurados (remarcação recém-feita desfeita). */
  restoredIds: v.array(v.id("schedAppointments")),
});

/**
 * Desfaz a marcação/remarcação recém-feita (toast "Desfazer"). Quem marcou ou `agenda: edit`; janela curta; tudo ou
 * nada para grupo; sem `appointment.cancelled`, sem cancelamento tardio (ver `undoBookingCore`).
 */
export const undoBooking = mutation({
  args: { organizationId: v.id("organizations"), appointmentIds: v.array(v.id("schedAppointments")) },
  returns: undoBookingReturnValidator,
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "agenda", "view_own");
    await assertModule(ctx, args.organizationId, "scheduling");
    // Carteira: todo id precisa ser visível ao membro (inexistente/de outra org segue a regra do core).
    for (const id of args.appointmentIds) {
      const a = await ctx.db.get(id);
      if (a && a.organizationId === args.organizationId && !(await memberSeesAppointment(ctx, member, a))) {
        throw new ConvexError("Agendamento não encontrado");
      }
    }
    return await undoBookingCore(ctx, { organizationId: args.organizationId, appointmentIds: args.appointmentIds, actor: { type: "human", member, via: "app" }, now: Date.now() });
  },
});

export const setAppointmentStatus = mutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), to: statusTargetV, notifyCustomer: notifyCustomerArg },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    await setAppointmentStatusCore(ctx, { appointment, actor, to: args.to, now });
    await applyNotifyChoice(ctx, "app", now, args.notifyCustomer);
    return null;
  },
});

export const undoAppointmentStatus = mutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments") },
  returns: undoReturnValidator,
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    const result = await undoAppointmentStatusCore(ctx, { appointment, actor, now });
    if (!result.ok) throwRules(result);
    return { restoredTo: result.restoredTo };
  },
});

/** "Trocar sala": mesmas regras de capacidade de reservar. */
export const reassignResources = mutation({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    resourceIds: v.array(v.id("schedResources")),
    force: v.optional(v.array(v.string())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, now } = await enter(ctx, args.organizationId);
    const appointment = await loadVisibleAppointment(ctx, humanMember(actor), args.organizationId, args.appointmentId);
    await assertEntitiesInOrg(ctx, args.organizationId, { resourceIds: args.resourceIds });
    committed(await changeResourceCore(ctx, { appointment, actor, resourceIds: args.resourceIds, force: args.force, now }));
    return null;
  },
});

// ---------------------------------------------------------------------------
// internal*: tools de IA, REST, mensagem do humano (ator explícito, sem RBAC de sessão)
// ---------------------------------------------------------------------------

async function enterInternal(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  actorArg: typeof actorArgV.type
): Promise<{ actor: SchedActor; now: number }> {
  await assertModule(ctx, organizationId, "scheduling");
  return { actor: await resolveActor(ctx, organizationId, actorArg), now: Date.now() };
}

export const internalBookAppointment = internalMutation({
  args: {
    ...bookFields,
    actor: actorArgV,
    origin: originV,
    mode: v.optional(v.union(v.literal("commit"), v.literal("preview"))),
    initialStatus: v.optional(v.union(v.literal("pending_approval"), v.literal("scheduled"))),
    conflictToQueue: v.optional(v.boolean()),
    rescheduleOfId: v.optional(v.id("schedAppointments")),
    sourceMessageId: v.optional(v.id("messages")),
    guestName: v.optional(v.string()),
    /** Só com `mode:"preview"`: simula a remarcação desse agendamento (a IA só enxerga o da própria conversa). */
    rescheduleAppointmentId: v.optional(v.id("schedAppointments")),
    /** "Marcar de novo" (REST/MCP, ator humano): o mesmo `fromAppointmentId` do `bookAppointment`/`previewBooking` do app. */
    fromAppointmentId: fromAppointmentArg,
  },
  returns: bookResultValidator,
  handler: async (ctx, args) => {
    const { actor: actorArg, rescheduleAppointmentId, fromAppointmentId, ...rest } = args;
    const { actor, now } = await enterInternal(ctx, args.organizationId, actorArg);
    // Carteira por responsável (REST/MCP, ator humano restrito): mesmas checagens do `bookAsStaff`.
    // IA, sistema, admin/gerente e módulo desligado: sem leitura nova.
    const scopedMember = actor.type === "system" ? null : actor.member;
    if (rescheduleAppointmentId) {
      if (args.mode !== "preview") throw new ConvexError("Para remarcar de fato, use internalRescheduleAppointment.");
      if (scopedMember) await loadVisibleAppointment(ctx, scopedMember, args.organizationId, rescheduleAppointmentId);
      return flatten(
        await previewRescheduleAs(ctx, actor, now, { organizationId: args.organizationId, appointmentId: rescheduleAppointmentId, serviceId: args.serviceId, startTime: args.startTime, resourceIds: args.resourceIds, allowResourceFallback: args.allowResourceFallback, force: args.force })
      );
    }
    await assertEntitiesInOrg(ctx, args.organizationId, rest);
    if (scopedMember) {
      await assertEntitiesInScope(ctx, scopedMember, rest);
      if (rest.rescheduleOfId) await loadVisibleAppointment(ctx, scopedMember, args.organizationId, rest.rescheduleOfId);
    }
    if (rest.rescheduleOfId) await loadAppointmentInOrg(ctx, args.organizationId, rest.rescheduleOfId);
    const inherited = await inheritedConversationForActor(ctx, actor, { ...rest, fromAppointmentId });
    const conversationId = rest.conversationId ?? inherited ?? (actor.type === "ai" ? actor.conversationId : undefined);
    if (actor.type === "ai" && conversationId !== actor.conversationId) throw new ConvexError("Conversa diferente da conversa do ator de IA.");
    return flatten(await bookAppointmentCore(ctx, { ...rest, conversationId, actor, now }));
  },
});

export const internalRescheduleAppointment = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    actor: actorArgV,
    startTime: v.number(),
    resourceIds: v.optional(v.array(v.id("schedResources"))),
    /** `false` = o recurso pedido (ou, sem `resourceIds`, o atual) nunca é trocado por outro (REST/MCP mandam `false` por padrão). */
    allowResourceFallback: v.optional(v.boolean()),
    force: v.optional(v.array(v.string())),
    idempotencyKey: v.optional(v.string()),
    notifyCustomer: notifyCustomerArg,
  },
  returns: bookResultValidator,
  handler: async (ctx, args) => {
    const { actor, now } = await enterInternal(ctx, args.organizationId, args.actor);
    const appointment = await loadAppointmentInOrg(ctx, args.organizationId, args.appointmentId);
    await assertEntitiesInOrg(ctx, args.organizationId, { resourceIds: args.resourceIds });
    const result = flatten(
      await rescheduleAppointmentCore(ctx, { appointment, actor, startTime: args.startTime, resourceIds: args.resourceIds, allowResourceFallback: args.allowResourceFallback, force: args.force, idempotencyKey: args.idempotencyKey, now })
    );
    await applyNotifyChoice(ctx, viaOfActorArg(args.actor), now, args.notifyCustomer);
    return result;
  },
});

export const internalCancelAppointment = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    actor: actorArgV,
    byClass: v.union(v.literal("staff"), v.literal("client"), v.literal("ai"), v.literal("system")),
    reason: v.optional(v.string()),
    /** Recusar proposta (REST `action: reject`): só vale se o agendamento está neste status; outro = recusa clara, nada gravado. */
    expectStatus: v.optional(v.literal("pending_approval")),
    notifyCustomer: notifyCustomerArg,
  },
  returns: cancelResultValidator,
  handler: async (ctx, args) => {
    const { actor, now } = await enterInternal(ctx, args.organizationId, args.actor);
    const appointment = await loadAppointmentInOrg(ctx, args.organizationId, args.appointmentId);
    if (args.expectStatus !== undefined && appointment.status !== args.expectStatus) {
      throw new ConvexError("Este agendamento não é uma proposta pendente; use cancelar.");
    }
    const result = await cancelAppointmentCore(ctx, { appointment, actor, byClass: args.byClass, reason: args.reason, now });
    await applyNotifyChoice(ctx, viaOfActorArg(args.actor), now, args.notifyCustomer);
    return result;
  },
});

export const internalSetAppointmentStatus = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), actor: actorArgV, to: statusTargetV, notifyCustomer: notifyCustomerArg },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, now } = await enterInternal(ctx, args.organizationId, args.actor);
    const appointment = await loadAppointmentInOrg(ctx, args.organizationId, args.appointmentId);
    await setAppointmentStatusCore(ctx, { appointment, actor, to: args.to, now });
    await applyNotifyChoice(ctx, viaOfActorArg(args.actor), now, args.notifyCustomer);
    return null;
  },
});

export const internalUndoAppointmentStatus = internalMutation({
  args: { organizationId: v.id("organizations"), appointmentId: v.id("schedAppointments"), actor: actorArgV },
  returns: undoResultValidator,
  handler: async (ctx, args) => {
    const { actor, now } = await enterInternal(ctx, args.organizationId, args.actor);
    const appointment = await loadAppointmentInOrg(ctx, args.organizationId, args.appointmentId);
    const result = await undoAppointmentStatusCore(ctx, { appointment, actor, now });
    return result.ok
      ? { ok: true, restoredTo: result.restoredTo, violations: [], alternatives: [] }
      : { ok: false, violations: result.violations, alternatives: result.alternatives };
  },
});

export const internalReassignResources = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    appointmentId: v.id("schedAppointments"),
    actor: actorArgV,
    resourceIds: v.array(v.id("schedResources")),
    force: v.optional(v.array(v.string())),
  },
  returns: bookResultValidator,
  handler: async (ctx, args) => {
    const { actor, now } = await enterInternal(ctx, args.organizationId, args.actor);
    const appointment = await loadAppointmentInOrg(ctx, args.organizationId, args.appointmentId);
    await assertEntitiesInOrg(ctx, args.organizationId, { resourceIds: args.resourceIds });
    return flatten(await changeResourceCore(ctx, { appointment, actor, resourceIds: args.resourceIds, force: args.force, now }));
  },
});

/**
 * Marcar em GRUPO (pessoa principal + 1 a 3 acompanhantes, tudo ou nada) por REST/MCP: a mesma `bookPartyCore` da tela,
 * com ator explícito e origem `api`. Idempotência por grupo (`idempotencyKey` vira `…#0`, `…#1`, … na porta).
 */
export const internalBookParty = internalMutation({
  args: { ...bookFields, actor: actorArgV, origin: originV, companions: v.array(companionV), requireTogether: v.optional(v.boolean()), fromAppointmentId: fromAppointmentArg },
  returns: v.object({
    ok: v.boolean(),
    appointmentIds: v.array(v.id("schedAppointments")),
    duplicate: v.boolean(),
    violations: v.array(violationV),
    alternatives: v.array(alternativeV),
  }),
  handler: async (ctx, args) => {
    const { actor: actorArg, companions, requireTogether, fromAppointmentId, ...rest } = args;
    const { actor, now } = await enterInternal(ctx, args.organizationId, actorArg);
    await assertEntitiesInOrg(ctx, args.organizationId, {
      ...rest,
      resourceIds: [...(args.resourceIds ?? []), ...companions.flatMap((c) => c.resourceIds ?? [])],
    });
    if (actor.type !== "system") await assertEntitiesInScope(ctx, actor.member, rest);
    const inherited = await inheritedConversationForActor(ctx, actor, { ...rest, fromAppointmentId });
    const result = await bookPartyCore(ctx, { ...rest, ...(inherited ? { conversationId: inherited } : {}), companions, requireTogether, actor, now });
    if (!result.ok) return { ok: false, appointmentIds: [], duplicate: false, violations: result.violations, alternatives: result.alternatives };
    return { ok: true, appointmentIds: result.appointmentIds, duplicate: result.duplicate, violations: [], alternatives: [] };
  },
});

// ---------------------------------------------------------------------------
// REST/MCP com chave de AGENTE (P1-2): mesma política da IA nativa da agenda (`lib/schedAgentRestOps.ts`).
// ---------------------------------------------------------------------------

const agentKeyFields = {
  organizationId: v.id("organizations"),
  memberId: v.id("teamMembers"),
  /** Permissões EFETIVAS da chave (interseção chave ∩ membro). */
  permissions: permissionsValidator,
  conversationId: v.optional(v.id("conversations")),
  /** Chave que age (auditoria dos três atos). */
  apiKeyId: v.optional(v.id("apiKeys")),
};

export const internalAgentBookAppointment = internalMutation({
  args: {
    ...agentKeyFields,
    // Informados pela chave: conferidos contra os da conversa (diferente = 409 agent_policy).
    contactId: v.optional(v.id("contacts")),
    leadId: v.optional(v.id("leads")),
    serviceId: v.id("schedServices"),
    variantKey: v.optional(v.string()),
    startTime: v.number(),
    resourceIds: v.optional(v.array(v.id("schedResources"))),
    allowResourceFallback: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    mode: v.union(v.literal("commit"), v.literal("preview")),
  },
  returns: bookResultValidator,
  handler: async (ctx, args) => flatten(await agentBookCore(ctx, { ...args, permissions: args.permissions as Permissions })),
});

export const internalAgentRescheduleAppointment = internalMutation({
  args: {
    ...agentKeyFields,
    appointmentId: v.id("schedAppointments"),
    startTime: v.number(),
    resourceIds: v.optional(v.array(v.id("schedResources"))),
    allowResourceFallback: v.optional(v.boolean()),
    idempotencyKey: v.optional(v.string()),
    mode: v.union(v.literal("commit"), v.literal("preview")),
    notifyCustomer: notifyCustomerArg,
  },
  returns: bookResultValidator,
  handler: async (ctx, args) => {
    const { notifyCustomer, ...rest } = args;
    const result = flatten(await agentRescheduleCore(ctx, { ...rest, permissions: args.permissions as Permissions }));
    // Mesma regra de aviso ao cliente do ator IA: só `false` suprime (o padrão "API não avisa" é da chave de pessoa).
    if (args.mode === "commit") await applyNotifyChoice(ctx, undefined, Date.now(), notifyCustomer);
    return result;
  },
});

export const internalAgentCancelAppointment = internalMutation({
  args: {
    ...agentKeyFields,
    appointmentId: v.id("schedAppointments"),
    reason: v.optional(v.string()),
    notifyCustomer: notifyCustomerArg,
  },
  returns: v.object({ lateCancel: v.boolean(), kind: v.union(v.literal("cancel"), v.literal("withdraw")) }),
  handler: async (ctx, args) => {
    const { notifyCustomer, ...rest } = args;
    const result = await agentCancelCore(ctx, { ...rest, permissions: args.permissions as Permissions });
    await applyNotifyChoice(ctx, undefined, Date.now(), notifyCustomer);
    return result;
  },
});
