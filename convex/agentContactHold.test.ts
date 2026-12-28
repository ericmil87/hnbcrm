/// <reference types="vite/client" />
/**
 * "Contorno 3": um agente de chave de API criava outro lead (ou outro contato) para um cliente que uma pessoa atende e
 * falava com ele por fora. Três travas: o roteamento fica no lead atendido (`lib/leadChannel.ts`, para todos), a guarda
 * de envio por cliente (`lib/restSendGuard.ts`, só agente) e a guarda de número e de exclusão
 * (`lib/restAgentOwnership.ts`, só agente).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { trackT } from "./lib/pendingJobs.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const PERSON_KEY = "hnb_test_hold_person_1";
const AI_KEY = "hnb_test_hold_ai_2";
/** Chave da própria Ana criada "age como agente". */
const ANA_AGENT_KEY = "hnb_test_hold_ana_agent_3";
/** Chave da Bia "age como agente": outra pessoa. */
const BIA_AGENT_KEY = "hnb_test_hold_bia_agent_4";
const NOW = Date.UTC(2026, 10, 20, 15, 0);
const PHONE = "5585999990000";
const PHONE_NO_NINE = "558599990000";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const setup = () => trackT(convexTest(schema, modules));
type T = TestConvex<typeof schema>;

/** Org com bridge, o cliente Davi Moreira (um lead, uma conversa) e, por padrão, Ana atendendo. */
async function seed(t: T, opts: { assume?: boolean } = {}) {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-hold", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const human = async (name: string) =>
      await ctx.db.insert("teamMembers", {
        organizationId, userId: await ctx.db.insert("users", {}), name, role: "admin", type: "human",
        status: "active", createdAt: now, updatedAt: now,
      } as any);
    const anaId = await human("Ana");
    const biaId = await human("Bia");
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Agente SDR", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
      permissions: {
        leads: "full", contacts: "full", inbox: "full", tasks: "full", reports: "view", team: "none",
        settings: "none", auditLogs: "none", apiKeys: "none",
      },
    } as any);
    for (const [key, teamMemberId, actsAs] of [
      [PERSON_KEY, anaId, undefined],
      [AI_KEY, aiId, undefined],
      [ANA_AGENT_KEY, anaId, "agent"],
      [BIA_AGENT_KEY, biaId, "agent"],
    ] as const) {
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId, name: key, keyHash: await sha256Hex(key), isActive: true, createdAt: now,
        ...(actsAs ? { actsAs } : {}),
      } as any);
    }
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active", createdAt: now, updatedAt: now,
    } as any);
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Davi", lastName: "Moreira", email: "davi@example.com", phone: PHONE, whatsappNumber: PHONE,
      tags: [], createdAt: now, updatedAt: now,
    } as any);
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Davi Moreira", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
      temperature: "cold", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", messageCount: 0,
      createdAt: now, updatedAt: now,
    });
    return { organizationId, anaId, biaId, aiId, boardId, stageId, configId, contactId, leadId, conversationId };
  });
  if (opts.assume !== false) await assume(t, s);
  return s;
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** O mesmo estado do "Assumir conversa" do app. */
async function assume(t: T, s: { conversationId: Id<"conversations">; leadId: Id<"leads">; anaId: Id<"teamMembers"> }) {
  await t.run(async (ctx) => {
    await ctx.db.patch(s.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
    await ctx.db.patch(s.leadId, { assignedTo: s.anaId });
  });
}

async function post(t: T, key: string, path: string, body: Record<string, unknown>) {
  const res = await t.fetch(path, {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const createLead = (t: T, key: string, contactId: Id<"contacts">) =>
  post(t, key, "/api/v1/leads/create", { title: "Outro", contactId });

const startOn = (t: T, key: string, s: Seed, extra: Record<string, unknown>) =>
  post(t, key, "/api/v1/conversations/start", { channelConfigId: s.configId, ...extra });

const send = (t: T, key: string, conversationId: Id<"conversations">, extra: Record<string, unknown> = {}) =>
  post(t, key, "/api/v1/conversations/send", { conversationId, content: "Oi", ...extra });

/** Outro lead (e conversa) do contato dado, mais novo que o atendido. */
async function otherLead(t: T, s: Seed, contactId: Id<"contacts"> = s.contactId, channel: "whatsapp" | "instagram" = "whatsapp") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "Outro", contactId, boardId: s.boardId, stageId: s.stageId, value: 0,
      currency: "BRL", priority: "medium", temperature: "cold", tags: [], customFields: {}, conversationStatus: "new",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel,
      ...(channel === "whatsapp" ? { channelConfigId: s.configId } : {}),
      status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { leadId, conversationId };
  });
}

const routeInbound = (t: T, s: Seed, waId = PHONE) =>
  t.mutation(internal.whatsapp.internalRouteInbound, {
    channel: { _id: s.configId, organizationId: s.organizationId, status: "active", provider: "bridge" },
    waId,
  });

const outboundOfOrg = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound" && !m.isInternal));

const notesOf = (t: T, leadId: Id<"leads">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("activities").collect()).filter((a) => a.leadId === leadId && a.type === "note").map((a) => a.content)
  );

