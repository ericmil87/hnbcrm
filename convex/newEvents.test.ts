/// <reference types="vite/client" />
/**
 * Eventos novos da frente M, cada um pelo caminho real que o emite (não pela função de emissão direto): o job de
 * enfileiramento (`internalEnqueueEvent`) agendado pela porta é a prova. Payloads enxutos: ids, sem telefone/e-mail.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { recordCustomerNoticeAudit } from "./lib/schedCustomerNoticeQueue";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 11, 15));
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed(opts: { departments?: boolean } = {}) {
  const t = trackT(convexTest(schema, modules));
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.departments ? { modules: { departments: true } } : {}) },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "admin@exemplo.test" });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const otherId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Bia", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Ana", phone: "5581999992929", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "cold",
      tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("webhooks", {
      organizationId, name: "Tudo", url: "https://example.test/hook", events: ["*"], secret: "segredo", isActive: true, createdAt: now,
    });
    return { organizationId, userId, adminId, otherId, contactId, leadId };
  });
  return { t, asAdmin: t.withIdentity({ subject: `${ids.userId}|s1` }), ...ids };
}

/** Eventos agendados para entrega, na ordem: `[event, payload]`. */
async function emitted(t: T, prefix?: string): Promise<Array<{ event: string; payload: any }>> {
  const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs
    .filter((j) => j.name.includes("internalEnqueueEvent"))
    .map((j) => j.args[0] as { event: string; payload: any })
    .filter((a) => !prefix || a.event.startsWith(prefix));
}

function noPii(payload: unknown) {
  const s = JSON.stringify(payload);
  expect(s).not.toMatch(/\d{8,}/); // telefone inteiro
  expect(s).not.toContain("@exemplo");
}

describe("contact.*", () => {
  test("criar, editar e excluir pela tela emitem created/updated/deleted com ids e nomes de campo", async () => {
    const { t, asAdmin, organizationId } = await seed();
    const contactId = await asAdmin.mutation(api.contacts.createContact, {
      organizationId, firstName: "Caio", phone: "5511988887777", email: "caio@exemplo.test",
    });
    await asAdmin.mutation(api.contacts.updateContact, { contactId, company: "Loja", email: "novo@exemplo.test" });
    await asAdmin.mutation(api.contacts.deleteContact, { contactId });
    const ev = await emitted(t, "contact.");
    expect(ev.map((e) => e.event)).toEqual(["contact.created", "contact.updated", "contact.deleted"]);
    expect(ev[0].payload).toEqual({ contactId, source: "app" });
    expect(ev[1].payload.changedFields).toEqual(expect.arrayContaining(["company", "email"]));
    // Compatível com quem já assinava: `changes`/`previous` continuam no corpo (vazios na edição de campos).
    expect(ev[1].payload).toMatchObject({ changes: {}, previous: {} });
    expect(ev[2].payload).toEqual({ contactId, source: "app" });
    for (const e of ev) noPii(e.payload);
  });

  test("editar sem mudança real não emite contact.updated", async () => {
    const { t, asAdmin, contactId } = await seed();
    await asAdmin.mutation(api.contacts.updateContact, { contactId, firstName: "Ana" });
    expect(await emitted(t, "contact.updated")).toEqual([]);
  });

  test("tirar da supressão emite contact.opted_in sem o telefone inteiro", async () => {
    const { t, asAdmin, organizationId, contactId } = await seed();
    const optOutId = await t.run(async (ctx) =>
      ctx.db.insert("optOuts", { organizationId, phone: "5581999992929", source: "manual", contactId, createdAt: Date.now() })
    );
    await asAdmin.mutation(api.optOuts.removeOptOut, { optOutId });
    const [ev] = await emitted(t, "contact.opted_in");
    expect(ev.payload).toMatchObject({ optOutId, contactId, source: "manual", phoneMasked: "•••••••••2929" });
    noPii(ev.payload);
  });
});

