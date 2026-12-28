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
      const z = await contactDoc(t, zId);
      expect(z.phone).toBeUndefined();
      expect(z.whatsappNumber).toBeUndefined();
    }
  });

  test("chave de agente não completa o whatsappNumber de quem uma pessoa atende (leads/create e inbound/lead seguem 201)", async () => {
    const t = setup();
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.contactId, { whatsappNumber: undefined }));
    const contact = { email: "davi@example.com", phone: "5585911112222" };
    expect((await post(t, AI_KEY, "/api/v1/inbound/lead", { title: "Form", contact })).status).toBe(201);
    expect((await post(t, AI_KEY, "/api/v1/leads/create", { title: "Novo", contact })).status).toBe(201);
    expect((await contactDoc(t, s.contactId)).whatsappNumber).toBeUndefined();
    // Chave de pessoa completa como antes.
    expect((await post(t, PERSON_KEY, "/api/v1/leads/create", { title: "Outro", contact })).status).toBe(201);
    expect((await contactDoc(t, s.contactId)).whatsappNumber).toBe("5585911112222");
  });
});

describe("excluir o lead", () => {
  test("agente não exclui o lead de uma pessoa nem o com repasse pendente; pessoa exclui", async () => {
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
