/**
 * Guardas do envio pela REST (frente J da rodada de segurança). Rodam SÓ nos caminhos de chave de API:
 * `conversations.internalSendMessageViaApi` (`POST /conversations/send` e `POST /groups/send`), `internalSendTemplate`
 * (`POST /conversations/send-template`, só as guardas de agente e o teto) e a 1ª mensagem do `POST /conversations/start`
 * por agente. O app, o Telegram e o Copiloto não passam por elas; a resposta 1:1 do Copiloto só reusa a pergunta do
 * opt-out (`replyBlockedByOptOut`, em `copilotAttendantTools.ts`). Nota interna (`isInternal`) não passa por nenhuma.
 *
 * "Avisar, não travar": o que é decisão do operador humano vira aviso + aceite (opt-out). O agente (`isAgentActor`)
 * não dá aceite e não escreve onde um humano ou o Atendente nativo já está:
 *   - opt-out do destinatário → 409 `optOut:true`, `code:"opt_out"` (qualquer ator), MAS só para iniciar contato: se o
 *     próprio cliente escreveu DEPOIS do opt-out (entrada verificada > optOut.createdAt), responder passa (o app e o
 *     Atendente nativo nunca consultam a lista ao responder). `optOutAck` só de pessoa (agente → 403
 *     `human_ack_required`);
 *   - contato "não é cliente" (`isOffBusiness`) → 409 `non_customer` (agente);
 *   - conversa assumida por humano / repasse aceito (pausa indefinida + lead de um humano) → 409
 *     `human_owns_conversation` com `ownerMemberId` (agente);
 *   - o MESMO cliente atendido por uma pessoa em outro lead (do contato, ou de contato com o mesmo número) → o mesmo
 *     409, com `heldVia: "contact"` (agente);
 *   - a equipe respondeu e a IA está esperando (`lib/humanHold.ts`), nesta ou em outra conversa 1 a 1 do lead → o mesmo
 *     409, com `humanReplied: true`, `heldUntil` (null = até alguém devolver) e `retryAfterSeconds` (agente);
 *   - repasse PENDENTE à espera de uma pessoa (ninguém aceitou ainda) → o mesmo 409 `human_owns_conversation`, com
 *     `handoffPending: true` e `ownerMemberId` do destinatário ou null (agente);
 *   - Atendente IA nativo respondendo sozinho na conversa (modo `auto`) → 409 `native_ai_active` (agente que NÃO é o
 *     próprio atendente; lead atribuído ao agente da chave já desliga o nativo);
 *   - WhatsApp oficial com a janela de 24 h fechada → 409 `window_closed` (qualquer ator; dica: template). Conversa de
 *     WhatsApp cujo canal não resolve conta como oficial (mesma regra da tela);
 *   - teto de envio do agente (por conversa e por membro agente, somando todas as chaves dele) → 429 `send_cap`.
 *
 * O erro sai como `ConvexError` de TEXTO com `SEND_GUARD_PREFIX` + JSON do corpo (o mesmo padrão de prefixo do opt-out,
 * que atravessa mutation → httpAction sem depender da serialização de objeto); `parseSendGuardError` remonta o corpo.
 */
import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { AGENT_NEXT_STEP, HUMAN_REPLY_HOLD_NEXT_STEP } from "./agentNextStep";
import { HUMAN_ONLY_PREFIX, agentActorOf, isAgentActor, type ApiKeyActsAs } from "./agentActor";
import { findContactsByPhoneCandidates } from "./inboundRouting";
import {
  hasPausedConversation,
  mayBeHeld,
  pendingPersonHandoff,
  personOwningLead,
  PERSON_HOLD_GUARD_LEADS_CAP,
  PERSON_HOLD_SIBLING_CONTACTS_CAP,
  personHoldOnLead,
  personHoldOnNumber,
  type PersonHold,
} from "./personHold";
import { canSeeLeadDoc, loadMemberScope } from "./memberScopeDb";
import { contactOfConversation, HUMAN_ACK_REQUIRED_ERROR, isOptedOutAnySpelling, latestOptOutAnySpelling } from "./whatsappCheck";
import { normalizeCampaignPhone } from "./phone";
import { resolveDefaultCountry } from "./orgPhone";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import {
  conversationAiMode,
  humanReplyHeldUntil,
  isAiPaused,
  isHumanReplyHeld,
  isPauseOwnedByReply,
  pickAttendantFor,
} from "./conversationAiMode";
import { getLeadRef } from "./leadRef";
import { resolveConversationChannelConfig } from "./channelResolve";
import { configProvider } from "../channelConfigs";
import { verifiedInboundAt } from "./verifiedInbound";
import { getModules } from "./orgModules";