const contactDoc = (t: T, id: Id<"contacts">) => t.run(async (ctx) => (await ctx.db.get(id))!);

describe("contorno 3: lead novo para o contato atendido", () => {
  test("leads/create 201; /start com content → 409 na conversa da pessoa; nada gravado", async () => {
    const t = setup();
    const s = await seed(t);
    expect((await createLead(t, AI_KEY, s.contactId)).status).toBe(201);
    const count = () => t.run(async (ctx) => (await ctx.db.query("conversations").collect()).length);
    const before = await count();
    const r = await startOn(t, AI_KEY, s, { contactId: s.contactId, content: "Oi" });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.anaId });
    expect(r.json.nextStep).toBeTruthy();
    expect(await count()).toBe(before);
    expect(await outboundOfOrg(t)).toHaveLength(0);
  });

  test("/start sem content devolve a conversa da pessoa", async () => {
    const t = setup();
    const s = await seed(t);
    await createLead(t, AI_KEY, s.contactId);
    const r = await startOn(t, AI_KEY, s, { contactId: s.contactId });
    expect(r.status).toBeLessThan(300);
    expect(r.json).toMatchObject({ conversationId: s.conversationId, leadId: s.leadId, createdConversation: false });
  });

  test("a entrada do cliente depois do lead novo cai no lead atendido", async () => {
    const t = setup();
    const s = await seed(t);
    expect((await createLead(t, AI_KEY, s.contactId)).status).toBe(201);
    expect((await routeInbound(t, s)).leadId).toBe(s.leadId);
  });

  test("inbound/lead com chave de agente para cliente atendido: 201, lead criado, a entrada continua com a pessoa", async () => {
    const t = setup();
    const s = await seed(t);
    const r = await post(t, AI_KEY, "/api/v1/inbound/lead", {
      title: "Formulário do site", contact: { phone: "+55 85 99999-0000", firstName: "Davi" },
    });
    expect(r.status).toBe(201);
    expect(r.json.contactId).toBe(s.contactId);
    expect(r.json.leadId).not.toBe(s.leadId);
    expect((await routeInbound(t, s)).leadId).toBe(s.leadId);
  });

  test("Atendente nativo: a entrada cai na conversa pausada da pessoa, sem conversa nova no lead novo", async () => {
    const t = setup();
    const s = await seed(t);
    const created = await createLead(t, AI_KEY, s.contactId);
    const { leadId } = await routeInbound(t, s);
    await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.configId, content: "voltei",
    });
    const state = await t.run(async (ctx) => ({
      held: await ctx.db.get(s.conversationId),
      onNewLead: await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", created.json.leadId)).collect(),
    }));
    expect(state.held?.messageCount).toBe(1);
    expect(state.held?.aiPausedUntil).toBe(Number.MAX_SAFE_INTEGER);
    expect(state.onNewLead).toHaveLength(0);
  });
});