describe("conversation.*", () => {
  test("conversa nova emite conversation.created; arquivar/desarquivar só na troca de estado", async () => {
    const { t, asAdmin, organizationId, leadId } = await seed();
    const conversationId = await t.mutation(internal.conversations.internalCreateConversation, { organizationId, leadId, channel: "whatsapp" });
    const [created] = await emitted(t, "conversation.created");
    expect(created.payload).toMatchObject({ conversationId, kind: "direct", channel: "whatsapp", leadId });

    await asAdmin.mutation(api.conversations.setConversationArchived, { conversationId, archived: true });
    await asAdmin.mutation(api.conversations.setConversationArchived, { conversationId, archived: true });
    await asAdmin.mutation(api.conversations.setConversationArchived, { conversationId, archived: false });
    const ev = (await emitted(t, "conversation.")).filter((e) => e.event !== "conversation.created");
    expect(ev.map((e) => e.event)).toEqual(["conversation.archived", "conversation.unarchived"]);
    expect(ev[0].payload).toMatchObject({ conversationId, leadId });
  });

  test("atribuir responsável emite conversation.assigned com o anterior e o novo", async () => {
    const { t, asAdmin, organizationId, leadId, otherId, adminId } = await seed({ departments: true });
    const conversationId = await t.mutation(internal.conversations.internalCreateConversation, { organizationId, leadId, channel: "whatsapp" });
    await asAdmin.mutation(api.conversationRouting.assignConversation, { conversationId, memberId: otherId });
    await asAdmin.mutation(api.conversationRouting.assignConversation, { conversationId, memberId: otherId }); // sem troca
    const ev = await emitted(t, "conversation.assigned");
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({ conversationId, leadId, oldAssignedTo: null, newAssignedTo: otherId, byMemberId: adminId });
  });
});

describe("message.*", () => {
  async function outbound(t: T, organizationId: Id<"organizations">, leadId: Id<"leads">, extra: Record<string, unknown> = {}) {
    const conversationId = await t.mutation(internal.conversations.internalCreateConversation, { organizationId, leadId, channel: "whatsapp" });
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId, conversationId, leadId, direction: "outbound", senderType: "human", content: "oi", contentType: "text",
        externalId: "wamid.OUT1", isInternal: false, deliveryStatus: "sent", createdAt: Date.now(), ...extra,
      } as any)
    );
    return { conversationId, messageId };
  }
  const subscribeStatus = (t: T, organizationId: Id<"organizations">) =>
    t.run(async (ctx) => {
      await ctx.db.insert("webhooks", {
        organizationId, name: "Recibos", url: "https://example.test/recibos", events: ["message.status_updated"], secret: "segredo", isActive: true, createdAt: Date.now(),
      });
    });

  test("status_updated é opt-in: webhook \"*\" não recebe; send_failed segue normal, motivo mascarado", async () => {
    const { t, organizationId, leadId } = await seed();
    const { conversationId, messageId } = await outbound(t, organizationId, leadId);
    await t.mutation(internal.conversations.internalUpdateDeliveryStatus, { organizationId, externalId: "wamid.OUT1", status: "delivered" });
    await t.mutation(internal.conversations.internalUpdateDeliveryStatus, {
      organizationId, externalId: "wamid.OUT1", status: "failed", errorCode: 131026, errorDetail: "número 5581999992929 não está no WhatsApp",
    });
    const ev = await emitted(t, "message.");
    expect(ev.map((e) => e.event)).toEqual(["message.send_failed"]);
    expect(ev[0].payload).toMatchObject({ messageId, conversationId, leadId, errorCode: 131026 });
    noPii(ev[0].payload);
  });

  test("webhook que lista status_updated pelo nome recebe cada recibo uma vez", async () => {
    const { t, organizationId, leadId } = await seed();
    await subscribeStatus(t, organizationId);
    const { messageId } = await outbound(t, organizationId, leadId);
    await t.mutation(internal.conversations.internalUpdateDeliveryStatus, { organizationId, externalId: "wamid.OUT1", status: "delivered" });
    await t.mutation(internal.conversations.internalUpdateDeliveryStatus, { organizationId, externalId: "wamid.OUT1", status: "delivered" }); // repetido
    const ev = await emitted(t, "message.status_updated");
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ messageId, messageIds: [messageId], status: "delivered" });
  });

  test("recibo por watermark: UM job com messageIds[] de todas as mensagens que subiram", async () => {
    const { t, organizationId, leadId } = await seed();
    await subscribeStatus(t, organizationId);
    const conversationId = await t.mutation(internal.conversations.internalCreateConversation, { organizationId, leadId, channel: "messenger" });
    const ids = await t.run(async (ctx) => {
      const out: Id<"messages">[] = [];
      for (let i = 0; i < 5; i++) {
        out.push(
          await ctx.db.insert("messages", {
            organizationId, conversationId, leadId, direction: "outbound", senderType: "human", content: `m${i}`, contentType: "text",
            isInternal: false, deliveryStatus: "sent", createdAt: Date.now() - 1000 + i,
          })
        );
      }
      return out;
    });
    const raised = await t.mutation(internal.conversations.internalMarkDeliveredUpToWatermark, { conversationId, watermark: Date.now(), status: "read" });
    expect(raised).toBe(5);
    const ev = await emitted(t, "message.status_updated");
    expect(ev).toHaveLength(1);
    expect([...ev[0].payload.messageIds].sort()).toEqual([...ids].sort());
    expect(ev[0].payload).toMatchObject({ conversationId, leadId, status: "read" });
  });

  test("confirmação do envio depois do recibo: não rebaixa nem repete o evento", async () => {
    const { t, organizationId, leadId } = await seed();
    await subscribeStatus(t, organizationId);
    const { messageId } = await outbound(t, organizationId, leadId, { deliveryStatus: undefined, externalId: undefined });
    await t.mutation(internal.whatsapp.internalMarkDispatched, { messageId, wamid: "wamid.X" });
    await t.run(async (ctx) => ctx.db.patch(messageId, { deliveryStatus: "delivered" }));
    await t.mutation(internal.whatsapp.internalMarkDispatched, { messageId, wamid: "wamid.X" }); // repetida/atrasada
    expect((await t.run(async (ctx) => ctx.db.get(messageId)))?.deliveryStatus).toBe("delivered");
    const ev = await emitted(t, "message.status_updated");
    expect(ev.map((e) => e.payload.status)).toEqual(["sent"]);
  });
});

