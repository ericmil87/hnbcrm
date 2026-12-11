/// <reference types="vite/client" />
/**
 * Agenda v2, item 8 (#227): teste EXAUSTIVO da classe "sequências de atos dentro da janela de entrega".
 *
 * Dois alfabetos, toda sequência de até 4 atos, com a entrega intercalada em toda posição (depois de cada ato: entrega
 * agora ou próximo ato ainda na janela):
 *  A. Cadeia: UM agendamento (começando marcado ou pedido), {remarcar para horário novo, voltar ao original, cancelar,
 *     aprovar} × {avisar, não avisar} + desfazer.
 *  B. Proposta: agendamento marcado às 10:00 + pedido de remarcação pendente para as 14:00, {aprovar, recusar/cancelar}
 *     × {avisar, não avisar} + desfazer (da recusa; desfazer aprovação não existe no produto) + a IA cancela a proposta a
 *     pedido do cliente, com a resposta dela entregue (ato do cliente: ele passa a conhecer o estado atual; aprovar e,
 *     antes do envio, a IA cancelar não repete o cancelamento).
 *     Acertos: + `E` = o pedido VENCE pelo prazo (job, caso opcional `customerNotices.expired` ligado no cenário): o cliente
 *     ouve "não foi confirmado a tempo; o horário de T0 continua marcado"; recusar o vencido não avisa de novo (e o "não
 *     avisar" da recusa segura o aviso do vencimento ainda na janela); vencer, recusar, desfazer e vencer/recusar de novo
 *     não repete o que o aviso do vencimento já disse; aprovar o vencido a agenda recusa (podado).
 *  C. Original + proposta pendente (Z1): {a equipe cancela o ORIGINAL} × {avisar, não avisar} + a IA cancela a PROPOSTA a
 *     pedido do cliente (ato do cliente: não muda o que ele sabe do original nem entra na história da equipe) + desfazer.
 * Invariantes, em toda sequência válida:
 *  (1) toda mensagem descreve o estado no momento do envio (cancelamento: o status, e a hora citada é a que o cliente
 *      conhecia), e nunca repete o que o cliente já sabe (o que a mensagem anterior disse ou o que ele soube por outro
 *      meio): duas mensagens iguais seguidas falham aqui;
 *  (2) no fim, com tudo entregue: se o último ato que continua valendo (o desfazer tira da história o ato que desfez)
 *      pediu aviso, o cliente conhece o estado final, EXCETO quando um desfazer posterior ao último momento em que o
 *      cliente ficou sabendo criou a diferença: depois de mensagem, com `getUndoNoticeState` devolvendo
 *      `customerAlreadyNotified` antes dele; depois de "não avisar" (outro meio), a equipe combina de novo por esse meio;
 *      e janela que fecha com o último ato em vigor "não avisar" não manda mensagem;
 *  (3) estado final igual ao conhecido antes da última entrega = a última entrega não manda mensagem;
 *  (4) nenhuma linha fica `pending`.
 * "O que o cliente conhece" (oráculo): o que a última mensagem disse; e, quando a janela que fecha teve ato e o último ato
 * em vigor foi "não avisar", o estado atual (decisão da rodada 5: "não avisar desta vez" = a equipe avisou por outro meio).
 * O oráculo lê só o TEXTO das mensagens e o estado dos agendamentos (nunca os campos internos da fila). Erro ao executar
 * um ato = sequência que a agenda recusa, SÓ com motivo listado em `EXPECTED_REFUSALS` (outro erro falha o teste); o número
 * de válidas por bloco é FIXO (regressão que lance numa válida falha).
 * Acertos (revisão do #258): `E` também no pedido COMUM (cadeia, início `pending`: vencer, recusar, desfazer, vencer de
 * novo); o relógio anda 1 s antes de `E` (no mesmo milissegundo o job não vence e antes isso virava "inválida" calada).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** `h:00` em São Paulo (UTC-3) de segunda, 15/06/2026. */
const at = (h: number) => Date.UTC(2026, 5, 15, h + 3, 0);
const hourOfTime = (ms: number) => new Date(ms).getUTCHours() - 3;
const T0 = 10;
const NEW_HOURS = [11, 12, 13, 14];
const PROPOSED = 14;
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