export const SEND_GUARD_PREFIX = "SEND_GUARD:";

// ── Teto de envio do AGENTE pela REST (P1-10). Valores de partida, fáceis de mudar. ──
// Por conversa: mensagens seguidas do agente (qualquer membro IA) sem resposta do cliente, contadas nas últimas 24 h.
// Mais apertado que o Atendente nativo (10/h, 20 por conversa, `attendant.ts`): o agente externo não tem as outras
// guardas do nativo (horário, suspeita de robô, cota).
export const AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION = 5;
export const AGENT_SEND_CONVERSATION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Quantas mensagens recentes a contagem por conversa lê (índice `by_conversation_and_created`, desc). */
export const AGENT_SEND_CONVERSATION_SCAN = 40;
/** Com o catálogo ligado uma resposta sai em até 8 balões, que ocupam a janela sem contar: a leitura é refeita maior. */
export const AGENT_SEND_CONVERSATION_SCAN_BUBBLES = 80;
// Por membro agente (todas as chaves dele somadas; janelas fixas): abaixo dos 300 req/min da chave e do teto local do
// MCP (60 escritas/min). Contar por membro impede que um agente com duas chaves dobre o limite.
export const AGENT_SEND_MAX_PER_MINUTE = 30;
export const AGENT_SEND_MAX_PER_HOUR = 600;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** Janela de atendimento do WhatsApp oficial (Cloud API). */
const WHATSAPP_SERVICE_WINDOW_MS = 24 * HOUR_MS;

export type SendGuardCode =
  | "opt_out"
  | "non_customer"
  | "human_owns_conversation"
  | "native_ai_active"
  | "window_closed"
  | "send_cap";

export type SendGuardBody = {
  error: string;
  code: SendGuardCode;
  /** 409 (aviso/recusa) ou 429 (teto). */
  status: 409 | 429;
  retryAfterSeconds?: number;
  [extra: string]: unknown;
};

function sendGuardError(body: SendGuardBody): ConvexError<string> {
  return new ConvexError(`${SEND_GUARD_PREFIX}${JSON.stringify(body)}`);
}

function tryGuardJson(candidate: string): SendGuardBody | null {
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && typeof parsed.code === "string" && typeof parsed.status === "number") {
      return parsed as SendGuardBody;
    }
  } catch {
    /* não fecha aqui */
  }
  return null;
}

/**
 * Corpo estruturado de um erro de guarda, ou null. Aceita o `data` exato do `ConvexError` e também o `message` de
 * produção (prefixo do runtime, JSON escapado dentro de outra string, pilha e outras linhas depois): tenta cada `}`
 * depois do prefixo, do primeiro ao último, e só desescapa quando o texto cru não fecha.
 */
