/// <reference types="vite/client" />
/**
 * Agenda: prazo do sinal (`schedSettings.deposit`), pela porta e pelas tools reais da IA. Pessoa nova segura a vaga por N minutos; sem
 * comprovante (imagem ou arquivo) na conversa, a vaga é solta. Cliente da casa e pedido da equipe nunca entram aqui.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { type AiSeed, AI_NOW, aiAt, customerSpoke, seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";
import { cancelAppointmentCore, setAppointmentStatusCore } from "./lib/schedBookingOps";
import { updateSchedSettingsCore } from "./lib/schedConfigOps";
import { setHouseClientCore } from "./lib/houseClientOps";
import { undoAppointmentStatusCore } from "./lib/schedBookingOps";
import { detectUnbackedBookingClaim, knownTime } from "./lib/schedClaimGuard";
import { bookedResult, proposedResult, whatToSayDecided, whatToSayFor } from "./lib/schedAttendantTools";
import { isReceiptMedia } from "./lib/schedDepositOps";
import * as ai from "./schedulingAi";
import * as config from "./schedulingConfig";
import * as scheduling from "./scheduling";
import * as deposit from "./schedulingDeposit";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const MIN = 60_000;
type Who = AiSeed["ana"];
type Dep = NonNullable<Doc<"schedSettings">["deposit"]>;

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AI_NOW);
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

async function seed(dep: Dep | null = { holdMin: 30, from: AI_NOW - 1 }) {
  const s = await seedAiAgenda(t);
  await t.run(async (ctx) => {
    const org = (await ctx.db.get(s.organizationId))!;
    await ctx.db.patch(s.organizationId, { settings: { ...org.settings, demoMode: true } });
    await ctx.db.patch(s.configId, { provider: "bridge", bridgeSessionState: "connected" });
    const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!;
    await ctx.db.patch(doc._id, { ...(dep ? { deposit: dep } : {}), customerNotices: { ack: { by: s.adminId, at: AI_NOW }, expired: true } });
  });
  return s;
}
const run = (s: AiSeed, who: Who) => ({ organizationId: s.organizationId, agentMemberId: s.agentId, conversationId: who.conversationId });

/** Busca, a oferta sai, o cliente responde. Devolve o primeiro código. */
async function offer(s: AiSeed, who: Who, args: Record<string, unknown> = {}): Promise<string> {
  const out = await t.mutation(internal.schedulingAi.internalFindAvailableTimes, { ...run(s, who), argsJson: JSON.stringify({ service: "Consulta", dateRef: "2026-06-15", ...args }) });
  const code = /^(h\d+) — /m.exec(out.result.resultado ?? "")?.[1];
  expect(code, JSON.stringify(out.result)).toBeTruthy();
  await t.run(async (ctx) => {
    const st = (await ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", who.conversationId)).first())!;
    await ctx.db.patch(st._id, { offers: st.offers.map((o) => ({ ...o, shownAt: Date.now() })) });
  });
  vi.setSystemTime(Date.now() + 5_000);
  await customerSpoke(t, who.conversationId, Date.now());
  return code!;
}
async function bookCode(s: AiSeed, who: Who, code: string, extra: Record<string, unknown> = {}, mode?: "preview") {
  const out = await t.mutation(internal.schedulingAi.internalBookOfferedTime, { ...run(s, who), argsJson: JSON.stringify({ offer: code, ...extra }), ...(mode ? { mode } : {}) });
  assertMatchesReturns(out, ai.internalBookOfferedTime);
  return out;
}
const request = async (s: AiSeed, who: Who = s.ana, extra: Record<string, unknown> = {}, find: Record<string, unknown> = {}) => {
  const out = await bookCode(s, who, await offer(s, who, find), extra);
  expect(out.result.status, JSON.stringify(out.result)).not.toBe("erro");
  return { out, a: (await rows()).find((a) => a.contactId === who.contactId && !!a.createdAt && a.createdAt === Date.now())! };
};
const rows = () => t.run((ctx) => ctx.db.query("schedAppointments").collect());
const get = (id: Id<"schedAppointments">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const allocations = () => t.run((ctx) => ctx.db.query("schedAllocations").collect());
const notifications = (reason: string) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => (n.data as { reason?: string } | undefined)?.reason === reason));
const outbound = (who: Who) =>
  t.run(async (ctx) => (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", who.conversationId)).collect()).filter((m) => m.direction === "outbound").map((m) => m.content));
/** Anda o relógio disparando o que estava agendado. */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await t.finishInProgressScheduledFunctions();
  await vi.advanceTimersByTimeAsync(1);
  await t.finishInProgressScheduledFunctions();
}
async function receive(s: AiSeed, who: Who, contentType: "text" | "image" | "file" | "audio", extra: Record<string, unknown> = {}) {
  await t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId, leadId: who.leadId, channel: "whatsapp", channelConfigId: s.configId,
    content: contentType === "text" ? "paguei" : "arquivo", contentType, skipAiEnqueue: true, ...extra,
  });
  await advance(10);
}
const actor = async (s: AiSeed) => ({ type: "human" as const, member: (await t.run((ctx) => ctx.db.get(s.adminId)))!, via: "app" as const });
const approve = async (s: AiSeed, id: Id<"schedAppointments">) => {
  const who = await actor(s);
  await t.run(async (ctx) => {
    await setAppointmentStatusCore(ctx, { appointment: (await ctx.db.get(id))!, actor: who, to: "scheduled", now: Date.now() });
  });
};
const patchSettings = async (s: AiSeed, patch: Record<string, unknown>) =>
  t.run(async (ctx) => {
    const org = (await ctx.db.get(s.organizationId))!;
    const member = (await ctx.db.get(s.adminId))!;
    await updateSchedSettingsCore(ctx, { organizationId: org._id, member, patch, now: Date.now(), via: "settings" } as never);
  });

