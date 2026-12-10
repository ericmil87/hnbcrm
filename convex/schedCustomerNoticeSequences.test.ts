/// <reference types="vite/client" />
/**
 * Agenda v2, item 8 (rodada 4 do #227): teste EXAUSTIVO da classe "sequências de atos dentro da janela de entrega".
 *
 * Gera toda sequência curta (até 4 atos) sobre UM agendamento (começando marcado ou pedido), alfabeto
 * {remarcar para horário novo, remarcar de volta ao original, cancelar, aprovar} × {avisar, não avisar} + desfazer, com a
 * entrega intercalada em toda posição (depois de cada ato: entrega agora ou próximo ato ainda na janela). Para cada
 * sequência válida confere as invariantes:
 *  (1) toda mensagem descreve o estado no momento do envio, e duas mensagens seguidas nunca descrevem o mesmo estado;
 *  (2) no fim, com tudo entregue: se o último ato que continua valendo (o desfazer tira da história o ato que desfez)
 *      pediu aviso, o que o cliente conhece (o que a última
 *      mensagem disse) é o estado final, EXCETO quando um desfazer posterior a um envio criou a diferença e, antes dele,
 *      `getUndoNoticeState` devolvia `customerAlreadyNotified`;
 *  (3) estado final igual ao conhecido antes da última entrega = a última entrega não manda mensagem;
 *  (4) nenhuma linha fica `pending`.
 * O oráculo lê só o TEXTO das mensagens e o estado dos agendamentos (nunca os campos internos da fila).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** `h:00` em São Paulo (UTC-3) de segunda, 15/06/2026. */
const at = (h: number) => Date.UTC(2026, 5, 15, h + 3, 0);
const T0 = 10;
const NEW_HOURS = [11, 12, 13, 14];
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

type Sym = "R+" | "R0" | "C" | "A" | "U";
type Act = { sym: Sym; notify: boolean };
type Start = "booked" | "pending";
type Seq = { start: Start; acts: Act[]; deliverAfter: boolean[] };
type Status = "pending" | "booked" | "cancelled";
type State = { status: Status; hour: number };

// ---------------------------------------------------------------------------
// Gerador (modelo abstrato só para podar o que a agenda recusa; o que ainda falhar na execução conta como inválido)
// ---------------------------------------------------------------------------

type Model = { status: Status; hour: number; undo: { kind: "R" | "S"; prev: { status: Status; hour: number } } | null; used: number };

function nextActs(m: Model, lastWasUndo: boolean): Act[] {
  const out: Act[] = [];
  const both = (sym: Sym) => out.push({ sym, notify: true }, { sym, notify: false });
  if (m.status !== "cancelled") {
    if (m.used < NEW_HOURS.length) both("R+");
    if (m.hour !== T0) both("R0");
    both("C");
  }
  if (m.status === "pending") both("A");
  if (m.undo && !lastWasUndo) out.push({ sym: "U", notify: true });
  return out;
}

function apply(m: Model, a: Act): Model {
  switch (a.sym) {
    case "R+":
      return { status: "booked", hour: NEW_HOURS[m.used], undo: { kind: "R", prev: { status: m.status, hour: m.hour } }, used: m.used + 1 };
    case "R0":
      return { status: "booked", hour: T0, undo: { kind: "R", prev: { status: m.status, hour: m.hour } }, used: m.used };
    case "C":
      return { ...m, status: "cancelled", undo: { kind: "S", prev: { status: m.status, hour: m.hour } } };
    case "A":
      return { ...m, status: "booked", undo: { kind: "S", prev: { status: m.status, hour: m.hour } } };
    case "U":
      return { ...m, ...m.undo!.prev, undo: null };
  }
}

function generate(maxActs: number): Seq[] {
  const seqs: Seq[] = [];
  const walk = (start: Start, m: Model, acts: Act[]) => {
    if (acts.length > 0) {
      // Entrega intercalada: depois de cada ato menos o último (o fim entrega tudo), agora ou ainda na janela.
      const gaps = acts.length - 1;
      for (let mask = 0; mask < 1 << gaps; mask++) {
        seqs.push({ start, acts: [...acts], deliverAfter: Array.from({ length: gaps }, (_, i) => ((mask >> i) & 1) === 1) });
      }
    }
    if (acts.length === maxActs) return;
    const lastWasUndo = acts.length > 0 && acts[acts.length - 1].sym === "U";
    for (const a of nextActs(m, lastWasUndo)) walk(start, apply(m, a), [...acts, a]);
  };
  walk("booked", { status: "booked", hour: T0, undo: null, used: 0 }, []);
  walk("pending", { status: "pending", hour: T0, undo: null, used: 0 }, []);
  return seqs;
}

// ---------------------------------------------------------------------------
// Oráculo pelo TEXTO
// ---------------------------------------------------------------------------

/** Estado que a mensagem descreve (status e, quando ativo, a hora de destino). */
function describedBy(content: string): State {
  const hourOf = (part: string | undefined) => {
    const m = /às (\d\d):00/.exec(part ?? "");
    if (!m) throw new Error(`hora não encontrada: ${content}`);
    return Number(m[1]);
  };
  if (/foi cancelado/.test(content)) return { status: "cancelled", hour: hourOf(/de (.*?) foi cancelado/.exec(content)?.[1]) };
  if (/^Olá! Não foi possível confirmar/.test(content)) return { status: "cancelled", hour: hourOf(content) };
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
    await ctx.db.insert("schedSettings", { organizationId: s.orgId, customerNotices: { ack: { by: s.admin.memberId, at: now } }, updatedAt: now });
    return { serviceId };
  });
  const admin = t.withIdentity(identityOf(s.admin));
  const booked = await admin.mutation(api.schedulingMutations.bookAppointment, {
    organizationId: s.orgId, serviceId: extra.serviceId, startTime: at(T0), contactId: s.contactId, conversationId: s.conversationId,
  });
  const id = booked.appointmentIds[0];
  if (start === "pending") await t.run((ctx) => ctx.db.patch(id, { status: "pending_approval" }));
  return { ...s, admin, id };
}