export function parseSendGuardError(raw: string): SendGuardBody | null {
  const at = raw.indexOf(SEND_GUARD_PREFIX);
  if (at === -1) return null;
  let rest = raw.slice(at + SEND_GUARD_PREFIX.length);
  for (let round = 0; round < 3; round++) {
    for (let end = rest.indexOf("}"); end !== -1; end = rest.indexOf("}", end + 1)) {
      const body = tryGuardJson(rest.slice(0, end + 1));
      if (body) return body;
    }
    rest = rest.replace(/\\\\/g, "\u0000").replace(/\\"/g, '"').replace(/\u0000/g, "\\");
  }
  return null;
}

/** O destinatário 1:1 da conversa está na lista de supressão (qualquer grafia do número)? */
export async function conversationRecipientOptedOut(
  ctx: QueryCtx | MutationCtx,
  conversation: Doc<"conversations">,
  contact?: Doc<"contacts"> | null
): Promise<boolean> {
  const c = contact === undefined ? await contactOfConversation(ctx, conversation) : contact;
  const toPhone = c?.whatsappNumber ?? c?.phone ?? null;
  if (!toPhone) return false;
  if (await isOptedOutAnySpelling(ctx, conversation.organizationId, toPhone)) return true;
  const org = await ctx.db.get(conversation.organizationId);
  const normalized = normalizeCampaignPhone(toPhone, resolveDefaultCountry(org?.settings));
  return normalized.ok && (await isOptedOutAnySpelling(ctx, conversation.organizationId, normalized.phone));
}

/**
 * Opt-out que vale para ESTE envio: a linha mais recente (qualquer grafia), a menos que o cliente tenha escrito depois
 * dela. A lista de supressão serve para iniciar contato; responder a quem voltou a escrever passa, como no app.
 */
async function optOutBlockingReply(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  contact: Doc<"contacts"> | null
): Promise<Doc<"optOuts"> | null> {
  const toPhone = contact?.whatsappNumber ?? contact?.phone ?? null;
  if (!toPhone) return null;
  const org = await ctx.db.get(conversation.organizationId);
  const normalized = normalizeCampaignPhone(toPhone, resolveDefaultCountry(org?.settings));
  const rows = [
    await latestOptOutAnySpelling(ctx, conversation.organizationId, toPhone),
    normalized.ok ? await latestOptOutAnySpelling(ctx, conversation.organizationId, normalized.phone) : null,
  ].filter((r): r is Doc<"optOuts"> => r !== null);
  if (rows.length === 0) return null;
  const latest = rows.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  // Só entrada verificada (canal real): mensagem registrada pela REST não destrava o opt-out.
  const inboundAt = verifiedInboundAt(conversation);
  if (inboundAt !== undefined && inboundAt > latest.createdAt) return null;
  return latest;
}

/** Responder nesta conversa 1:1 exige o aceite de opt-out? Mesma regra do `POST /conversations/send`. */
export async function replyBlockedByOptOut(ctx: MutationCtx, conversation: Doc<"conversations">): Promise<boolean> {
  return (await optOutBlockingReply(ctx, conversation, await contactOfConversation(ctx, conversation))) !== null;
}

/** Instante em que a janela de 24 h do WhatsApp oficial fecha, ou "não se aplica" (bridge, grupo, outro canal). */
async function whatsappOfficialWindow(
  ctx: MutationCtx,
  conversation: Doc<"conversations">
): Promise<{ applies: false } | { applies: true; closesAt: number | null }> {
  if (conversation.channel !== "whatsapp" || conversation.kind === "group") return { applies: false };
  const config = await resolveConversationChannelConfig(ctx, conversation);
  // Canal que não resolve conta como oficial, igual a `serviceWindowFields` na tela (só bridge não tem janela).
  if (config && config.channel === "whatsapp" && configProvider(config) === "bridge") return { applies: false };
  // Só entrada verificada abre a janela (mensagem registrada pela REST não chega à Meta).
  const inboundAt = verifiedInboundAt(conversation);
  return {
    applies: true,
    closesAt: inboundAt !== undefined ? inboundAt + WHATSAPP_SERVICE_WINDOW_MS : null,
  };
}

/** Contato marcado "não é cliente" (pessoal, equipe, fornecedor, parceiro, automático): agente não escreve. */
function assertAgentContactAllowed(conversation: Doc<"conversations">, contact: Doc<"contacts"> | null): void {
  const relation = effectiveRelation(contact, conversation);
  if (isOffBusiness(relation)) {
    throw sendGuardError({
      status: 409,
      code: "non_customer",
      relation: relation ?? null,
      error:
        "Este contato está marcado como \"não é cliente\" (pessoal, equipe, fornecedor, parceiro ou automático): agentes de IA não escrevem para ele. Se for engano, peça a uma pessoa da equipe para mudar o tipo do contato no app.",
    });
  }
}

const HANDOFF_PENDING_NEXT_STEP =
  "A handoff is waiting for a person on this lead. Do not write to the customer: leave an internal note (crm_send_message with isInternal: true) with the context. A person has to accept the handoff (and take over) or reject it (back to the AI); follow it with GET /api/v1/handoffs (crm_list_handoffs).";

/**
 * Repasse pendente: a equipe foi chamada e ninguém aceitou ainda, então não há pausa nem dono no lead. O Atendente
 * nativo já fica mudo nesse intervalo (`handoff_pendente`, também pelo `handoffState` do LEAD); o agente de fora também.
 * Repasse dirigido a um membro IA não espera uma pessoa e não barra.
 */
async function assertNoHandoffWaitingForPerson(
  ctx: MutationCtx,
  lead: Doc<"leads"> | null,
  outcome = "A mensagem NÃO foi enviada"
): Promise<void> {
  const pending = await pendingPersonHandoff(ctx, lead);
  if (!pending) return;
  const { target } = pending;
  throw sendGuardError({
    status: 409,
    code: "human_owns_conversation",
    ownerMemberId: target?._id ?? null,
    handoffPending: true,
    error: `Há um repasse pendente neste lead, esperando ${target ? target.name : "uma pessoa da equipe"}. ${outcome}: deixe uma nota interna (isInternal: true); agentes de IA não escrevem ao cliente enquanto a equipe não aceitar ou recusar o repasse.`,
    nextStep: HANDOFF_PENDING_NEXT_STEP,
  });
}

function heldByPersonError(owner: Doc<"teamMembers">, what: string): ConvexError<string> {
  return sendGuardError({
    status: 409,
    code: "human_owns_conversation",
    ownerMemberId: owner._id,
    error: `${owner.name} ${what}: deixe uma nota interna (isInternal: true) ou peça um repasse; agentes de IA não escrevem por cima de quem está atendendo.`,
  });
}

/**
 * Uma pessoa atende o lead: assumiu ESTA conversa, ou qualquer outra 1:1 não arquivada do mesmo lead (outro canal, ou uma
 * que o agente acabou de abrir)? O agente não fala com o cliente por fora dela. Os outros leads do cliente são de
 * `assertCustomerNotHeldElsewhere`.
 */
async function assertLeadNotHeldByPerson(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  lead: Doc<"leads"> | null,
  member: Doc<"teamMembers">
): Promise<void> {
  const owner = await personOwningLead(ctx, lead, member._id);
  if (!lead || !owner) return;
  // Pausa por RESPOSTA não é "assumiu": quem fala dela é `assertNoHumanReplyHold` (com prazo e `humanReplied`).
  if (!isPauseOwnedByReply(conversation) && isAiPaused(conversation.aiPausedUntil)) {
    throw heldByPersonError(owner, "assumiu esta conversa. A mensagem NÃO foi enviada");
  }
  if (await hasPausedConversation(ctx, lead._id)) {
    throw heldByPersonError(owner, "assumiu uma conversa deste cliente. A mensagem NÃO foi enviada");
  }
}

/**
 * A equipe respondeu o cliente e a IA está esperando (`lib/humanHold.ts`): o agente de fora espera também, senão a
 * pausa com prazo desligaria a guarda `native_ai_active` e abriria a porta a ele. Com `acrossLead`, vale a espera de
 * qualquer conversa 1 a 1 não arquivada do mesmo lead. Sem a opção na conta não há marca, logo nada é recusado.
 */
export async function assertNoHumanReplyHold(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    lead: Doc<"leads"> | null;
    member: Doc<"teamMembers">;
    now: number;
    acrossLead?: boolean;
    outcome?: string;
  }
): Promise<void> {
  const { conversation, lead, member, now } = args;
  if (conversation.kind === "group") return;
  const held = isHumanReplyHeld(conversation, now) ? [conversation] : [];
  if (args.acrossLead && lead) {
    const siblings = await ctx.db
      .query("conversations")
      .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
      .take(50);
    held.push(
      ...siblings.filter(
        (c) => c._id !== conversation._id && c.kind !== "group" && c.archivedAt === undefined && isHumanReplyHeld(c, now)
      )
    );
  }
  if (held.length === 0) return;
  // A espera mais longa manda: é quando o agente volta a poder escrever.
  const longest = held.reduce((a, b) => ((humanReplyHeldUntil(b) ?? 0) > (humanReplyHeldUntil(a) ?? 0) ? b : a));
  const until = humanReplyHeldUntil(longest)!;
  const timed = until < Number.MAX_SAFE_INTEGER;
  const owner = await personOwningLead(ctx, lead, member._id);
  throw sendGuardError({
    status: 409,
    code: "human_owns_conversation",
    humanReplied: true,
    heldUntil: timed ? until : null,
    ...(timed ? { retryAfterSeconds: Math.max(1, Math.ceil((until - now) / 1000)) } : {}),
    ownerMemberId: owner?._id ?? longest.aiPauseInfo?.byMemberId ?? null,
    error: `A equipe respondeu este cliente e a IA está esperando${timed ? "" : " até alguém devolver a conversa"}. ${args.outcome ?? "A mensagem NÃO foi enviada"}: deixe uma nota interna (isInternal: true).`,
    nextStep: timed ? HUMAN_REPLY_HOLD_NEXT_STEP.timed : HUMAN_REPLY_HOLD_NEXT_STEP.untilReturned,
  });
}