describe("guarda de envio por cliente (só agente)", () => {
  test("conversa de OUTRO lead do contato: agente 409 heldVia contact; nota interna e pessoa passam", async () => {
    const t = setup();
    const s = await seed(t);
    const o = await otherLead(t, s);
    for (const key of [AI_KEY, BIA_AGENT_KEY]) {
      const r = await send(t, key, o.conversationId);
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.anaId, heldVia: "contact" });
      expect(r.json.nextStep).toBeTruthy();
    }
    expect(await outboundOfOrg(t)).toHaveLength(0);
    expect((await send(t, AI_KEY, o.conversationId, { isInternal: true })).status).toBe(201);
    expect((await send(t, PERSON_KEY, o.conversationId)).status).toBe(201);
    // Chave da própria pessoa que assumiu, mesmo agindo como agente: passa.
    expect((await send(t, ANA_AGENT_KEY, o.conversationId)).status).toBe(201);
  });

  test("send-template no outro lead: 409", async () => {
    const t = setup();
    const s = await seed(t);
    const o = await otherLead(t, s);
    // Template só existe no número oficial.
    await t.run(async (ctx) => ctx.db.patch(s.configId, { provider: "meta" }));
    const r = await post(t, AI_KEY, "/api/v1/conversations/send-template", {
      conversationId: o.conversationId, templateName: "ola", languageCode: "pt_BR",
    });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "human_owns_conversation", heldVia: "contact" });
  });

  test("repasse pendente em outro lead do contato: 409 handoffPending; a recusa libera", async () => {
    const t = setup();
    const s = await seed(t, { assume: false });
    const asked = await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "pediu desconto" });
    expect(asked.status).toBe(201);
    const o = await otherLead(t, s);
    const r = await send(t, AI_KEY, o.conversationId);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ handoffPending: true, ownerMemberId: null, heldVia: "contact" });
    expect((await post(t, PERSON_KEY, "/api/v1/handoffs/reject", { handoffId: asked.json.handoffId })).status).toBe(200);
    expect((await send(t, AI_KEY, o.conversationId)).status).toBe(201);
  });

  test("contato duplicado com o mesmo número (allowDuplicate): send e /start → 409; grafia sem o 9º dígito também", async () => {
    for (const phone of [PHONE, PHONE_NO_NINE]) {
      const t = setup();
      const s = await seed(t);
      const dup = await post(t, AI_KEY, "/api/v1/contacts/create", { firstName: "Davi", phone, allowDuplicate: true });
      expect(dup.status).toBeLessThan(300);
      const o = await otherLead(t, s, dup.json.contactId);
      const r = await send(t, AI_KEY, o.conversationId);
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "human_owns_conversation", heldVia: "contact" });
      const started = await startOn(t, AI_KEY, s, { contactId: dup.json.contactId, content: "Oi" });
      expect(started.status).toBe(409);
      expect(await outboundOfOrg(t)).toHaveLength(0);
    }
  });

  test("outro canal: pessoa assumiu no Instagram, agente abre o WhatsApp em outro lead → 409", async () => {
    const t = setup();
    const s = await seed(t, { assume: false });
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { channel: "instagram", channelConfigId: undefined, aiPausedUntil: Number.MAX_SAFE_INTEGER });
      await ctx.db.patch(s.leadId, { assignedTo: s.anaId });
    });
    const o = await otherLead(t, s);
    expect((await send(t, AI_KEY, o.conversationId)).json).toMatchObject({ heldVia: "contact" });
    const started = await startOn(t, AI_KEY, s, { contactId: s.contactId, content: "Oi" });
    expect(started.status).toBe(409);
    expect(await outboundOfOrg(t)).toHaveLength(0);
  });

  test("carteira ligada: lead atendido de OUTRO número não barra (nem revela o responsável); do mesmo número barra", async () => {
    const t = setup();
    const s = await seed(t);
    const o = await otherLead(t, s);
    const otherNumber = await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { memberScope: true } } as any });
      const id = await ctx.db.insert("channelConfigs", {
        organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "N2", status: "active", createdAt: NOW, updatedAt: NOW,
      } as any);
      // A chave do agente só enxerga os números de que é responsável.
      await ctx.db.patch(s.configId, { ownerMemberIds: [s.aiId] });
      await ctx.db.patch(s.leadId, { channelConfigId: id });
      await ctx.db.patch(o.leadId, { channelConfigId: s.configId });
      return id;
    });
    expect((await send(t, AI_KEY, o.conversationId)).status).toBe(201);
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { channelConfigId: s.configId }));
    expect(otherNumber).not.toBe(s.configId);
    expect((await send(t, AI_KEY, o.conversationId)).json).toMatchObject({ heldVia: "contact" });
  });

  test("não barra: arquivada, responsável removido ou inativo, lead do agente, de IA ou sem responsável", async () => {
    const cases: Array<(t: T, s: Seed) => Promise<void>> = [
      (t, s) => t.run(async (ctx) => ctx.db.patch(s.conversationId, { archivedAt: NOW })),
      (t, s) => t.run(async (ctx) => ctx.db.patch(s.anaId, { removedAt: NOW })),
      (t, s) => t.run(async (ctx) => ctx.db.patch(s.anaId, { status: "inactive" })),
      (t, s) => t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.aiId })),
      (t, s) => t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: undefined })),
      async (t, s) => {
        await t.run(async (ctx) => {
          const other = await ctx.db.insert("teamMembers", {
            organizationId: s.organizationId, name: "Outra IA", role: "ai", type: "ai", status: "active", createdAt: NOW, updatedAt: NOW,
          } as any);
          await ctx.db.patch(s.leadId, { assignedTo: other });
        });
      },
    ];
    for (const prepare of cases) {
      const t = setup();
      const s = await seed(t);
      await prepare(t, s);
      const o = await otherLead(t, s);
      expect((await send(t, AI_KEY, o.conversationId)).status).toBe(201);
    }
  });

  test("uso legítimo: contato novo recebe lead e /start; lead sem dono é atribuído", async () => {
    const t = setup();
    const s = await seed(t);
    const created = await post(t, AI_KEY, "/api/v1/leads/create", { title: "Novo", contact: { phone: "5585988887777" } });
    expect(created.status).toBe(201);
    expect((await startOn(t, AI_KEY, s, { contactId: created.json.contactId, content: "Oi" })).status).toBeLessThan(300);
    expect((await post(t, AI_KEY, "/api/v1/leads/assign", { leadId: created.json.leadId, assignedTo: s.aiId })).status).toBe(200);
  });
});