describe("prazo do sinal: pedido de pessoa nova", () => {
  test("desligado: nada muda (sem campo, sem tarefa, texto de sempre)", async () => {
    const s = await seed(null);
    const { a, out } = await request(s);
    expect(a.deposit).toBeUndefined();
    expect(out.result.resultado).toMatch(/aguardando confirmação da equipe\.$/);
    const ctxBlock = await t.query(internal.schedulingAi.internalContextBlock, { ...run(s, s.ana), now: Date.now() });
    expect(ctxBlock).not.toHaveProperty("deposit");
    await advance(12 * 60 * MIN);
    expect((await get(a._id)).needsAttention).toBeUndefined();
  });

  test("sem comprovante, a vaga cai aos N minutos, o cliente é avisado com o texto do sinal e a equipe também; repetir não muda nada", async () => {
    const s = await seed();
    const { a, out } = await request(s);
    expect(a.status).toBe("pending_approval");
    expect(a.deposit).toEqual({ newPeople: 1, dueAt: a.createdAt + 30 * MIN });
    expect(out.result.resultado).toContain("a vaga fica segura por 30 minutos, até você enviar aqui o comprovante do sinal");
    await advance(29 * MIN);
    expect((await get(a._id)).needsAttention).toBeUndefined();
    await advance(MIN + 100);
    const after = await get(a._id);
    expect(after.needsAttention?.code).toBe("proposal_expired");
    expect(after.deposit?.expiredAt).toBeDefined();
    expect(await allocations()).toHaveLength(0);
    await advance(MIN);
    expect((await outbound(s.ana)).filter((x) => x.includes("O comprovante do sinal não chegou a tempo"))).toHaveLength(1);
    const again = await t.mutation(internal.schedulingDeposit.internalDue, { appointmentId: a._id });
    assertMatchesReturns(again, deposit.internalDue);
    expect(again).toBe("noop");
    expect((await get(a._id)).deposit?.expiredAt).toBe(after.deposit?.expiredAt);
  });

  test.each(["image", "file"] as const)("comprovante (%s) depois do pedido: não vence e a equipe é avisada uma vez", async (kind) => {
    const s = await seed();
    const { a } = await request(s);
    await advance(10 * MIN);
    await receive(s, s.ana, kind);
    await receive(s, s.ana, kind);
    expect((await get(a._id)).deposit?.receiptAt).toBeDefined();
    await advance(60 * MIN);
    expect((await get(a._id)).needsAttention).toBeUndefined();
    expect(await notifications("deposit_receipt")).toHaveLength(1);
    expect(await allocations()).not.toHaveLength(0);
  });

  test("comprovante mandado ANTES do pedido vale (até 15 minutos); mais velho não", async () => {
    const s = await seed();
    const code = await offer(s, s.ana);
    await receive(s, s.ana, "image");
    const out = await bookCode(s, s.ana, code);
    expect(out.result.resultado).toContain("a equipe confere o comprovante");
    const a = (await rows())[0];
    expect(a.deposit?.receiptAt).toBeDefined();
    await advance(60 * MIN);
    expect((await get(a._id)).needsAttention).toBeUndefined();

    await receive(s, s.bia, "image");
    await advance(16 * MIN);
    const b = await request(s, s.bia);
    expect(b.a.deposit?.receiptAt).toBeUndefined();
  });

  test("'paguei' em texto, áudio, figurinha e vídeo não seguram a vaga", async () => {
    const s = await seed();
    const { a } = await request(s);
    await receive(s, s.ana, "text");
    await receive(s, s.ana, "audio");
    await receive(s, s.ana, "image", { metadata: { bridgeType: "sticker" } });
    await receive(s, s.ana, "file", { metadata: { bridgeType: "video" } });
    expect((await get(a._id)).deposit?.receiptAt).toBeUndefined();
    await advance(31 * MIN);
    expect((await get(a._id)).needsAttention?.code).toBe("proposal_expired");
  });

  test("equipe aprova, ou recusa e desfaz, antes do prazo: o prazo não derruba mais nada", async () => {
    const s = await seed();
    const { a } = await request(s);
    await approve(s, a._id);
    await advance(31 * MIN);
    expect((await get(a._id)).status).toBe("scheduled");

    const { a: b } = await request(s, s.bia);
    await advance(MIN);
    const who = await actor(s);
    await t.run(async (ctx) => {
      await cancelAppointmentCore(ctx, { appointment: (await ctx.db.get(b._id))!, actor: who, byClass: "staff", reason: "x", now: Date.now() });
    });
    await advance(10_000);
    await t.run(async (ctx) => {
      await undoAppointmentStatusCore(ctx, { appointment: (await ctx.db.get(b._id))!, actor: who, now: Date.now() } as never);
    });
    expect((await get(b._id)).status).toBe("pending_approval");
    await advance(40 * MIN);
    expect((await get(b._id)).needsAttention).toBeUndefined();
  });

  test("recusado no meio do prazo: nada vence depois", async () => {
    const s = await seed();
    const { a } = await request(s);
    const who = await actor(s);
    await t.run(async (ctx) => {
      await cancelAppointmentCore(ctx, { appointment: (await ctx.db.get(a._id))!, actor: who, byClass: "staff", reason: "x", now: Date.now() });
    });
    await advance(31 * MIN);
    expect((await get(a._id)).deposit?.expiredAt).toBeUndefined();
  });

  test("comprovante depois de a vaga cair: não remarca sozinho, avisa a equipe uma vez", async () => {
    const s = await seed();
    const { a } = await request(s);
    await advance(31 * MIN);
    await receive(s, s.ana, "image");
    await receive(s, s.ana, "image");
    const after = await get(a._id);
    expect(after.deposit?.lateReceiptAt).toBeDefined();
    expect(after.deposit?.receiptAt).toBeUndefined();
    expect(after.needsAttention?.code).toBe("proposal_expired");
    expect(await allocations()).toHaveLength(0);
    expect(await rows()).toHaveLength(1);
    expect(await notifications("deposit_receipt_late")).toHaveLength(1);
  });

  test("tarefa perdida: o job horário é a rede, e respeita o comprovante", async () => {
    const s = await seed();
    const { a } = await request(s);
    const { a: b } = await request(s, s.bia);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.bia.conversationId, leadId: s.bia.leadId, direction: "inbound", senderType: "contact",
        content: "x", contentType: "image", isInternal: false, createdAt: Date.now(),
      });
    });
    vi.setSystemTime(Date.now() + 2 * 60 * MIN);
    await t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.organizationId, now: Date.now() });
    // o relógio saltou sem disparar as tarefas: só o job rodou
    expect((await get(a._id)).deposit?.expiredAt).toBeDefined();
    expect((await get(b._id)).needsAttention).toBeUndefined();
    expect((await get(b._id)).deposit?.receiptAt).toBeDefined();
  });

  test("opção desligada no meio: o pedido vivo não cai; religada, só vale para pedido novo", async () => {
    const s = await seed();
    const { a } = await request(s);
    await advance(MIN);
    await patchSettings(s, { deposit: { holdMin: null, remindMin: null } });
    await advance(MIN);
    await patchSettings(s, { deposit: { holdMin: 30, remindMin: null } });
    await advance(60 * MIN);
    expect((await get(a._id)).needsAttention).toBeUndefined();
  });

  test("canal desconectado: a vaga cai do mesmo jeito; a mensagem fica registrada como não enviada", async () => {
    const s = await seed();
    const { a } = await request(s);
    await t.run((ctx) => ctx.db.patch(s.configId, { bridgeSessionState: "logged_out" }));
    await advance(32 * MIN);
    expect((await get(a._id)).deposit?.expiredAt).toBeDefined();
    expect((await outbound(s.ana)).filter((x) => x.includes("sinal"))).toHaveLength(0);
    const notices = await t.run((ctx) => ctx.db.query("schedCustomerNotices").collect());
    expect(notices.map((n) => n.status)).not.toContain("sent");
    expect(notices).toHaveLength(1);
  });
});