/** Outros contatos da org com o mesmo número (`phone`/`whatsappNumber`, cru e normalizado), no máximo 5. */
export async function contactsSharingNumbers(
  ctx: QueryCtx | MutationCtx,
  organizationId: Doc<"contacts">["organizationId"],
  contact: Doc<"contacts">,
  numbers: Array<string | undefined> = [contact.phone, contact.whatsappNumber]
): Promise<Doc<"contacts">[]> {
  const raw = numbers.filter((n): n is string => !!n);
  if (raw.length === 0) return [];
  const country = resolveDefaultCountry((await ctx.db.get(organizationId))?.settings);
  const spellings = new Set<string>();
  for (const value of raw) {
    spellings.add(value);
    const normalized = normalizeCampaignPhone(value, country);
    if (normalized.ok) spellings.add(normalized.phone);
  }
  const found = new Map<string, Doc<"contacts">>();
  for (const spelling of spellings) {
    for (const c of await findContactsByPhoneCandidates(ctx, organizationId, spelling)) {
      if (c._id !== contact._id) found.set(c._id, c);
    }
  }
  return [...found.values()].slice(0, PERSON_HOLD_SIBLING_CONTACTS_CAP);
}

/**
 * A guarda por CLIENTE: uma pessoa atende (ou é esperada) em OUTRO lead do contato, ou em lead de um contato com o
 * mesmo número? Sem isto o agente criava um lead ou um contato novo e falava com o cliente por fora. Vale também com o
 * lead ganho, perdido ou arquivado. Com a carteira por responsável ligada, só lead do número da conversa
 * (`personHoldOnNumber`); e quem não vê o lead achado não recebe o nome nem o id de quem atende.
 */