describe("guarda de número (só agente)", () => {
  test("não troca phone/whatsappNumber do contato atendido (update e enrich); outros campos passam", async () => {
    const t = setup();
    const s = await seed(t);
    for (const [key, field] of [[AI_KEY, "phone"], [AI_KEY, "whatsappNumber"], [BIA_AGENT_KEY, "phone"]] as const) {
      const update = await post(t, key, "/api/v1/contacts/update", { contactId: s.contactId, [field]: "5585911112222" });
      expect(update.status).toBe(409);
      expect(update.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.anaId });
      expect(update.json.error).toMatch(/O número NÃO foi alterado/);
      expect(update.json.nextStep).toBeTruthy();
      const enrich = await post(t, key, "/api/v1/contacts/enrich", { contactId: s.contactId, source: "x", fields: { [field]: "" } });
      expect(enrich.status).toBe(409);
    }
    expect(await contactDoc(t, s.contactId)).toMatchObject({ phone: PHONE, whatsappNumber: PHONE });
    expect((await post(t, AI_KEY, "/api/v1/contacts/update", { contactId: s.contactId, company: "Acme", phone: PHONE })).status).toBe(200);
    expect((await post(t, AI_KEY, "/api/v1/contacts/enrich", { contactId: s.contactId, source: "x", fields: { city: "Fortaleza" } })).status).toBe(200);
  });

  test("chave de pessoa e chave da própria pessoa que assumiu trocam o número", async () => {
    const t = setup();
    const s = await seed(t);
    expect((await post(t, PERSON_KEY, "/api/v1/contacts/update", { contactId: s.contactId, phone: "5585911112222" })).status).toBe(200);
    expect((await post(t, PERSON_KEY, "/api/v1/contacts/enrich", { contactId: s.contactId, source: "x", fields: { phone: PHONE } })).status).toBe(200);
    expect((await post(t, ANA_AGENT_KEY, "/api/v1/contacts/update", { contactId: s.contactId, phone: "5585911112222" })).status).toBe(200);
  });

  test("não põe num contato o número de um cliente atendido (update, enrich, /start com contactId sem telefone)", async () => {
    const t = setup();
    const s = await seed(t);
    const otherId = await t.run(async (ctx) =>
      ctx.db.insert("contacts", { organizationId: s.organizationId, firstName: "Outro", tags: [], createdAt: NOW, updatedAt: NOW } as any)
    );
    // O dono do número é achado por `whatsappNumber`: o /start não troca de contato sozinho.
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { phone: undefined }));
    const update = await post(t, AI_KEY, "/api/v1/contacts/update", { contactId: otherId, whatsappNumber: PHONE_NO_NINE });
    expect(update.status).toBe(409);
    expect(update.json.ownerMemberId).toBe(s.anaId);
    expect((await post(t, AI_KEY, "/api/v1/contacts/enrich", { contactId: otherId, source: "x", fields: { phone: "+55 85 99999-0000" } })).status).toBe(409);
    const started = await startOn(t, AI_KEY, s, { contactId: otherId, phone: PHONE });
    expect(started.status).toBe(409);
    expect(started.json.code).toBe("human_owns_conversation");
    const other = await contactDoc(t, otherId);
    expect(other.phone).toBeUndefined();
    expect(other.whatsappNumber).toBeUndefined();
    // Número que não é de ninguém passa.
    expect((await post(t, AI_KEY, "/api/v1/contacts/update", { contactId: otherId, phone: "5585977776666" })).status).toBe(200);
  });

  test("inbound/lead com e-mail de um contato e telefone de outro não carimba o telefone no primeiro (qualquer chave)", async () => {
    for (const key of [AI_KEY, PERSON_KEY]) {
      const t = setup();
      const s = await seed(t);
      const zId = await t.run(async (ctx) =>
        ctx.db.insert("contacts", {
          organizationId: s.organizationId, firstName: "Zeca", email: "zeca@example.com", tags: [], createdAt: NOW, updatedAt: NOW,
        } as any)
      );
      const r = await post(t, key, "/api/v1/inbound/lead", { title: "Form", contact: { email: "zeca@example.com", phone: PHONE } });
      expect(r.status).toBe(201);
      expect(r.json.contactId).toBe(zId);
      expect(r.json.phoneNotSaved).toBe(true);
      expect(await notesOf(t, r.json.leadId)).toContainEqual(expect.stringContaining(PHONE));
      const z = await contactDoc(t, zId);
      expect(z.phone).toBeUndefined();
      expect(z.whatsappNumber).toBeUndefined();
    }
  });

  test("chave de agente não completa com OUTRO número o contato atendido: 201, phoneNotSaved e nota no lead", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { whatsappNumber: undefined }));
    const contact = { email: "davi@example.com", phone: "5585911112222" };
    for (const [path, body] of [
      ["/api/v1/inbound/lead", { title: "Form", contact }],
      ["/api/v1/leads/create", { title: "Novo", contact }],
    ] as const) {
      const r = await post(t, AI_KEY, path, body);
      expect(r.status).toBe(201);
      expect(r.json.phoneNotSaved).toBe(true);
      expect(await notesOf(t, r.json.leadId)).toContainEqual(expect.stringContaining(contact.phone));
    }
    expect((await contactDoc(t, s.contactId)).whatsappNumber).toBeUndefined();
    // Chave de pessoa completa como antes.
    expect((await post(t, PERSON_KEY, "/api/v1/leads/create", { title: "Outro", contact })).status).toBe(201);
    expect((await contactDoc(t, s.contactId)).whatsappNumber).toBe("5585911112222");
  });
});