describe("lembrete do sinal", () => {
  test("sai uma vez, no minuto pedido, com a hora limite", async () => {
    const s = await seed({ holdMin: 30, remindMin: 20, from: AI_NOW - 1 });
    const { a } = await request(s);
    await advance(19 * MIN);
    expect(await outbound(s.ana)).toHaveLength(0);
    await advance(MIN + 5_000);
    const [text, ...rest] = await outbound(s.ana);
    expect(rest).toHaveLength(0);
    expect(text).toMatch(/ainda está aguardando o comprovante do sinal\. Envie a imagem ou o arquivo por aqui até as 09:30/);
    expect(await t.mutation(internal.schedulingDeposit.internalRemind, { appointmentId: a._id })).toBe("noop");
  });
  test("com comprovante, decisão da equipe ou sem o aceite dos avisos, não sai", async () => {
    const s = await seed({ holdMin: 30, remindMin: 20, from: AI_NOW - 1 });
    await request(s);
    await receive(s, s.ana, "image");
    const { a: b } = await request(s, s.bia);
    await approve(s, b._id);
    await advance(25 * MIN);
    expect((await outbound(s.ana)).filter((x) => x.includes("comprovante"))).toHaveLength(0);
    expect((await outbound(s.bia)).filter((x) => x.includes("comprovante"))).toHaveLength(0);
  });
  test("organização sem o aceite: nenhum lembrete", async () => {
    const s = await seed({ holdMin: 30, remindMin: 20, from: AI_NOW - 1 });
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!;
      await ctx.db.patch(doc._id, { customerNotices: undefined });
    });
    await request(s);
    await advance(35 * MIN);
    expect(await outbound(s.ana)).toHaveLength(0);
  });
});