async function assertCustomerNotHeldElsewhere(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    lead: Doc<"leads"> | null;
    contact: Doc<"contacts"> | null;
    member: Doc<"teamMembers">;
    /** Começo da recusa, o que NÃO aconteceu. */
    outcome?: string;
  }
): Promise<void> {
  const { conversation, lead, contact, member, outcome = "A mensagem NÃO foi enviada" } = args;
  if (!contact) return;
  const organizationId = conversation.organizationId;
  const number = conversation.channelConfigId;
  const opts = { exceptMemberId: member._id };
  let walletOn: boolean | undefined;
  for (const c of [contact, ...(await contactsSharingNumbers(ctx, organizationId, contact))]) {
    const rows = await ctx.db
      .query("leads")
      .withIndex("by_contact", (q) => q.eq("contactId", c._id))
      .order("desc")
      .take(PERSON_HOLD_GUARD_LEADS_CAP);
    for (const other of rows) {
      if (other.organizationId !== organizationId || other._id === lead?._id || !mayBeHeld(other)) continue;
      let hold: PersonHold | null;
      if (number && other.channelConfigId !== number && (walletOn ??= (await getModules(ctx, organizationId)).memberScope)) {
        hold = await personHoldOnNumber(ctx, other, number, opts);
      } else {
        hold = await personHoldOnLead(ctx, other, opts);
      }
      if (!hold) continue;
      const scope = await loadMemberScope(ctx, member);
      const visible = scope.all || (await canSeeLeadDoc(ctx, scope, other));
      const holder = !visible ? null : hold.kind === "held" ? hold.owner : hold.target;
      const tail = `${outcome}: deixe uma nota interna (isInternal: true)`;
      throw sendGuardError(
        hold.kind === "held"
          ? {
              status: 409,
              code: "human_owns_conversation",
              ownerMemberId: holder?._id ?? null,
              heldVia: "contact",
              error: `${holder?.name ?? "Uma pessoa da equipe"} atende este cliente em outro lead. ${tail} ou peça um repasse; agentes de IA não escrevem por cima de quem está atendendo.`,
            }
          : {
              status: 409,
              code: "human_owns_conversation",
              ownerMemberId: holder?._id ?? null,
              handoffPending: true,
              heldVia: "contact",
              error: `Há um repasse pendente em outro lead deste cliente, esperando ${holder?.name ?? "uma pessoa da equipe"}. ${tail}; agentes de IA não escrevem ao cliente enquanto a equipe não aceitar ou recusar o repasse.`,
              nextStep: HANDOFF_PENDING_NEXT_STEP,
            }
      );
    }
  }
}

/**
 * `/start` SEM mensagem que criaria conversa para um cliente que uma pessoa atende em outro lead ou contato: o agente não
 * ganha nada com a conversa vazia fora dela. A recusa desfaz contato, lead e conversa.
 */
export async function assertAgentMayOpenConversation(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; member: Doc<"teamMembers">; apiKeyActsAs?: ApiKeyActsAs }
): Promise<void> {
  if (!agentActorOf(args.member, args.apiKeyActsAs)) return;
  await assertCustomerNotHeldElsewhere(ctx, {
    conversation: args.conversation,
    lead: await getLeadRef(ctx.db, args.conversation.leadId),
    contact: await contactOfConversation(ctx, args.conversation),
    member: args.member,
    outcome: "A conversa NÃO foi aberta",
  });
}