/** `X` = a IA cancela a PROPOSTA a pedido do cliente (ato do cliente; alfabetos B e C). `E` = o pedido vence pelo prazo (job; só no B). */
type Sym = "R+" | "R0" | "C" | "A" | "U" | "X" | "E";
type Act = { sym: Sym; notify: boolean };
/** `original`: alfabeto C (atos da equipe no horário ORIGINAL, com a proposta pendente ao lado). */
type Start = "booked" | "pending" | "proposal" | "original";
type Seq = { start: Start; acts: Act[]; deliverAfter: boolean[] };
type Status = "pending" | "booked" | "cancelled";
type State = { status: Status; hour: number };

// ---------------------------------------------------------------------------
// Geradores (modelo abstrato só para podar o que a agenda recusa)
// ---------------------------------------------------------------------------

/** `expired` = o pedido pendente venceu pelo prazo (só `C` segue; desfazer a recusa o reativa e ele pode vencer de novo). */
type ChainModel = { status: Status; hour: number; undo: { prev: { status: Status; hour: number } } | null; used: number; expired?: boolean };

function chainNext(m: ChainModel, lastWasUndo: boolean): Act[] {
  const out: Act[] = [];
  const both = (sym: Sym) => out.push({ sym, notify: true }, { sym, notify: false });
  if (m.expired) {
    // Vencido: a fila pede recusar (aprovar a porta recusa; remarcar um vencido fica fora do alfabeto).
    if (m.status !== "cancelled") both("C");
    if (m.undo && !lastWasUndo) out.push({ sym: "U", notify: true });
    return out;
  }
  if (m.status === "pending") out.push({ sym: "E", notify: true });
  if (m.status !== "cancelled") {
    if (m.used < NEW_HOURS.length) both("R+");
    if (m.hour !== T0) both("R0");
    both("C");
  }
  if (m.status === "pending") both("A");
  if (m.undo && !lastWasUndo) out.push({ sym: "U", notify: true });
  return out;
}

function chainApply(m: ChainModel, a: Act): ChainModel {
  const prev = { prev: { status: m.status, hour: m.hour } };
  switch (a.sym) {
    case "R+":
      return { status: "booked", hour: NEW_HOURS[m.used], undo: prev, used: m.used + 1 };
    case "R0":
      return { status: "booked", hour: T0, undo: prev, used: m.used };
    case "C":
      return { ...m, status: "cancelled", undo: prev };
    case "A":
      return { ...m, status: "booked", undo: prev };
    case "U":
      // Desfazer a recusa de um vencido devolve o pedido à fila sem a marca (o prazo recomeça).
      return { ...m, ...m.undo!.prev, undo: null, expired: false };
    case "E":
      return { ...m, undo: null, expired: true };
    case "X":
      return m; // só nos alfabetos B/C
  }
}

/**
 * Proposta: `p` = situação do pedido (pendente, aprovado, cancelado/recusado); só a recusa/cancelamento se desfaz.
 * `expired` = o pedido pendente venceu pelo prazo (aprovar a agenda recusa: podado); desfazer a recusa o reativa.
 */
type ProposalModel = { p: Status; undoTo: Status | null; expired?: boolean };

function proposalNext(m: ProposalModel, lastWasUndo: boolean): Act[] {
  const out: Act[] = [];
  const both = (sym: Sym) => out.push({ sym, notify: true }, { sym, notify: false });
  if (m.p === "pending" && !m.expired) both("A");
  if (m.p === "pending" && !m.expired) out.push({ sym: "E", notify: true });
  if (m.p !== "cancelled") both("C");
  // A IA cancela a proposta a pedido do cliente (pendente = desistência; aprovada = cancelamento), com a resposta entregue.
  if (m.p !== "cancelled") out.push({ sym: "X", notify: true });
  if (m.undoTo && !lastWasUndo) out.push({ sym: "U", notify: true });
  return out;
}

function proposalApply(m: ProposalModel, a: Act): ProposalModel {
  if (a.sym === "A") return { p: "booked", undoTo: null };
  if (a.sym === "E") return { p: "pending", undoTo: null, expired: true };
  if (a.sym === "C") return { p: "cancelled", undoTo: m.p };
  if (a.sym === "X") return { p: "cancelled", undoTo: null };
  return { p: m.undoTo!, undoTo: null };
}

/** Original + proposta pendente: `o` = situação do original; `x` = a IA já cancelou a proposta; `undo` = cancelar desfazível. */
type OriginalModel = { o: Status; x: boolean; undo: boolean };