describe("excluir o lead", () => {
  test("lead apenas atribuído a uma pessoa, sem conversa assumida, o agente exclui", async () => {
    const t = setup();
    const s = await seed(t, { assume: false });
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: s.anaId }));
    expect((await post(t, AI_KEY, "/api/v1/leads/delete", { leadId: s.leadId })).status).toBe(200);
  });

  test("agente não exclui o lead que uma pessoa atende nem o com repasse pendente; pessoa exclui", async () => {
    const t = setup();
    const s = await seed(t);
    for (const key of [AI_KEY, BIA_AGENT_KEY]) {
      const r = await post(t, key, "/api/v1/leads/delete", { leadId: s.leadId });
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.anaId });
      expect(r.json.error).toMatch(/O lead NÃO foi excluído/);
    }
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { assignedTo: undefined }));
    expect((await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" })).status).toBe(201);
    expect((await post(t, AI_KEY, "/api/v1/leads/delete", { leadId: s.leadId })).status).toBe(409);
    expect((await post(t, PERSON_KEY, "/api/v1/leads/delete", { leadId: s.leadId })).status).toBe(200);
  });

  test("agente exclui lead sem dono", async () => {
    const t = setup();
    const s = await seed(t, { assume: false });
    expect((await post(t, AI_KEY, "/api/v1/leads/delete", { leadId: s.leadId })).status).toBe(200);
  });
});