/** Agente não arquiva a conversa que uma pessoa assumiu: ela sairia da fila da pessoa, e a guarda por lead cairia. */
export async function assertAgentMayArchive(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; member: Doc<"teamMembers">; apiKeyActsAs?: ApiKeyActsAs }
): Promise<void> {
  if (!agentActorOf(args.member, args.apiKeyActsAs)) return;
  // Arquivar tiraria a conversa em espera da varredura por lead.
  if (isHumanReplyHeld(args.conversation, Date.now())) {
    await assertNoHumanReplyHold(ctx, {
      conversation: args.conversation,
      lead: await getLeadRef(ctx.db, args.conversation.leadId),
      member: args.member,
      now: Date.now(),
      outcome: "A conversa NÃO foi arquivada",
    });
  }
  if (!isAiPaused(args.conversation.aiPausedUntil)) return;
  const owner = await personOwningLead(ctx, await getLeadRef(ctx.db, args.conversation.leadId), args.member._id);
  if (owner) throw heldByPersonError(owner, "assumiu esta conversa. Ela NÃO foi arquivada");
}

/** Agente não troca o número nem desarquiva a conversa que uma pessoa assumiu, ou com repasse esperando uma pessoa. */
export async function assertAgentMayReopen(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; member: Doc<"teamMembers">; apiKeyActsAs?: ApiKeyActsAs }
): Promise<void> {
  if (!agentActorOf(args.member, args.apiKeyActsAs)) return;
  const lead = await getLeadRef(ctx.db, args.conversation.leadId);
  const outcome = "NÃO foi desarquivada nem trocou de número";
  await assertNoHumanReplyHold(ctx, { conversation: args.conversation, lead, member: args.member, now: Date.now(), outcome: `A conversa ${outcome}` });
  const owner = isAiPaused(args.conversation.aiPausedUntil) ? await personOwningLead(ctx, lead, args.member._id) : null;
  if (owner) throw heldByPersonError(owner, `assumiu esta conversa. Ela ${outcome}`);
  await assertNoHandoffWaitingForPerson(ctx, lead, `A conversa ${outcome}`);
}

/**
 * Guarda do agente para uma conversa recém-criada (1ª mensagem do `/start`): "não é cliente", pessoa atendendo o lead em
 * outra conversa e repasse pendente do lead (que pode já existir). A do Atendente nativo não se aplica a conversa nova.
 */
export async function assertAgentContactGuard(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; member: Doc<"teamMembers">; apiKeyActsAs?: ApiKeyActsAs }
): Promise<void> {
  if (!agentActorOf(args.member, args.apiKeyActsAs) || args.conversation.kind === "group") return;
  const contact = await contactOfConversation(ctx, args.conversation);
  assertAgentContactAllowed(args.conversation, contact);
  const lead = await getLeadRef(ctx.db, args.conversation.leadId);
  await assertLeadNotHeldByPerson(ctx, args.conversation, lead, args.member);
  await assertNoHandoffWaitingForPerson(ctx, lead);
  await assertCustomerNotHeldElsewhere(ctx, { conversation: args.conversation, lead, contact, member: args.member });
  await assertNoHumanReplyHold(ctx, { conversation: args.conversation, lead, member: args.member, now: Date.now(), acrossLead: true });
}

/**
 * Guardas que só valem para AGENTE numa conversa 1:1: "não é cliente", pessoa atendendo o lead (nesta ou em outra
 * conversa), repasse pendente e Atendente nativo ativo.
 * Usadas pelo envio REST, pelo `send-template` e pela 1ª mensagem do `/start` numa conversa que já existia.
 */
export async function assertAgentConversationGuards(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; member: Doc<"teamMembers">; now: number; apiKeyActsAs?: ApiKeyActsAs }
): Promise<void> {
  const { conversation, member, now } = args;
  if (!agentActorOf(member, args.apiKeyActsAs) || conversation.kind === "group") return;
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  const contact = await contactOfConversation(ctx, conversation);

  // Contato marcado "não é cliente" (pessoal, equipe, fornecedor, parceiro, automático).
  assertAgentContactAllowed(conversation, contact);

  // Lead com uma pessoa e conversa assumida por humano (ou repasse aceito): pausa indefinida da IA, nesta ou em outra.
  await assertLeadNotHeldByPerson(ctx, conversation, lead, member);

  await assertNoHandoffWaitingForPerson(ctx, lead);

  // Antes da espera: quem atende o cliente em outro lead não tem prazo, e o `retryAfterSeconds` enganaria o agente.
  await assertCustomerNotHeldElsewhere(ctx, { conversation, lead, contact, member });

  // A equipe respondeu e a IA está esperando. Antes da guarda do nativo: a pausa com prazo a desligaria.
  await assertNoHumanReplyHold(ctx, { conversation, lead, member, now, acrossLead: true });

  // Atendente IA nativo respondendo sozinho aqui (modo automático): dois robôs na mesma conversa. Lead atribuído ao
  // agente da chave já dá `off` em `conversationAiMode`; a chave do PRÓPRIO atendente não é "outro robô".
  const org = await ctx.db.get(conversation.organizationId);
  if (org?.settings?.aiConfig?.enabled === true) {
    const aiMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) => q.eq("organizationId", conversation.organizationId).eq("type", "ai"))
      .take(20);
    // Aqui só chega repasse dirigido a um membro IA. Ele deixa o nativo mudo, mas não pode baixar esta guarda (handoffPending
    // não barrou): senão o agente pediria um repasse para si e escreveria no lugar do nativo. Quem recebe aceita antes.
    const leadForMode = lead ? { ...lead, handoffState: undefined } : lead;
    const mode = conversationAiMode({ org, aiMembers, conversation, lead: leadForMode, contact, now });
    if (mode === "auto" && pickAttendantFor(aiMembers, conversation, lead)?._id !== member._id) {
      throw sendGuardError({
        status: 409,
        code: "native_ai_active",
        error:
          "O Atendente IA do HNBCRM está respondendo esta conversa sozinho. A mensagem NÃO foi enviada. Para assumir, atribua o lead a você (POST /api/v1/leads/assign) ou pause a IA nesta conversa (POST /api/v1/conversations/ai-pause, se disponível); ou deixe uma nota interna.",
      });
    }
  }
}