function originalNext(m: OriginalModel, lastWasUndo: boolean): Act[] {
  const out: Act[] = [];
  if (m.o !== "cancelled") out.push({ sym: "C", notify: true }, { sym: "C", notify: false });
  if (!m.x) out.push({ sym: "X", notify: true });
  if (m.undo && !lastWasUndo) out.push({ sym: "U", notify: true });
  return out;
}

function originalApply(m: OriginalModel, a: Act): OriginalModel {
  if (a.sym === "C") return { ...m, o: "cancelled", undo: true };
  if (a.sym === "X") return { ...m, x: true };
  return { ...m, o: "booked", undo: false };
}

function withGaps(start: Start, acts: Act[], out: Seq[]) {
  const gaps = acts.length - 1;
  for (let mask = 0; mask < 1 << gaps; mask++) {
    out.push({ start, acts: [...acts], deliverAfter: Array.from({ length: gaps }, (_, i) => ((mask >> i) & 1) === 1) });
  }
}

function generate<M>(start: Start, init: M, next: (m: M, lastWasUndo: boolean) => Act[], apply: (m: M, a: Act) => M, maxActs: number): Seq[] {
  const seqs: Seq[] = [];
  const walk = (m: M, acts: Act[]) => {
    if (acts.length > 0) withGaps(start, acts, seqs);
    if (acts.length === maxActs) return;
    const lastWasUndo = acts.length > 0 && acts[acts.length - 1].sym === "U";
    for (const a of next(m, lastWasUndo)) walk(apply(m, a), [...acts, a]);
  };
  walk(init, []);
  return seqs;
}

// ---------------------------------------------------------------------------
// Oráculo pelo TEXTO
// ---------------------------------------------------------------------------

/** Estado que a mensagem descreve; `citedHour` = hora citada no cancelamento/recusa (a que o cliente conhecia). */
function describedBy(content: string): State & { citedHour?: number } {
  const hourOf = (part: string | undefined) => {
    const m = /às (\d\d):00/.exec(part ?? "");
    if (!m) throw new Error(`hora não encontrada: ${content}`);
    return Number(m[1]);
  };
  if (/foi cancelado/.test(content)) {
    const cited = hourOf(/de (.*?) foi cancelado/.exec(content)?.[1]);
    return { status: "cancelled", hour: cited, citedHour: cited };
  }
  if (/^Olá! Não foi possível confirmar/.test(content)) {
    const cited = hourOf(content);
    return { status: "cancelled", hour: cited, citedHour: cited };
  }
  // Acertos: pedido comum vencido pelo prazo (a vaga saiu: cancelado, citando o horário pedido).
  if (/não foi confirmado a tempo e a vaga foi liberada/.test(content)) {
    const cited = hourOf(content);
    return { status: "cancelled", hour: cited, citedHour: cited };
  }
  // Acertos: proposta de remarcação vencida pelo prazo (o original segue marcado).
  if (/não foi confirmado a tempo\. O horário de .* continua marcado\./.test(content)) return { status: "booked", hour: hourOf(/O horário de (.*?) continua marcado/.exec(content)?.[1]) };
  if (/Não foi possível remarcar .* continua marcado\./.test(content)) return { status: "booked", hour: hourOf(/O horário de (.*?) continua marcado/.exec(content)?.[1]) };
  if (/A remarcação foi aprovada: .* passou de .* para /.test(content)) return { status: "booked", hour: hourOf(/ para ([^.]*)\.$/.exec(content)?.[1]) };
  if (/foi aprovado: está marcado para/.test(content)) return { status: "booked", hour: hourOf(/marcado para (.*)$/.exec(content)?.[1]) };
  if (/confirmado em outro horário: /.test(content)) return { status: "booked", hour: hourOf(/outro horário: (.*?)\. Se/.exec(content)?.[1]) };
  if (/foi remarcado: de .* para /.test(content)) return { status: "booked", hour: hourOf(/ para ([^.]*?)\. Se/.exec(content)?.[1]) };
  throw new Error(`texto inesperado: ${content}`);
}

const sameState = (x: State, y: State) => (x.status === "cancelled" && y.status === "cancelled") || (x.status === y.status && x.hour === y.hour);
const label = (s: Seq) =>
  `${s.start}: ${s.acts.map((a, i) => `${a.sym}${a.sym === "U" ? "" : a.notify ? "" : "(q)"}${i < s.deliverAfter.length ? (s.deliverAfter[i] ? " |entrega|" : " ·") : ""}`).join(" ")}`;