describe("channel.connected", () => {
  test("sessão que volta a conectar emite channel.connected (uma vez, na transição), telefone mascarado", async () => {
    const { t, organizationId } = await seed();
    const configId = await t.run(async (ctx) =>
      ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName: "Loja", bridgeBaseUrl: "https://gw.example.test",
        bridgeInstanceId: "inst_1", bridgeTokenEncrypted: "x", bridgeTokenLast4: "aaaa", bridgeSessionState: "disconnected",
        status: "error", createdAt: Date.now(), updatedAt: Date.now(),
      })
    );
    const check = { configId, ok: true, healthDetail: "Conectado", bridgeSessionState: "connected" as const, bridgePhone: "5511944998753" };
    await t.mutation(internal.channelConfigs.internalRecordHealthCheck, check);
    await t.mutation(internal.channelConfigs.internalRecordHealthCheck, check); // já conectado: nada
    const ev = await emitted(t, "channel.connected");
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ channelConfigId: configId, channel: "whatsapp", provider: "bridge", firstTime: true });
    noPii(ev[0].payload);
  });
});

describe("appointment.customer_notice_failed", () => {
  test("falha do aviso ao cliente emite; escolha de não avisar não emite", async () => {
    const { t, organizationId } = await seed();
    await t.run(async (ctx) => {
      const base = {
        organizationId,
        appointmentId: "appt_1" as any,
        noticeId: "notice_1" as Id<"schedCustomerNotices">,
        event: "cancelled" as const,
        sent: false,
        now: Date.now(),
      };
      await recordCustomerNoticeAudit(ctx, { ...base, reason: "outside_24h_window", channel: "whatsapp" });
      await recordCustomerNoticeAudit(ctx, { ...base, reason: "skipped_by_actor" });
      await recordCustomerNoticeAudit(ctx, { ...base, sent: true });
    });
    const ev = await emitted(t, "appointment.customer_notice_failed");
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ reason: "outside_24h_window", channel: "whatsapp", noticeEvent: "cancelled" });
  });
});