/**
 * Guardas de conversa do envio REST. Devolve `optOutAcked` (um humano confirmou o envio a número em opt-out: o
 * chamador audita com severidade alta). Lança o erro estruturado quando recusa.
 */
export async function assertRestSendAllowed(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    isInternal: boolean;
    optOutAck?: boolean;
    now: number;
    /** `actsAs` da chave (frente K): chave de pessoa criada "age como agente" cai nas mesmas guardas. */
    apiKeyActsAs?: ApiKeyActsAs;
  }
): Promise<{ optOutAcked: boolean }> {
  const { conversation, member, now } = args;
  if (args.isInternal) return { optOutAcked: false };
  const agent = agentActorOf(member, args.apiKeyActsAs);
  const direct = conversation.kind !== "group";

  // 1. Opt-out (qualquer ator) — só quando o cliente não voltou a escrever depois dele.
  let optOutAcked = false;
  if (direct && (await optOutBlockingReply(ctx, conversation, await contactOfConversation(ctx, conversation)))) {
    if (args.optOutAck !== true) {
      throw sendGuardError({
        status: 409,
        code: "opt_out",
        optOut: true,
        // "Nunca contorne" é só para o agente: a pessoa pode repetir com `optOutAck`.
        ...(agent ? { nextStep: AGENT_NEXT_STEP.opt_out } : {}),
        error: agent
          ? "Este número pediu para não receber mensagens e não escreveu desde então. A mensagem NÃO foi enviada: só uma pessoa da equipe pode decidir enviar mesmo assim (a IA e chaves de API que agem como agente não podem dar esse aceite)."
          : "Este número pediu para não receber mensagens e não escreveu desde então. Confirme que quer continuar mesmo assim (optOutAck: true).",
      });
    }
    // Mesmo texto do /start e do /send-template; a REST responde 403 `human_ack_required`.
    if (agent) {
      throw new ConvexError(
        `${HUMAN_ONLY_PREFIX} ${HUMAN_ACK_REQUIRED_ERROR}. Peça a uma pessoa da equipe para decidir e enviar pelo app.`
      );
    }
    optOutAcked = true;
  }

  // 2–4. Só agente: "não é cliente", conversa de humano, repasse pendente, Atendente nativo ativo.
  await assertAgentConversationGuards(ctx, { conversation, member, now, apiKeyActsAs: args.apiKeyActsAs });

  // 5. WhatsApp oficial com a janela de 24 h fechada (qualquer ator): a Meta recusaria depois (131026).
  const window = await whatsappOfficialWindow(ctx, conversation);
  if (window.applies && (window.closesAt === null || window.closesAt <= now)) {
    throw sendGuardError({
      status: 409,
      code: "window_closed",
      windowClosedAt: window.closesAt,
      error:
        "A janela de 24 h do WhatsApp oficial está fechada (o cliente não escreve há mais de 24 h): texto livre não é entregue. Envie um template aprovado (POST /api/v1/conversations/send-template) para retomar a conversa.",
    });
  }

  return { optOutAcked };
}

/**
 * Teto de envio do AGENTE (só ator agente, só mensagem ao cliente). Por conversa: até N mensagens seguidas de IA sem
 * resposta do cliente nas últimas 24 h. Por membro agente (todas as chaves somadas): janelas fixas de 1 min e 1 h, um
 * doc por membro. Estouro = 429.
 */