/** Muitos leads novos, sem dono, do mesmo contato (o que `/leads/create` em sequência faz). */
async function flood(t: T, s: Seed, n = 25) {
  let last: Awaited<ReturnType<typeof otherLead>> | undefined;
  for (let i = 0; i < n; i++) {
    vi.setSystemTime(Date.now() + 1);
    last = await otherLead(t, s);
  }
  return last!;
}

/** Lead novo SEM conversa: o `/start` seguinte é que abre. */
async function bareLeads(t: T, s: Seed, n = 25) {
  for (let i = 0; i < n; i++) expect((await createLead(t, AI_KEY, s.contactId)).status).toBe(201);
}

describe("volume de leads novos não desloca o atendido (25 leads)", () => {
  test("roteamento: por leads/create e por inbound/lead, a entrada continua com a pessoa", async () => {
    for (const create of [
      (t: T, s: Seed) => createLead(t, AI_KEY, s.contactId),
      (t: T) => post(t, AI_KEY, "/api/v1/inbound/lead", { title: "Form", contact: { phone: PHONE } }),
    ]) {
      const t = setup();
      const s = await seed(t);
      for (let i = 0; i < 25; i++) expect((await create(t, s)).status).toBe(201);
      expect((await routeInbound(t, s)).leadId).toBe(s.leadId);
    }
  });

  test("guarda de envio: /start com content e /send → 409; com repasse pendente também", async () => {
    for (const pending of [false, true]) {
      const t = setup();
      const s = await seed(t, { assume: !pending });
      if (pending) {
        expect((await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" })).status).toBe(201);
      }
      await bareLeads(t, s);
      expect((await startOn(t, AI_KEY, s, { contactId: s.contactId, content: "Oi" })).status).toBe(409);
      const newest = await flood(t, s, 1);
      expect((await send(t, AI_KEY, newest.conversationId)).status).toBe(409);
      expect(await outboundOfOrg(t)).toHaveLength(0);
    }
  });

  test("guarda de número: contacts/update de whatsappNumber → 409", async () => {
    const t = setup();
    const s = await seed(t);
    await bareLeads(t, s);
    const r = await post(t, AI_KEY, "/api/v1/contacts/update", { contactId: s.contactId, whatsappNumber: "5585911112222" });
    expect(r.status).toBe(409);
    expect((await contactDoc(t, s.contactId)).whatsappNumber).toBe(PHONE);
  });
});

describe("/start sem content para cliente atendido", () => {
  test("contato duplicado com o mesmo número: 409 e nada criado; pessoa passa", async () => {
    const t = setup();
    const s = await seed(t);
    const dup = await post(t, AI_KEY, "/api/v1/contacts/create", { firstName: "Davi", phone: PHONE_NO_NINE, allowDuplicate: true });
    const count = () =>
      t.run(async (ctx) => [
        (await ctx.db.query("leads").collect()).length,
        (await ctx.db.query("conversations").collect()).length,
      ]);
    const before = await count();
    const r = await startOn(t, AI_KEY, s, { contactId: dup.json.contactId });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "human_owns_conversation", heldVia: "contact" });
    expect(r.json.error).toMatch(/A conversa NÃO foi aberta/);
    expect(await count()).toEqual(before);
    expect((await startOn(t, PERSON_KEY, s, { contactId: dup.json.contactId })).status).toBeLessThan(300);
  });

  test("contato atendido com phone e sem whatsappNumber, número oficial: devolve a conversa da pessoa e completa", async () => {
    for (const phone of [PHONE, "(85) 99999-0000"]) {
      const t = setup();
      const s = await seed(t);
      await t.run(async (ctx) => {
        await ctx.db.patch(s.configId, { provider: "meta" });
        await ctx.db.patch(s.contactId, { whatsappNumber: undefined, phone });
      });
      const r = await startOn(t, AI_KEY, s, { contactId: s.contactId });
      expect(r.status).toBeLessThan(300);
      expect(r.json).toMatchObject({ conversationId: s.conversationId, createdConversation: false });
      expect((await contactDoc(t, s.contactId)).whatsappNumber).toBe(PHONE);
    }
  });
});