describe("cliente da casa", () => {
  const mark = async (s: AiSeed, house: boolean) => {
    await t.run(async (ctx) => {
      await setHouseClientCore(ctx, { contact: (await ctx.db.get(s.ana.contactId))!, house, source: "staff", actor: (await ctx.db.get(s.adminId))!, now: Date.now() });
    });
  };
  test("marcado pela equipe ou com atendimento concluído: não paga e não vence", async () => {
    const s = await seed();
    await mark(s, true);
    const { a, out } = await request(s);
    expect(a.deposit).toBeUndefined();
    expect(out.result.resultado).not.toContain("sinal");
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(a._id))!;
      await ctx.db.insert("schedAppointments", { ...rest, contactId: s.bia.contactId, conversationId: s.bia.conversationId, leadId: s.bia.leadId, status: "completed", startTime: aiAt(9, 0, 1), endTime: aiAt(10, 0, 1), idempotencyKey: undefined });
    });
    expect((await request(s, s.bia)).a.deposit).toBeUndefined();
  });

  test("palavra do cliente DESLIGADA: nunca pergunta, e dizer que já veio não livra", async () => {
    const s = await seed();
    const { a } = await request(s, s.ana, { newPeople: 0 });
    expect(a.deposit?.newPeople).toBe(1);
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toBeUndefined();
  });

  test("palavra do cliente LIGADA: sem a resposta nada é registrado; 'já vim' marca o contato e não cobra; 'primeira vez' cobra", async () => {
    const s = await seed({ holdMin: 30, trustClientWord: true, from: AI_NOW - 1 });
    const code = await offer(s, s.ana);
    const ask = await bookCode(s, s.ana, code);
    expect(ask.result).toMatchObject({ status: "erro", error: "falta_saber_se_ja_veio" });
    expect(await rows()).toHaveLength(0);
    // a prévia do rascunho não escreve a marca
    expect((await bookCode(s, s.ana, code, { newPeople: 0 }, "preview")).result.status).toBe("proposto_para_aprovacao_humana");
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toBeUndefined();
    const ok = await bookCode(s, s.ana, code, { newPeople: 0 });
    expect(ok.control.booked).toBe("pending");
    expect((await rows())[0].deposit).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toMatchObject({ source: "ai" });
    expect((await request(s, s.bia, { newPeople: 1 })).a.deposit?.newPeople).toBe(1);
  });

  test("oferta consultada para 1 não registra 2: recusa sem gravar, pergunta quantas são e só então consulta de novo (simulação de 29/12)", async () => {
    const s = await seed({ holdMin: 30, trustClientWord: true, from: AI_NOW - 1 });
    const code = await offer(s, s.ana);
    for (const mode of ["preview", undefined] as const) {
      const out = await bookCode(s, s.ana, code, { newPeople: 2 }, mode);
      expect(out.result).toMatchObject({ status: "erro", error: "oferta_para_menos_pessoas" });
      expect(out.result.proximo_passo).toMatch(/a conversa cita 2.*Quantas pessoas vão ser atendidas.*Só se ele disser 2 ou mais/);
    }
    // "0 novas" não contradiz a oferta, mas o cliente falou em grupo depois dela
    const said = await t.mutation(internal.schedulingAi.internalBookOfferedTime, { ...run(s, s.ana), argsJson: JSON.stringify({ offer: code, newPeople: 0 }), groupSaid: true });
    expect(said.result).toMatchObject({ error: "oferta_para_menos_pessoas" });
    expect(await rows()).toHaveLength(0);
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toBeUndefined();
    expect((await bookCode(s, s.ana, code, { newPeople: 1 })).control.booked).toBe("pending");
  });

  test("grupo: só a linha principal leva o sinal, o contato da casa não conta, e a vaga cai para todos", async () => {
    const s = await seed({ holdMin: 30, trustClientWord: true, from: AI_NOW - 1 });
    await mark(s, true);
    const { out } = await request(s, s.ana, { newPeople: 2 }, { service: "Massagem casal", people: 2 });
    expect(out.result.resultado).toContain("por 30 minutos");
    const all = await rows();
    expect(all).toHaveLength(2);
    expect(all.map((a) => a.deposit?.newPeople)).toEqual([1, undefined]);
    await advance(31 * MIN);
    expect((await rows()).every((a) => a.needsAttention?.code === "proposal_expired")).toBe(true);
    expect(await allocations()).toHaveLength(0);
  });

  test("tela: contacts.setHouseClient liga e desliga com auditoria; quem não edita contato é recusado", async () => {
    const s = await seed();
    const as = t.withIdentity({ subject: `${s.adminUserId}|sess` });
    expect(await as.mutation(api.contacts.setHouseClient, { contactId: s.ana.contactId, house: true })).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toMatchObject({ source: "staff", by: s.adminId });
    await as.mutation(api.contacts.setHouseClient, { contactId: s.ana.contactId, house: false });
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toBeUndefined();
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((x) => x.entityId === s.ana.contactId));
    expect(audits).toHaveLength(2);
    await expect(t.mutation(api.contacts.setHouseClient, { contactId: s.ana.contactId, house: true })).rejects.toThrow();
  });
});