export async function takeAgentSendSlot(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    isInternal: boolean;
    now: number;
    apiKeyActsAs?: ApiKeyActsAs;
  }
): Promise<void> {
  const { conversation, member, now } = args;
  if (args.isInternal || !agentActorOf(member, args.apiKeyActsAs)) return;

  // Por conversa: só as mensagens depois da última resposta do cliente (e dentro de 24 h), pelo índice.
  // Entrada registrada pela REST não zera a contagem (`verifiedInboundAt`).
  const since = Math.max(verifiedInboundAt(conversation) ?? 0, now - AGENT_SEND_CONVERSATION_WINDOW_MS);
  const readRecent = (limit: number) =>
    ctx.db
      .query("messages")
      .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id).gt("createdAt", since))
      .order("desc")
      .take(limit);
  // Mensagens de agente: as de IA e, para chave de pessoa "age como agente", as do próprio membro (saem como humano).
  // Balões seguintes da mesma resposta (`replyPart`) não contam.
  const keyAgent = member.type !== "ai";
  const countable = (rows: Doc<"messages">[]) =>
    rows.filter(
      (m) => m.direction === "outbound" && !m.isInternal && !m.metadata?.replyPart && (m.senderType === "ai" || (keyAgent && m.senderId === member._id))
    );
  const recent = await readRecent(AGENT_SEND_CONVERSATION_SCAN);
  let agentOutbound = countable(recent);
  // Janela cheia, com balões e ainda abaixo do teto: só aí a organização é lida e a janela maior vale. Sem balão nada muda.
  if (
    agentOutbound.length < AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION &&
    recent.length === AGENT_SEND_CONVERSATION_SCAN &&
    recent.some((m) => m.metadata?.replyPart) &&
    (await getModules(ctx, conversation.organizationId)).catalog
  ) {
    agentOutbound = countable(await readRecent(AGENT_SEND_CONVERSATION_SCAN_BUBBLES));
  }
  if (agentOutbound.length >= AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION) {
    const oldestCounted = agentOutbound[AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION - 1].createdAt;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestCounted + AGENT_SEND_CONVERSATION_WINDOW_MS - now) / 1000));
    throw sendGuardError({
      status: 429,
      code: "send_cap",
      scope: "conversation",
      limit: AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION,
      retryAfterSeconds,
      error: `Já foram ${AGENT_SEND_MAX_UNANSWERED_PER_CONVERSATION} mensagens de IA seguidas nesta conversa sem resposta do cliente. Espere o cliente responder (ou passe a conversa a uma pessoa) antes de escrever de novo.`,
    });
  }

  const row = await ctx.db
    .query("agentSendCounters")
    .withIndex("by_organization_and_member", (q) =>
      q.eq("organizationId", conversation.organizationId).eq("memberId", member._id)
    )
    .unique();
  const minuteStart = row && now - row.minuteStart < MINUTE_MS ? row.minuteStart : now;
  const minuteCount = row && minuteStart === row.minuteStart ? row.minuteCount : 0;
  const hourStart = row && now - row.hourStart < HOUR_MS ? row.hourStart : now;
  const hourCount = row && hourStart === row.hourStart ? row.hourCount : 0;
  if (minuteCount >= AGENT_SEND_MAX_PER_MINUTE || hourCount >= AGENT_SEND_MAX_PER_HOUR) {
    const perMinute = minuteCount >= AGENT_SEND_MAX_PER_MINUTE;
    const resetAt = perMinute ? minuteStart + MINUTE_MS : hourStart + HOUR_MS;
    throw sendGuardError({
      status: 429,
      code: "send_cap",
      scope: perMinute ? "agent_minute" : "agent_hour",
      limit: perMinute ? AGENT_SEND_MAX_PER_MINUTE : AGENT_SEND_MAX_PER_HOUR,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      error: perMinute
        ? `Teto de envio deste agente de IA: ${AGENT_SEND_MAX_PER_MINUTE} mensagens por minuto (somando todas as chaves dele). Espere a janela virar; não repita em loop.`
        : `Teto de envio deste agente de IA: ${AGENT_SEND_MAX_PER_HOUR} mensagens por hora (somando todas as chaves dele). Espere a janela virar; não repita em loop.`,
    });
  }
  const next = { minuteStart, minuteCount: minuteCount + 1, hourStart, hourCount: hourCount + 1, updatedAt: now };
  if (row) await ctx.db.patch(row._id, next);
  else await ctx.db.insert("agentSendCounters", { organizationId: conversation.organizationId, memberId: member._id, ...next });
}