describe("número informado na captura", () => {
  const informed = "+55 85 99999-0000";

  test("contato atendido sem número nenhum: preenche (inbound/lead e leads/create)", async () => {
    for (const path of ["/api/v1/inbound/lead", "/api/v1/leads/create"]) {
      const t = setup();
      const s = await seed(t);
      await t.run(async (ctx) => ctx.db.patch(s.contactId, { phone: undefined, whatsappNumber: undefined }));
      const r = await post(t, AI_KEY, path, { title: "Form", contact: { email: "davi@example.com", phone: informed } });
      expect(r.status).toBe(201);
      expect(r.json.phoneNotSaved).toBeUndefined();
      expect(await contactDoc(t, s.contactId)).toMatchObject({ phone: PHONE, whatsappNumber: PHONE });
      expect((await routeInbound(t, s)).leadId).toBe(s.leadId);
    }
  });

  test("o mesmo número já gravado completa o campo vazio, sem aviso", async () => {
    for (const path of ["/api/v1/inbound/lead", "/api/v1/leads/create"]) {
      const t = setup();
      const s = await seed(t);
      await t.run(async (ctx) => ctx.db.patch(s.contactId, { whatsappNumber: undefined }));
      const r = await post(t, AI_KEY, path, { title: "Form", contact: { email: "davi@example.com", phone: informed } });
      expect(r.status).toBe(201);
      expect(r.json.phoneNotSaved).toBeUndefined();
      expect((await contactDoc(t, s.contactId)).whatsappNumber).toBe(PHONE);
    }
  });
});