describe("configuração e contexto", () => {
  test("faixas, lembrete antes do prazo e carimbo `from` só na transição", async () => {
    const s = await seed(null);
    await expect(patchSettings(s, { deposit: { holdMin: 4, remindMin: null } })).rejects.toThrow(/prazo do sinal/);
    await expect(patchSettings(s, { deposit: { holdMin: 30, remindMin: 30 } })).rejects.toThrow(/antes do fim do prazo/);
    await patchSettings(s, { deposit: { holdMin: 30, remindMin: 15, trustClientWord: true } });
    const doc = () => t.run((ctx) => ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first());
    const from = (await doc())!.deposit!.from;
    expect(from).toBe(Date.now());
    vi.setSystemTime(Date.now() + MIN);
    await patchSettings(s, { deposit: { holdMin: 40, remindMin: 15 } });
    expect((await doc())!.deposit).toEqual({ holdMin: 40, remindMin: 15, trustClientWord: true, from });
    const view = await t.withIdentity({ subject: `${s.adminUserId}|sess` }).query(api.schedulingConfig.getConfig, { organizationId: s.organizationId, closuresFrom: "2026-06-12" });
    assertMatchesReturns(view, config.getConfig);
    expect(view!.settings.deposit).toEqual({ holdMin: 40, remindMin: 15, trustClientWord: true });
  });

  test("contexto da IA: diz se é da casa, o prazo do pedido vivo, o comprovante, e o que caiu", async () => {
    const s = await seed();
    const block = async () => {
      const b = await t.query(internal.schedulingAi.internalContextBlock, { ...run(s, s.ana), now: Date.now() });
      assertMatchesReturns(b, ai.internalContextBlock);
      return b!;
    };
    expect((await block()).deposit).toEqual({ trust: false, house: false, minutes: 30 });
    const { a } = await request(s);
    const waiting = (await block()).upcoming[0];
    expect(waiting.deposit).toMatchObject({ receipt: false });
    expect(whatToSayFor(waiting)).toMatch(/Se o cliente só ESCREVER que pagou, peça o comprovante/);
    await advance(31 * MIN);
    const gone = (await block()).decided[0];
    expect(gone.noReceipt).toEqual({ late: false });
    expect(whatToSayDecided(gone)).toMatch(/requestHandoff/);
    await receive(s, s.ana, "image");
    expect(whatToSayDecided((await block()).decided[0])).toMatch(/não prometa este horário/);
    expect((await get(a._id)).status).toBe("pending_approval");
  });

  test("o filtro da IA deixa passar as frases do sinal e continua barrando a confirmação", async () => {
    const start = aiAt(10);
    const st = {
      now: AI_NOW, tz: "America/Sao_Paulo", existing: [], booked: [{ ...knownTime(start, "America/Sao_Paulo"), status: "pending" as const }], offered: [knownTime(start, "America/Sao_Paulo")],
      serviceNames: ["Consulta"], resourceNames: ["Dra. Helena"],
    } as unknown as Parameters<typeof detectUnbackedBookingClaim>[1];
    const label = "segunda-feira, 15/06, às 10:00";
    const quote = (r: { proximo_passo?: string; resultado?: string }) => r.resultado ?? "";
    for (const text of [
      quote(bookedResult("pending", label, false, { deposit: { newPeople: 1, minutes: 30, receipt: false } })),
      quote(bookedResult("pending", label, false, { people: 2, deposit: { newPeople: 2, minutes: 30, receipt: false } })),
      quote(bookedResult("pending", label, false, { deposit: { newPeople: 1, minutes: 30, receipt: true } })),
      `Seu pedido para ${label} está aguardando a equipe. A vaga fica segura por 30 minutos, até você enviar o comprovante do sinal aqui.`,
      "Para a equipe conferir, me envie o comprovante do sinal como imagem ou arquivo, por favor.",
      "Recebi o comprovante! A equipe vai conferir e confirma por aqui.",
      "Você já veio aqui antes ou é a primeira vez?",
    ]) expect(detectUnbackedBookingClaim(text, st), text).toBeNull();
    expect(detectUnbackedBookingClaim(`Recebi o comprovante, seu horário de ${label} está confirmado!`, st)).not.toBeNull();
    expect(proposedResult(label, { deposit: { newPeople: 1, minutes: 30, receipt: false } }).proximo_passo).toContain("30 minutos");
  });

  test("detalhe na tela: estado do sinal, também pelo irmão do grupo, e o valor lido só para quem vê a conversa", async () => {
    const s = await seed();
    await request(s, s.ana, {}, { service: "Massagem casal", people: 2 });
    await receive(s, s.ana, "image");
    const [main, sib] = await rows();
    await t.run((ctx) => ctx.db.patch(main.deposit!.receiptMessageId ?? (null as never), { metadata: { vision: { status: "done", tipo: "comprovante", fields: { valor: "R$ 100,00" } } } }));
    const as = t.withIdentity({ subject: `${s.adminUserId}|sess` });
    for (const id of [main._id, sib._id]) {
      const d = await as.query(api.scheduling.getAppointment, { appointmentId: id });
      assertMatchesReturns(d, scheduling.getAppointment);
      expect(d!.depositInfo).toMatchObject({ newPeople: 2, amount: "R$ 100,00" });
    }
  });
});