// ---------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(start: Start) {
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
  const s = await seedAgenda(t);
  const extra = await t.run(async (ctx) => {
    const now = Date.now();
    const org = (await ctx.db.get(s.orgId))!;
    await ctx.db.patch(s.orgId, { settings: { ...org.settings, demoMode: true } });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId: s.orgId, channel: "whatsapp", provider: "bridge", displayName: "WhatsApp Loja",
      bridgeSessionState: "connected", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(s.conversationId, { channelConfigId: configId, lastInboundAt: now - 3_600_000 });
    await ctx.db.patch(s.contactId, { phone: "5511988887777" });
    const room = await ctx.db.insert("schedResources", {
      organizationId: s.orgId, kind: "room", name: "Sala", capacity: 4, weekly: WEEKDAYS, tags: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, priceCents: 9900,
      requirements: [{ role: "Sala", kind: "room", resourceIds: [room] }], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    // `expired`: o caso opcional do pedido vencido ligado (só o alfabeto B tem o ato `E`).
    await ctx.db.insert("schedSettings", { organizationId: s.orgId, customerNotices: { ack: { by: s.admin.memberId, at: now }, expired: true }, updatedAt: now });
    const aiId = await ctx.db.insert("teamMembers", { organizationId: s.orgId, name: "IA", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now });
    return { serviceId, aiId };
  });
  const admin = t.withIdentity(identityOf(s.admin));
  const booked = await admin.mutation(api.schedulingMutations.bookAppointment, {
    organizationId: s.orgId, serviceId: extra.serviceId, startTime: at(T0), contactId: s.contactId, conversationId: s.conversationId,
  });
  const id = booked.appointmentIds[0];
  if (start === "pending") await t.run((ctx) => ctx.db.patch(id, { status: "pending_approval" }));
  let proposal: Id<"schedAppointments"> | undefined;
  if (start === "proposal" || start === "original") {
    const r = (await t.mutation(internal.schedulingMutations.internalBookAppointment, {
      organizationId: s.orgId, serviceId: extra.serviceId, startTime: at(PROPOSED), contactId: s.contactId, conversationId: s.conversationId,
      actor: { type: "ai", memberId: extra.aiId, conversationId: s.conversationId }, origin: "ai", rescheduleOfId: id,
    } as never)) as { ok: boolean; status?: string; appointmentId?: Id<"schedAppointments"> };
    if (!r.ok || r.status !== "pending_approval") throw new Error("proposta não criada");
    proposal = r.appointmentId!;
  }
  return { ...s, admin, id, proposal, aiId: extra.aiId };
}

/** `refusal`: a mensagem da recusa da agenda (sequência inválida); só as de `EXPECTED_REFUSALS` são aceitas. */
type Outcome = { valid: boolean; violations: string[]; refusal?: string };

const refusalOf = (e: unknown): string =>
  e instanceof ConvexError ? (typeof e.data === "string" ? e.data : JSON.stringify(e.data)) : e instanceof Error ? e.message : String(e);

/**
 * Cada sequência tem o seu `convexTest`, mas os timers falsos são GLOBAIS: entrega agendada (`runAfter`) que sobra quando
 * a sequência acaba (sobretudo a recusada no meio, que sai pelo `catch`) dispararia no `runAllTimers` da PRÓXIMA, contra o
 * banco antigo ("Write outside of transaction"). Por isso toda sequência termina drenando o agendador e sem timer vivo.
 */
async function runSequence(seq: Seq): Promise<Outcome> {
  try {
    return await runSequenceBody(seq);
  } finally {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    if (vi.getTimerCount() !== 0) throw new Error(`${label(seq)}: ${vi.getTimerCount()} timer(s) vivo(s) no fim da sequência`);
  }
}

async function runSequenceBody(seq: Seq): Promise<Outcome> {
  const s = await setup(seq.start);
  const violations: string[] = [];
  const isProposal = seq.start === "proposal";
  let live: Id<"schedAppointments"> = isProposal ? s.proposal! : s.id;
  const undoStack: { kind: "R" | "S"; newId?: Id<"schedAppointments">; prevId?: Id<"schedAppointments"> }[] = [];
  let known: State = isProposal
    ? { status: "pending", hour: PROPOSED }
    : { status: seq.start === "original" ? "booked" : (seq.start as Status), hour: T0 };
  let seen = 0;
  let lastSentAtStep = -1;
  /** Último momento em que o cliente ficou sabendo (mensagem, ou "não avisar" = outro meio). */
  let lastInformed: { step: number; byQuiet: boolean } = { step: -1, byQuiet: false };
  const undosAfterSend: { step: number; alerted: boolean }[] = [];
  const effective: Act[] = [];
  let windowHasAct = false;

  const stateOf = async (): Promise<State> => {
    const a = (await t.run((ctx) => ctx.db.get(live)))!;
    const expiredPending = a.status === "pending_approval" && a.needsAttention?.code === "proposal_expired";
    if (isProposal && (a.status === "cancelled" || expiredPending)) {
      // Recusa da proposta: o cliente fica com o horário original, se ele segue ativo.
      const o = (await t.run((ctx) => ctx.db.get(s.id)))!;
      if (o.status === "scheduled" || o.status === "confirmed") return { status: "booked", hour: hourOfTime(o.startTime) };
    }
    // Pedido comum vencido: a vaga saiu, para o cliente o pedido não vale mais.
    if (!isProposal && expiredPending) return { status: "cancelled", hour: hourOfTime(a.startTime) };
    const status: Status = a.status === "pending_approval" ? "pending" : a.status === "cancelled" ? "cancelled" : "booked";
    return { status, hour: hourOfTime(a.startTime) };
  };
  const deliver = async (step: number): Promise<number> => {
    vi.setSystemTime(Date.now() + 11_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const current = await stateOf();
    const msgs = (await t.run(async (ctx) => ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).collect()))
      .filter((m) => (m.metadata as { schedNotice?: unknown } | undefined)?.schedNotice !== undefined)
      .sort((x, y) => x._creationTime - y._creationTime);
    const fresh = msgs.slice(seen);
    seen = msgs.length;
    for (const m of fresh) {
      const d = describedBy(m.content);
      if (d.status === "cancelled") {
        if (current.status !== "cancelled") violations.push(`(1) mensagem "${m.content}" contradiz o estado ${JSON.stringify(current)}`);
        // Com o pedido de remarcação ainda em aberto, o horário MARCADO que o cliente conhece é o original.
        const expectedCited = isProposal && known.status === "pending" ? T0 : known.hour;
        if (d.citedHour !== expectedCited) violations.push(`(1) cancelamento cita ${d.citedHour}:00, o cliente conhecia ${JSON.stringify(known)}`);
      } else if (!sameState(d, current)) {
        violations.push(`(1) mensagem "${m.content}" contradiz o estado ${JSON.stringify(current)}`);
      }
      // Nunca repete o que o cliente já sabe (mensagem anterior ou "não avisar" = outro meio): pega duas mensagens iguais.
      if (sameState(known, d)) violations.push(`(1) mensagem repete o que o cliente já sabe ${JSON.stringify(known)}: "${m.content}"`);
      known = d;
      lastSentAtStep = step;
      lastInformed = { step, byQuiet: false };
    }
    // Janela com ato e último ato em vigor "não avisar": nada sai e o cliente passa a conhecer o estado atual (outro meio).
    const top = effective[effective.length - 1];
    if (windowHasAct && top && !top.notify) {
      if (fresh.length > 0) violations.push(`(2) último ato em vigor era "não avisar" e saiu mensagem`);
      known = current;
      lastInformed = { step, byQuiet: true };
    }
    windowHasAct = false;
    return fresh.length;
  };

  try {
    for (let i = 0; i < seq.acts.length; i++) {
      const a = seq.acts[i];
      const notifyCustomer = a.notify;
      if (a.sym === "X") {
        // Ato do CLIENTE sobre a proposta (a IA cancela a pedido dele e a resposta da IA SAI na conversa): no alfabeto C
        // não muda o que ele sabe do original nem entra na história da equipe; no B (só a proposta) ele passa a conhecer o
        // estado atual (pendência da revisão do #227: aprovar e, antes do envio, a IA cancelar não pode repetir o cancelamento).
        await t.mutation(internal.schedulingMutations.internalCancelAppointment, {
          organizationId: s.orgId, appointmentId: s.proposal!, actor: { type: "ai", memberId: s.aiId, conversationId: s.conversationId }, byClass: "ai",
        } as never);
        await t.run(async (ctx) => {
          const now = Date.now();
          await ctx.db.insert("messages", {
            organizationId: s.orgId, conversationId: s.conversationId, direction: "outbound", senderType: "ai", senderId: s.aiId,
            content: "Pronto, cancelei.", contentType: "text", isInternal: false, createdAt: now + 1,
          } as never);
        });
        if (isProposal) {
          known = await stateOf();
          lastInformed = { step: i, byQuiet: false };
        }
        if (i < seq.deliverAfter.length) {
          if (seq.deliverAfter[i]) await deliver(i);
          else vi.setSystemTime(Date.now() + 2_000);
        }
        continue;
      }
      if (a.sym === "E") {
        // O job vence o pedido pelo prazo (ator `system`/`job`): a vaga sai (proposta: o original continua). O relógio anda
        // 1 s antes (`proposalHoldSince + holdMs <= now`): no MESMO milissegundo do pedido/desfazer o job não vence, e isso
        // NÃO é recusa da agenda ("não venceu" fica fora de `EXPECTED_REFUSALS`: falha o teste).
        vi.setSystemTime(Date.now() + 1_000);
        const r = await t.mutation(internal.schedulingJobs.internalExpireProposalItem, { organizationId: s.orgId, appointmentId: isProposal ? s.proposal! : live, now: Date.now(), holdMs: 1 });
        if (!r.expired) throw new Error("não venceu");
      } else if (a.sym === "R+" || a.sym === "R0") {
        const hour = a.sym === "R0" ? T0 : NEW_HOURS[seq.acts.slice(0, i).filter((x) => x.sym === "R+").length];
        const r = await s.admin.mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: live, startTime: at(hour), notifyCustomer });
        undoStack.push({ kind: "R", newId: r.appointmentId, prevId: live });
        live = r.appointmentId;
      } else if (a.sym === "C") {
        await s.admin.mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: live, notifyCustomer });
        undoStack.push({ kind: "S" });
      } else if (a.sym === "A") {
        await s.admin.mutation(api.schedulingMutations.setAppointmentStatus, { organizationId: s.orgId, appointmentId: live, to: "scheduled", notifyCustomer });
        undoStack.push({ kind: "S" });
      } else {
        const state = await s.admin.query(api.schedulingCustomerNotices.getUndoNoticeState, { organizationId: s.orgId, appointmentId: live });
        undosAfterSend.push({ step: i, alerted: state?.customerAlreadyNotified !== undefined });
        const u = undoStack.pop()!;
        if (u.kind === "R") {
          await s.admin.mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [u.newId!] });
          live = u.prevId!;
        } else {
          await s.admin.mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: live });
        }
      }
      if (a.sym === "U") effective.pop();
      else {
        effective.push(a);
        windowHasAct = true;
      }
      if (i < seq.deliverAfter.length) {
        if (seq.deliverAfter[i]) await deliver(i);
        else vi.setSystemTime(Date.now() + 2_000);
      }
    }
  } catch (e) {
    return { valid: false, violations: [], refusal: refusalOf(e) };
  }

  const knownBeforeFinal = known;
  const finalState = await stateOf();
  const sentAtEnd = await deliver(seq.acts.length);
  // (3) estado final igual ao conhecido: a última entrega não manda nada.
  if (sameState(finalState, knownBeforeFinal) && sentAtEnd > 0) violations.push(`(3) estado final igual ao conhecido e saiu mensagem`);
  // (2) o último ato em vigor pediu aviso: o cliente conhece o estado final (salvo desfazer depois da última mensagem, com alerta).
  const lastReal = effective[effective.length - 1];
  if (lastReal?.notify && !sameState(known, finalState)) {
    // A diferença veio de um desfazer DEPOIS do último momento em que o cliente ficou sabendo: por mensagem (a prévia do
    // desfazer alertava a equipe) ou por outro meio ("não avisar": a equipe que avisou desfaz e combina de novo).
    const excused = undosAfterSend.some((u) => u.step > lastInformed.step && lastInformed.step >= 0 && (u.alerted || lastInformed.byQuiet));
    if (!excused) violations.push(`(2) cliente conhece ${JSON.stringify(known)}, estado final ${JSON.stringify(finalState)}`);
  }
  // (4) nenhuma linha pendente.
  const pending = await t.run(async (ctx) =>
    (await ctx.db.query("schedCustomerNotices").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.orgId)).collect()).filter((r) => r.status === "pending")
  );
  if (pending.length > 0) violations.push(`(4) ${pending.length} linha(s) pendente(s)`);
  return { valid: true, violations };
}