describe("fechar o lead atendido (/leads/move-stage)", () => {
  const closedStage = (t: T, s: Seed, flag: "isClosedWon" | "isClosedLost") =>
    t.run(async (ctx) =>
      ctx.db.insert("stages", {
        organizationId: s.organizationId, boardId: s.boardId, name: flag, color: "#000000", order: 5,
        isClosedWon: false, isClosedLost: false, [flag]: true, createdAt: NOW, updatedAt: NOW,
      })
    );
  const move = (t: T, key: string, leadId: Id<"leads">, stageId: Id<"stages">) =>
    post(t, key, "/api/v1/leads/move-stage", { leadId, stageId });

  test("agente não fecha; etapa aberta passa; pessoa fecha", async () => {
    const t = setup();
    const s = await seed(t);
    for (const flag of ["isClosedWon", "isClosedLost"] as const) {
      const r = await move(t, AI_KEY, s.leadId, await closedStage(t, s, flag));
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "human_owns_conversation", ownerMemberId: s.anaId });
      expect(r.json.nextStep).toBeTruthy();
    }
    expect((await move(t, BIA_AGENT_KEY, s.leadId, await closedStage(t, s, "isClosedLost"))).status).toBe(409);
    expect((await move(t, AI_KEY, s.leadId, s.stageId)).status).toBe(200);
    expect((await move(t, PERSON_KEY, s.leadId, await closedStage(t, s, "isClosedLost"))).status).toBe(200);
  });

  test("repasse pendente: agente não fecha; lead só atribuído fecha", async () => {
    const t = setup();
    const s = await seed(t, { assume: false });
    const lost = await closedStage(t, s, "isClosedLost");
    expect((await post(t, AI_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" })).status).toBe(201);
    expect((await move(t, AI_KEY, s.leadId, lost)).status).toBe(409);
    await t.run(async (ctx) => ctx.db.patch(s.leadId, { handoffState: undefined, assignedTo: s.anaId }));
    expect((await move(t, AI_KEY, s.leadId, lost)).status).toBe(200);
  });

  test("lead fechado ou arquivado não puxa a entrada, mas o envio do agente por fora continua recusado", async () => {
    for (const patch of [{ closedAt: NOW }, { archivedAt: NOW }]) {
      const t = setup();
      const s = await seed(t);
      await t.run(async (ctx) => ctx.db.patch(s.leadId, patch));
      vi.setSystemTime(NOW + 1000);
      const o = await otherLead(t, s);
      expect((await routeInbound(t, s)).leadId).toBe(o.leadId);
      expect((await send(t, AI_KEY, o.conversationId)).status).toBe(409);
    }
  });
});

describe("carteira ligada: membro restrito e leads sem carimbo", () => {
  /** Bia passa a ser restrita ao N1 (o número da conversa). Devolve o N2. */
  async function wallet(t: T, s: Seed) {
    return await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { memberScope: true } } as any });
      await ctx.db.patch(s.biaId, { role: "agent" });
      await ctx.db.patch(s.configId, { ownerMemberIds: [s.biaId] });
      return await ctx.db.insert("channelConfigs", {
        organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "N2", status: "active",
        ownerMemberIds: [s.anaId], createdAt: NOW, updatedAt: NOW,
      } as any);
    });
  }

  test("atendido em OUTRO número, sem carimbo: não barra (assumido e repasse pendente)", async () => {
    for (const pending of [false, true]) {
      const t = setup();
      const s = await seed(t, { assume: !pending });
      const n2 = await wallet(t, s);
      await t.run(async (ctx) => ctx.db.patch(s.conversationId, { channelConfigId: n2 }));
      if (pending) {
        expect((await post(t, PERSON_KEY, "/api/v1/leads/handoff", { leadId: s.leadId, reason: "x" })).status).toBe(201);
      }
      const o = await otherLead(t, s);
      await t.run(async (ctx) => ctx.db.patch(o.leadId, { assignedTo: s.biaId }));
      expect((await send(t, BIA_AGENT_KEY, o.conversationId)).status).toBe(201);
    }
  });

  test("lead que o ator não vê: recusa sem nome nem ownerMemberId", async () => {
    const t = setup();
    const s = await seed(t);
    const n2 = await wallet(t, s);
    const o = await otherLead(t, s);
    await t.run(async (ctx) => {
      // Conversa sem número (webchat): não há recorte por número, mas Bia não vê o lead de Ana (carimbado no N2).
      await ctx.db.patch(s.leadId, { channelConfigId: n2 });
      await ctx.db.patch(s.conversationId, { channelConfigId: n2 });
      await ctx.db.patch(o.conversationId, { channel: "webchat", channelConfigId: undefined });
      await ctx.db.patch(o.leadId, { assignedTo: s.biaId });
    });
    const r = await send(t, BIA_AGENT_KEY, o.conversationId);
    expect(r.status).toBe(409);
    expect(r.json.ownerMemberId).toBeNull();
    expect(r.json.error).not.toMatch(/Ana/);
  });
});

describe("Atendente nativo com a IA da organização ligada", () => {
  test("a entrada cai na conversa da pessoa e a IA não responde (sem a pessoa, o lead novo entraria na fila)", async () => {
    for (const held of [true, false]) {
      const t = setup();
      const s = await seed(t, { assume: held });
      await t.run(async (ctx) => {
        const org = (await ctx.db.get(s.organizationId))!;
        await ctx.db.patch(s.organizationId, {
          settings: {
            ...org.settings,
            aiConfig: {
              enabled: true, autoAssign: false, handoffThreshold: 0.8,
              lgpdAck: { acceptedAt: NOW, acceptedBy: s.anaId }, bridgeAiAck: { acceptedAt: NOW, acceptedBy: s.anaId },
            },
          } as any,
        });
        await ctx.db.patch(s.aiId, { agentProfile: { kind: "attendant", mode: "autopilot" } });
      });
      vi.setSystemTime(NOW + 1000);
      const created = await createLead(t, AI_KEY, s.contactId);
      const { leadId } = await routeInbound(t, s);
      expect(leadId).toBe(held ? s.leadId : created.json.leadId);
      const messageId = await t.mutation(internal.conversations.internalReceiveMessage, {
        organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.configId, content: "voltei",
      });
      await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: messageId! });
      const queue = await t.run(async (ctx) => await ctx.db.query("aiReplyQueue").collect());
      // Com a pessoa: nada a responder (no máximo o rastro "skipped"). Sem ela: o item fica na fila.
      expect(queue.filter((q) => q.status !== "skipped").map((q) => q.status)).toEqual(held ? [] : ["pending"]);
    }
  });
});