describe("achados da revisão", () => {
  const job = (s: AiSeed) => t.mutation(internal.schedulingJobs.internalOutcomePendingOrg, { organizationId: s.organizationId, now: Date.now() });
  const decline = async (s: AiSeed, id: Id<"schedAppointments">, byClass: "staff" | "client" = "staff") => {
    const who = await actor(s);
    await t.run(async (ctx) => {
      await cancelAppointmentCore(ctx, { appointment: (await ctx.db.get(id))!, actor: who, byClass, reason: "x", now: Date.now() });
    });
  };
  const undo = async (s: AiSeed, id: Id<"schedAppointments">) => {
    const who = await actor(s);
    return await t.run(async (ctx) => await undoAppointmentStatusCore(ctx, { appointment: (await ctx.db.get(id))!, actor: who, now: Date.now() }));
  };

  test("prazo geral ligado: não solta pedido com comprovante nem dentro do prazo do sinal, também em grupo", async () => {
    const s = await seed({ holdMin: 120, from: AI_NOW - 1 });
    await patchSettings(s, { approval: { holdHours: 1 } });
    await request(s, s.ana, {}, { service: "Massagem casal", people: 2 });
    await advance(61 * MIN);
    await job(s);
    expect((await rows()).some((a) => a.needsAttention)).toBe(false);
    await receive(s, s.ana, "image");
    await advance(3 * 60 * MIN);
    await job(s);
    expect((await rows()).some((a) => a.needsAttention)).toBe(false);
    expect(await allocations()).not.toHaveLength(0);
  });

  test("vencido por outro motivo sem comprovante: o que chega depois ainda chama a equipe", async () => {
    const s = await seed();
    const { a } = await request(s);
    await advance(MIN);
    await decline(s, a._id);
    await advance(MIN);
    expect(await undo(s, a._id)).toMatchObject({ ok: true });
    await patchSettings(s, { approval: { holdHours: 1 } });
    await advance(61 * MIN);
    await job(s);
    expect((await get(a._id)).deposit?.expiredAt).toBeDefined();
    await receive(s, s.ana, "image");
    expect(await notifications("deposit_receipt_late")).toHaveLength(1);
  });

  test("API oficial e Instagram/Messenger: figurinha, vídeo e curtida não seguram; imagem e documento seguram", () => {
    for (const metadata of [{ whatsappType: "sticker" }, { whatsappType: "video" }, { metaType: "video" }, { metaType: "ig_reel" }, { metaType: "like_heart" }, { metaType: "sticker" }]) {
      expect(isReceiptMedia({ contentType: "image", metadata }), JSON.stringify(metadata)).toBe(false);
      expect(isReceiptMedia({ contentType: "file", metadata })).toBe(false);
    }
    for (const metadata of [{ whatsappType: "image" }, { whatsappType: "document" }, { metaType: "image" }, { bridgeType: "document" }, undefined]) expect(isReceiptMedia({ contentType: "image", metadata })).toBe(true);
  });

  test("vencido, recusado e desfeito: volta como pedido vivo, e o comprovante atrasado vira o dele", async () => {
    const s = await seed();
    const { a } = await request(s);
    await advance(31 * MIN);
    await receive(s, s.ana, "image");
    expect((await get(a._id)).deposit?.lateReceiptAt).toBeDefined();
    await decline(s, a._id);
    await advance(MIN);
    await undo(s, a._id);
    const back = await get(a._id);
    expect(back.needsAttention).toBeUndefined();
    expect(back.deposit?.expiredAt).toBeUndefined();
    expect(back.deposit?.lateReceiptAt).toBeUndefined();
    expect(back.deposit?.receiptAt).toBeDefined();
  });

  test("recusado e desfeito no prazo: não vence, a tela sabe disso, e o comprovante seguinte é registrado", async () => {
    const s = await seed();
    const { a } = await request(s);
    const as = t.withIdentity({ subject: `${s.adminUserId}|sess` });
    const info = async () => {
      const d = await as.query(api.scheduling.getAppointment, { appointmentId: a._id });
      assertMatchesReturns(d, scheduling.getAppointment);
      return d!.depositInfo!;
    };
    expect((await info()).noDeadline).toBeUndefined();
    await advance(MIN);
    await decline(s, a._id);
    await advance(MIN);
    await undo(s, a._id);
    expect((await info()).noDeadline).toBe(true);
    await receive(s, s.ana, "image");
    expect((await get(a._id)).deposit?.receiptAt).toBeDefined();
    expect(await notifications("deposit_receipt")).toHaveLength(1);
  });

  test("'já vim aqui' não fura 'primeira visita com aprovação'; a marca da equipe sim", async () => {
    const s = await seed({ holdMin: 30, trustClientWord: true, from: AI_NOW - 1 });
    await t.run(async (ctx) => {
      const doc = (await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first())!;
      await ctx.db.patch(doc._id, { ai: { ...doc.ai, book: "auto", autoAck: { by: s.adminId, at: AI_NOW }, firstVisitNeedsApproval: true } });
      await setHouseClientCore(ctx, { contact: (await ctx.db.get(s.bia.contactId))!, house: true, source: "staff", actor: (await ctx.db.get(s.adminId))!, now: Date.now() });
    });
    const { a } = await request(s, s.ana, { newPeople: 0 });
    expect(a).toMatchObject({ status: "pending_approval" });
    expect(a.deposit).toBeUndefined();
    expect((await request(s, s.bia)).a.status).toBe("scheduled");
  });

  test("opção desligada no meio: a IA não promete mais prazo", async () => {
    const s = await seed();
    await request(s);
    await patchSettings(s, { deposit: { holdMin: null, remindMin: null } });
    const b = await t.query(internal.schedulingAi.internalContextBlock, { ...run(s, s.ana), now: Date.now() });
    expect(b!.upcoming[0].deposit).toBeUndefined();
  });

  test("mesmo código depois de vencer: não diz que o pedido segue registrado", async () => {
    const s = await seed();
    const code = await offer(s, s.ana);
    await bookCode(s, s.ana, code);
    await advance(31 * MIN);
    const again = await bookCode(s, s.ana, code);
    expect(again.result.status).toBe("erro");
    expect(again.control.booked).toBeUndefined();
  });

  test("desistiu e pediu outro horário: o comprovante já enviado vale para o novo", async () => {
    const s = await seed();
    const { a } = await request(s);
    await receive(s, s.ana, "image");
    await advance(20 * MIN);
    await decline(s, a._id, "client");
    const next = await request(s);
    expect(next.a._id).not.toBe(a._id);
    expect(next.a.deposit?.receiptAt).toBe((await get(a._id)).deposit?.receiptAt);
  });

  test("pedido antigo vencido e outro novo: a imagem é só do novo", async () => {
    const s = await seed();
    const { a } = await request(s);
    await advance(31 * MIN);
    const next = await request(s);
    await receive(s, s.ana, "image");
    expect((await get(next.a._id)).deposit?.receiptAt).toBeDefined();
    expect((await get(a._id)).deposit?.lateReceiptAt).toBeUndefined();
    expect(await notifications("deposit_receipt_late")).toHaveLength(0);
  });

  test("marca tirada pela equipe não volta pela palavra do cliente", async () => {
    const s = await seed({ holdMin: 30, trustClientWord: true, from: AI_NOW - 1 });
    const as = t.withIdentity({ subject: `${s.adminUserId}|sess` });
    await as.mutation(api.contacts.setHouseClient, { contactId: s.ana.contactId, house: true });
    await as.mutation(api.contacts.setHouseClient, { contactId: s.ana.contactId, house: false });
    expect((await request(s, s.ana, { newPeople: 0 })).a.deposit?.newPeople).toBe(1);
    expect((await t.run((ctx) => ctx.db.get(s.ana.contactId)))!.houseClient).toBeUndefined();
  });
});