const CHAIN = [
  ...generate<ChainModel>("booked", { status: "booked", hour: T0, undo: null, used: 0 }, chainNext, chainApply, 4),
  ...generate<ChainModel>("pending", { status: "pending", hour: T0, undo: null, used: 0 }, chainNext, chainApply, 4),
];
const PROPOSAL = generate<ProposalModel>("proposal", { p: "pending", undoTo: null }, proposalNext, proposalApply, 4);
const ORIGINAL = generate<OriginalModel>("original", { o: "booked", x: false, undo: false }, originalNext, originalApply, 4);
const CHUNKS = 8;
/** Sequências válidas por bloco (a agenda recusa as demais). Mudou o alfabeto ou a poda: atualize aqui e no PR. */
const VALID_PER_CHUNK = [901, 901, 901, 901, 902, 901, 900, 900];

/**
 * Recusas da agenda que tornam uma sequência inválida (o gerador poda pelo modelo abstrato; o que ele não poda e a porta
 * recusa tem de estar AQUI, com o motivo). Qualquer outra exceção (erro de código, "não venceu", validação) FALHA o teste:
 * nunca mais "qualquer exceção = sequência inválida".
 */
const EXPECTED_REFUSALS: RegExp[] = [
  // Cadeia, `pending`: desfazer a APROVAÇÃO pela porta de status (`canUndo` recusa ativo → pendente; o produto não desfaz
  // aprovação por aqui). O modelo abstrato oferece `U` depois de `A`: a porta recusa, desde antes dos acertos.
  /^"Não há o que desfazer neste agendamento\."$/,
];