type Outcome = { valid: boolean; violations: string[] };

async function runSequence(seq: Seq): Promise<Outcome> {
  const s = await setup(seq.start);
  const violations: string[] = [];
  let live: Id<"schedAppointments"> = s.id;
  const undoStack: { kind: "R" | "S"; newId?: Id<"schedAppointments">; prevId?: Id<"schedAppointments"> }[] = [];
  let known: State = { status: seq.start, hour: T0 };
  let seen = 0;
  let lastMessage: State | null = null;
  let lastSentAtStep = -1;
  /** Desfazeres depois de um envio: o passo e se a prévia do desfazer alertava. */
  const undosAfterSend: { step: number; alerted: boolean }[] = [];

  const stateOf = async (): Promise<State> => {
    const a = (await t.run((ctx) => ctx.db.get(live)))!;
    const status: Status = a.status === "pending_approval" ? "pending" : a.status === "cancelled" ? "cancelled" : "booked";
    return { status, hour: new Date(a.startTime).getUTCHours() - 3 };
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
      // (1) descreve o estado no envio (cancelamento: só o status; o horário citado é o que o cliente conhecia).
      if (d.status === "cancelled" ? current.status !== "cancelled" : !sameState(d, current)) {
        violations.push(`(1) mensagem "${m.content}" contradiz o estado ${JSON.stringify(current)}`);
      }
      if (lastMessage && sameState(lastMessage, d)) violations.push(`(1) duas mensagens seguidas com o mesmo estado: "${m.content}"`);
      lastMessage = d;
      known = d;
      lastSentAtStep = step;
    }
    return fresh.length;
  };

  try {
    for (let i = 0; i < seq.acts.length; i++) {
      const a = seq.acts[i];
      const notifyCustomer = a.notify;
      if (a.sym === "R+" || a.sym === "R0") {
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
        if (lastSentAtStep >= 0) undosAfterSend.push({ step: i, alerted: state?.customerAlreadyNotified !== undefined });
        const u = undoStack.pop()!;
        if (u.kind === "R") {
          await s.admin.mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: [u.newId!] });
          live = u.prevId!;
        } else {
          await s.admin.mutation(api.schedulingMutations.undoAppointmentStatus, { organizationId: s.orgId, appointmentId: live });
        }
      }
      if (i < seq.deliverAfter.length) {
        if (seq.deliverAfter[i]) await deliver(i);
        else vi.setSystemTime(Date.now() + 2_000);
      }
    }
  } catch {
    return { valid: false, violations: [] };
  }

  const knownBeforeFinal = known;
  const finalState = await stateOf();
  const sentAtEnd = await deliver(seq.acts.length);
  // (3) estado final igual ao conhecido: a última entrega não manda nada.
  if (sameState(finalState, knownBeforeFinal) && sentAtEnd > 0) violations.push(`(3) estado final igual ao conhecido e saiu mensagem`);
  // (2) último ato não-desfazer pediu aviso: o cliente conhece o estado final (salvo desfazer depois de envio, com alerta).
  // "Último ato não-desfazer" = o último que continua valendo (o desfazer tira da história o ato que desfez).
  const effective: Act[] = [];
  for (const a of seq.acts) {
    if (a.sym === "U") effective.pop();
    else effective.push(a);
  }
  const lastReal = effective[effective.length - 1];
  if (lastReal?.notify && !sameState(known, finalState)) {
    // A diferença veio de um desfazer DEPOIS da última mensagem (nada saiu depois dele), e a prévia dele alertava.
    const excused = undosAfterSend.some((u) => u.step > lastSentAtStep && u.alerted);
    if (!excused) violations.push(`(2) cliente conhece ${JSON.stringify(known)}, estado final ${JSON.stringify(finalState)}`);
  }
  // (4) nenhuma linha pendente.
  const pending = await t.run(async (ctx) =>
    (await ctx.db.query("schedCustomerNotices").withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.orgId)).collect()).filter((r) => r.status === "pending")
  );
  if (pending.length > 0) violations.push(`(4) ${pending.length} linha(s) pendente(s)`);
  return { valid: true, violations };
}

const ALL = generate(4);
const CHUNKS = 8;

describe("sequências de atos na janela de entrega (exaustivo, até 4 atos)", () => {
  test("gerador: quantidade de sequências percorridas", () => {
    // Registrado no PR. Mudou o alfabeto ou a poda: atualize o número lá.
    expect(ALL.length).toBeGreaterThan(1000);
    console.info(`[sequências] ${ALL.length} geradas (início marcado: ${ALL.filter((s) => s.start === "booked").length}; pedido: ${ALL.filter((s) => s.start === "pending").length})`);
  });

  for (let c = 0; c < CHUNKS; c++) {
    test(
      `bloco ${c + 1}/${CHUNKS}: invariantes (1) a (4) em toda sequência válida`,
      async () => {
        const failures: string[] = [];
        let valid = 0;
        for (let i = c; i < ALL.length; i += CHUNKS) {
          const r = await runSequence(ALL[i]);
          if (!r.valid) continue;
          valid++;
          for (const v of r.violations) failures.push(`${label(ALL[i])} → ${v}`);
        }
        console.info(`[sequências] bloco ${c + 1}: ${valid} válidas`);
        expect(failures.slice(0, 15)).toEqual([]);
      },
      1_200_000
    );
  }
});