async function runAll(seqs: Seq[], pick: (i: number) => boolean) {
  const failures: string[] = [];
  const refusals = new Map<string, number>();
  let valid = 0;
  for (let i = 0; i < seqs.length; i++) {
    if (!pick(i)) continue;
    const r = await runSequence(seqs[i]);
    if (!r.valid) {
      const why = r.refusal ?? "(sem motivo)";
      refusals.set(why, (refusals.get(why) ?? 0) + 1);
      if (!EXPECTED_REFUSALS.some((re) => re.test(why))) failures.push(`${label(seqs[i])} → recusa inesperada: ${why}`);
      continue;
    }
    valid++;
    for (const v of r.violations) failures.push(`${label(seqs[i])} → ${v}`);
  }
  if (process.env.SEQ_DUMP) console.log(JSON.stringify([...refusals.entries()]), failures.length, JSON.stringify(failures.filter((f) => !f.includes("recusa inesperada")).slice(0, 40)));
  return { failures, valid };
}

describe("sequências de atos na janela de entrega (exaustivo, até 4 atos)", () => {
  test("gerador: quantidade de sequências percorridas", () => {
    expect(CHAIN.length).toBe(7779);
    expect(PROPOSAL.length).toBe(PROPOSAL_GENERATED);
    expect(ORIGINAL.length).toBe(ORIGINAL_GENERATED);
  });

  for (let c = 0; c < CHUNKS; c++) {
    test(
      `cadeia, bloco ${c + 1}/${CHUNKS}: invariantes (1) a (4) em toda sequência válida`,
      async () => {
        const { failures, valid } = await runAll(CHAIN, (i) => i % CHUNKS === c);
        expect(failures.slice(0, 15)).toEqual([]);
        expect(valid).toBe(VALID_PER_CHUNK[c]);
      },
      1_200_000
    );
  }

  test(
    "proposta de remarcação pendente: invariantes (1) a (4) em toda sequência válida",
    async () => {
      const { failures, valid } = await runAll(PROPOSAL, () => true);
      expect(failures.slice(0, 15)).toEqual([]);
      expect(valid).toBe(PROPOSAL_VALID);
    },
    1_200_000
  );

  test(
    "original + proposta pendente (equipe cancela o original, IA cancela a proposta a pedido do cliente): invariantes (1) a (4)",
    async () => {
      const { failures, valid } = await runAll(ORIGINAL, () => true);
      expect(failures.slice(0, 15)).toEqual([]);
      expect(valid).toBe(ORIGINAL_VALID);
    },
    1_200_000
  );
});

const PROPOSAL_GENERATED = 468;
const PROPOSAL_VALID = 468;
const ORIGINAL_GENERATED = 215;
const ORIGINAL_VALID = 215;
