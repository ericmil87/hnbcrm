/// <reference types="vite/client" />
/**
 * Contatos fora do CRM (PR3-A): Instagram e Messenger, por IDENTIDADE (PSID/IGSID).
 *
 * Linha = (número da Meta, `identity`), `phone` "". Entrada: ingest e eco descartam antes de identidade/contato/lead
 * e de baixar mídia; marcar apaga a identidade e limpa só as conversas daquela identidade naquele número;
 * saída: envio manual e dispatch recusam; listas mostram `kind` sem expor o id da plataforma; zero leitura
 * sem `ignoredCount`.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { IGNORED_IDENTITY_SEND_ERROR } from "./lib/ignoredChats";
import { ignoredIdentityGateArg } from "./lib/ignoredChatsGate";
import { NOT_ALLOWED_ERROR, WHATSAPP_ONLY_ERROR } from "./lib/ignoredChatsOps";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;

const PAGE_ID = "1000000000000001";
const IG_ID = "1000000000000003";
const PSID = "7771110009991"; // identidade que vai sair do CRM
const OTHER = "7771110009992";
const NAME = "Rafaela Quintino";
const HANDLE = "rafa.quintino";

beforeEach(() => {
  vi.useFakeTimers();
  // Sem rede de verdade: o webhook assinante (example.test) e o perfil da Graph respondem 200 vazio.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const drain = async () => await t.finishAllScheduledFunctions(vi.runAllTimers);

async function seed(opts: { on?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Meta",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { metaMessaging: true, privateContacts: opts.on !== false } },
      createdAt: now,
      updatedAt: now,
    } as never);
    const mk = async (name: string, role: "admin" | "agent" | "ai") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const ana = await mk("Ana", "agent");
    const bruno = await mk("Bruno", "agent");
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Proposta enviada", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("webhooks", { organizationId, name: "Assinante", url: "https://example.test/hook", events: ["*"], secret: "segredo-de-teste", isActive: true, createdAt: now });
    const connectionId = await ctx.db.insert("metaConnections", {
      organizationId, authMethod: "facebook_login", tokenKind: "page", tokenEncrypted: "enc:x", tokenLast4: "oken", pageId: PAGE_ID, pageName: "Página",
      igAccountId: IG_ID, scopes: [], authState: "ok", connectedByMemberId: admin.memberId, createdAt: now, updatedAt: now,
    });
    const instagramId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "instagram", displayName: "@conta", status: "active", metaConnectionId: connectionId, instagramAccountId: IG_ID,
      ownerMemberIds: [ana.memberId], createdAt: now, updatedAt: now,
    });
    const messengerId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "messenger", displayName: "Página", status: "active", metaConnectionId: connectionId, messengerPageId: PAGE_ID,
      ownerMemberIds: [ana.memberId], createdAt: now, updatedAt: now,
    });
    const whatsappId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Zap", status: "active", ownerMemberIds: [ana.memberId], createdAt: now, updatedAt: now,
    });
    return { organizationId, admin, ana, bruno, boardId, stageId, connectionId, instagramId, messengerId, whatsappId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/** Identidade + contato + lead + conversa 1:1 do Instagram/Messenger, com mensagens (algumas com blob). */
async function metaPerson(
  s: Seed,
  opts: { configId?: Id<"channelConfigs">; channel?: "instagram" | "messenger"; externalId?: string; n?: number; media?: number } = {},
) {
  const channel = opts.channel ?? "instagram";
  const configId = opts.configId ?? (channel === "instagram" ? s.instagramId : s.messengerId);
  return await t.run(async (ctx) => {
    const now = Date.now();
    const contactId = await ctx.db.insert("contacts", {
      organizationId: s.organizationId, firstName: NAME, instagramUsername: HANDLE, tags: [], searchText: NAME.toLowerCase(), createdAt: now, updatedAt: now,
    } as never);
    const identityId = await ctx.db.insert("contactChannelIdentities", {
      organizationId: s.organizationId, contactId, channelConfigId: configId, kind: channel, externalId: opts.externalId ?? PSID,
      username: HANDLE, displayName: NAME, createdAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: NAME, contactId, boardId: s.boardId, stageId: s.stageId, value: 500, currency: "BRL", priority: "medium",
      temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    } as never);
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel, channelConfigId: configId, status: "active", messageCount: opts.n ?? 3, createdAt: now, updatedAt: now,
    } as never);
    const storageIds: Id<"_storage">[] = [];
    for (let i = 0; i < (opts.n ?? 3); i++) {
      let attachments: Id<"files">[] | undefined;
      if (i < (opts.media ?? 0)) {
        const storageId = await ctx.storage.store(new Blob([`foto ${i}`]));
        storageIds.push(storageId);
        attachments = [
          await ctx.db.insert("files", {
            organizationId: s.organizationId, storageId, name: `f${i}.jpg`, mimeType: "image/jpeg", size: 10, fileType: "message_attachment", createdAt: now,
          }),
        ];
      }
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId, leadId, direction: "inbound", senderType: "contact", content: `Oi, sou a ${NAME} (${i})`,
        contentType: attachments ? "image" : "text", attachments, isInternal: false, createdAt: now + i,
      } as never);
    }
    return { contactId, identityId, leadId, conversationId, storageIds };
  });
}

/** Contato que TAMBÉM fala por WhatsApp (outro lead, outra conversa, histórico dele). */
async function addWhatsappHistory(s: Seed, contactId: Id<"contacts">) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(contactId, { phone: "5585988884321", whatsappNumber: "5585988884321" });
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "Zap", contactId, boardId: s.boardId, stageId: s.stageId, value: 0, currency: "BRL", priority: "medium",
      temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    } as never);
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: s.whatsappId, status: "active", messageCount: 2, createdAt: now, updatedAt: now,
    } as never);
    for (let i = 0; i < 2; i++) {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId, leadId, direction: "inbound", senderType: "contact", content: `zap ${i}`, contentType: "text",
        isInternal: false, createdAt: now + i,
      } as never);
    }
    return { leadId, conversationId };
  });
}

const mark = (s: Seed, who: { userId: Id<"users"> }, conversationId: Id<"conversations">) =>
  as(who).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });

async function markRowByHand(s: Seed, configId: Id<"channelConfigs">, identity = PSID) {
  await t.run(async (ctx) => {
    await ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId: configId, phone: "", identity, setBy: s.admin.memberId, setAt: Date.now() });
    const cfg = await ctx.db.get(configId);
    await ctx.db.patch(configId, { ignoredCount: (cfg?.ignoredCount ?? 0) + 1 });
  });
}

async function footprint() {
  return await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return {
      identities: (await ctx.db.query("contactChannelIdentities").collect()).length,
      contacts: (await ctx.db.query("contacts").collect()).length,
      leads: (await ctx.db.query("leads").collect()).length,
      conversations: (await ctx.db.query("conversations").collect()).length,
      messages: (await ctx.db.query("messages").collect()).length,
      files: (await ctx.db.query("files").collect()).length,
      blobs: (await ctx.db.system.query("_storage").collect()).length,
      notifications: (await ctx.db.query("notifications").collect()).length,
      activities: (await ctx.db.query("activities").collect()).length,
      webhookJobs: jobs.filter((j) => /triggerWebhooks|internalEnqueueEvent/.test(j.name)).length,
    };
  });
}
const EMPTY = { identities: 0, contacts: 0, leads: 0, conversations: 0, messages: 0, files: 0, blobs: 0, notifications: 0, activities: 0, webhookJobs: 0 };

function graphStub(extra: (url: string) => Response | null = () => null) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string | URL) => {
    const u = String(url);
    calls.push(u);
    return extra(u) ?? new Response("{}", { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}

const messageEvent = (over: Record<string, unknown> = {}) =>
  ({
    kind: "message",
    surface: "instagram",
    accountId: IG_ID,
    userId: PSID,
    mid: "ig_mid_fora_1",
    timestamp: Date.now(),
    text: "oi, tudo bem?",
    attachments: [],
    ...over,
  }) as never;

const echoEvent = (over: Record<string, unknown> = {}) =>
  ({
    kind: "echo",
    surface: "instagram",
    accountId: IG_ID,
    userId: PSID,
    mid: "ig_echo_fora_1",
    timestamp: Date.now(),
    appId: "outro-app",
    text: "respondi pelo celular",
    attachments: [],
    ...over,
  }) as never;

const ingest = async (s: Seed, event: unknown, configId?: Id<"channelConfigs">) =>
  await t.action(internal.metaMessaging.internalIngestEvent, { configId: configId ?? s.instagramId, event: event as never });

// ─────────────────────────────────────────────────────────────────────────────

describe("entrada: identidade fora do CRM é descartada sem rastro", () => {
  test("mensagem com mídia: nada criado e a mídia nem é baixada", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    const net = graphStub();
    await ingest(s, messageEvent({ attachments: [{ type: "image", url: "https://cdn.example.test/foto.jpg" }] }));
    await drain();
    expect(net.calls).toEqual([]);
    expect(await footprint()).toEqual(EMPTY);
  });

  test("eco (enviada pelo celular/Business Suite) também é descartado", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    const net = graphStub();
    await ingest(s, echoEvent());
    await drain();
    expect(net.calls).toEqual([]);
    expect(await footprint()).toEqual(EMPTY);
  });

  test("mensagem não suportada também", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    graphStub();
    await ingest(s, { kind: "unsupported", surface: "instagram", accountId: IG_ID, userId: PSID, mid: "ig_unsup", timestamp: Date.now() });
    expect(await footprint()).toEqual(EMPTY);
  });

  test("outra identidade na MESMA conta segue igual", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    graphStub();
    await ingest(s, messageEvent({ userId: OTHER, mid: "ig_mid_outra" }));
    const fp = await footprint();
    expect(fp).toMatchObject({ identities: 1, contacts: 1, leads: 1, conversations: 1, messages: 1 });
    await drain();
    expect((await footprint()).webhookJobs).toBeGreaterThan(0);
  });

  test("o mesmo id em OUTRA conta da Meta (Messenger) entra normal", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    graphStub();
    await ingest(s, messageEvent({ surface: "messenger", accountId: PAGE_ID, mid: "m_mid_msgr" }), s.messengerId);
    expect(await footprint()).toMatchObject({ identities: 1, contacts: 1, leads: 1, conversations: 1, messages: 1 });
  });

  test("a mesma pessoa no WhatsApp não é afetada (marcação de identidade não toca número de telefone)", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    const wa = await addWhatsappHistory(s, p.contactId);
    await mark(s, s.admin, p.conversationId);
    await drain();
    const left = await t.run(async (ctx) => ({
      contact: await ctx.db.get(p.contactId),
      waLead: await ctx.db.get(wa.leadId),
      waConversation: await ctx.db.get(wa.conversationId),
      waMessages: (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", wa.conversationId)).collect()).length,
    }));
    expect(left.contact).not.toBeNull();
    expect(left.waLead).not.toBeNull();
    expect(left.waConversation?.archivedAt).toBeUndefined();
    expect(left.waMessages).toBe(2);
  });

  test("ignoredCount ausente/0 com linha velha NÃO barra (o portão decide pelo contador, sem ler a tabela)", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    await t.run(async (ctx) => ctx.db.patch(s.instagramId, { ignoredCount: 0 }));
    graphStub();
    await ingest(s, messageEvent());
    expect(await footprint()).toMatchObject({ identities: 1, contacts: 1, conversations: 1, messages: 1 });
    // E o reforço das mutations de recebimento: sem contador, o arg sai vazio (nenhuma leitura na mutation).
    expect(ignoredIdentityGateArg({}, PSID)).toEqual({});
    expect(ignoredIdentityGateArg({ ignoredCount: 0 }, PSID)).toEqual({});
    expect(ignoredIdentityGateArg({ ignoredCount: 2 }, PSID)).toEqual({ ignoredGate: { identity: PSID } });
  });

  test("reforço: ingest com snapshot velho (sem o arg do portão) é descartado dentro da mutation e o blob sai", async () => {
    const s = await seed();
    const p = await metaPerson(s, { externalId: OTHER, n: 0 });
    await markRowByHand(s, s.instagramId, OTHER);
    const fileId = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"]));
      return await ctx.db.insert("files", { organizationId: s.organizationId, storageId, name: "a.jpg", mimeType: "image/jpeg", size: 1, fileType: "message_attachment", createdAt: Date.now() });
    });
    const res = await t.mutation(internal.conversations.internalReceiveMessage, {
      organizationId: s.organizationId, leadId: p.leadId, channel: "instagram", channelConfigId: s.instagramId, content: "[imagem]", contentType: "image",
      attachments: [fileId], externalId: "ig_stale", ignoredGate: { identity: OTHER },
    });
    expect(res).toBeNull();
    const after = await t.run(async (ctx) => ({
      messages: (await ctx.db.query("messages").collect()).length,
      file: await ctx.db.get(fileId),
      blobs: (await ctx.db.system.query("_storage").collect()).length,
    }));
    expect(after).toMatchObject({ messages: 0, file: null, blobs: 0 });
  });
});

describe("marcar pela conversa do Instagram/Messenger", () => {
  test("grava a linha por identidade, apaga a identidade e limpa tudo daquela pessoa", async () => {
    const s = await seed();
    const p = await metaPerson(s, { n: 4, media: 2 });
    const res = await mark(s, s.admin, p.conversationId);
    expect(res).toMatchObject({ alreadyIgnored: false, conversationsToDelete: 1, leadsToDelete: 1 });

    const row = await t.run(async (ctx) => (await ctx.db.query("ignoredChats").collect())[0]);
    expect(row).toMatchObject({ channelConfigId: s.instagramId, phone: "", identity: PSID });
    const cfg = await t.run(async (ctx) => ctx.db.get(s.instagramId));
    expect(cfg?.ignoredCount).toBe(1);
    // A identidade sai na hora (nome/@usuário saem do banco e a pessoa não é religada).
    expect(await t.run(async (ctx) => ctx.db.get(p.identityId))).toBeNull();

    await drain();
    expect(await footprint()).toMatchObject({ identities: 0, contacts: 0, leads: 0, conversations: 0, messages: 0, files: 0, blobs: 0 });
  });

  test("nada de nome, @usuário ou id da plataforma em auditoria, atividade, aviso ou argumento de job", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await t.run(async (ctx) => {
      await ctx.db.insert("auditLogs", {
        organizationId: s.organizationId, entityType: "lead", entityId: p.leadId, action: "create", actorType: "system",
        metadata: { title: NAME, contactId: p.contactId }, description: `Criou o lead '${NAME}' automaticamente a partir de mensagem recebida`,
        severity: "medium", createdAt: Date.now(),
      } as never);
    });
    await mark(s, s.admin, p.conversationId);
    await drain();
    const texts = await t.run(async (ctx) =>
      JSON.stringify({
        audit: await ctx.db.query("auditLogs").collect(),
        notifications: await ctx.db.query("notifications").collect(),
        activities: await ctx.db.query("activities").collect(),
        jobs: (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => ({ name: j.name, args: j.args })),
      }),
    );
    for (const needle of [NAME, "Quintino", HANDLE, PSID]) expect(texts, needle).not.toContain(needle);
    const audit = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((a) => a.metadata?.op === "ignore"));
    expect(audit?.metadata).toMatchObject({ via: "private_contacts", kind: "instagram", channelLabel: "@conta" });
    expect(audit?.description).toContain("um contato do Instagram");
  });

  test("negócio aberto avisa os admins sem telefone nem nome (aviso sem 'undefined')", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await mark(s, s.ana, p.conversationId);
    const notes = await t.run(async (ctx) => await ctx.db.query("notifications").collect());
    const removed = notes.filter((n) => n.type === "private_contact_removed");
    expect(removed.length).toBe(1);
    expect(removed[0].memberId).toBe(s.admin.memberId);
    expect(removed[0].body).toBe("Etapa Proposta enviada · @conta");
    expect(removed[0].data ?? {}).toEqual({});
  });

  test("Messenger funciona do mesmo jeito", async () => {
    const s = await seed();
    const p = await metaPerson(s, { channel: "messenger" });
    await mark(s, s.admin, p.conversationId);
    await drain();
    const rows = await t.run(async (ctx) => await ctx.db.query("ignoredChats").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].channelConfigId).toBe(s.messengerId);
    expect(await footprint()).toMatchObject({ contacts: 0, leads: 0, conversations: 0 });
  });

  test("contato que também tem WhatsApp fica, com o histórico do WhatsApp intacto", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    const wa = await addWhatsappHistory(s, p.contactId);
    const res = await mark(s, s.admin, p.conversationId);
    expect(res).toMatchObject({ conversationsToDelete: 1, leadsToDelete: 1 });
    await drain();
    const left = await t.run(async (ctx) => ({
      contact: await ctx.db.get(p.contactId),
      identity: await ctx.db.get(p.identityId),
      igLead: await ctx.db.get(p.leadId),
      igConversation: await ctx.db.get(p.conversationId),
      waLead: await ctx.db.get(wa.leadId),
      waConversation: await ctx.db.get(wa.conversationId),
      waMessages: (await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", wa.conversationId)).collect()).length,
    }));
    expect(left.contact).not.toBeNull();
    expect(left.identity).toBeNull();
    expect(left.igLead).toBeNull();
    expect(left.igConversation).toBeNull();
    expect(left.waLead).not.toBeNull();
    expect(left.waConversation).not.toBeNull();
    expect(left.waMessages).toBe(2);
  });

  test("lead com conversa de Instagram E de WhatsApp: o lead fica, só a conversa do Instagram sai", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    const waConversationId = await t.run(async (ctx) =>
      ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: p.leadId, channel: "whatsapp", channelConfigId: s.whatsappId, status: "active", messageCount: 0,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never),
    );
    const res = await mark(s, s.admin, p.conversationId);
    expect(res).toMatchObject({ conversationsToDelete: 1, leadsToDelete: 0 });
    await drain();
    const left = await t.run(async (ctx) => ({
      lead: await ctx.db.get(p.leadId),
      ig: await ctx.db.get(p.conversationId),
      wa: await ctx.db.get(waConversationId),
      activity: (await ctx.db.query("activities").collect()).find((a) => a.metadata?.via === "private_contacts"),
    }));
    expect(left.lead).not.toBeNull();
    expect(left.ig).toBeNull();
    expect(left.wa).not.toBeNull();
    expect(left.activity?.content).toBe("Conversa de Instagram em @conta tirada do CRM por Admin");
  });

  test("contato com OUTRA identidade (Messenger) também fica; a do Instagram sai", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    const otherIdentity = await t.run(async (ctx) =>
      ctx.db.insert("contactChannelIdentities", {
        organizationId: s.organizationId, contactId: p.contactId, channelConfigId: s.messengerId, kind: "messenger", externalId: "psid-msgr", createdAt: Date.now(),
      }),
    );
    await mark(s, s.admin, p.conversationId);
    await drain();
    const left = await t.run(async (ctx) => ({
      contact: await ctx.db.get(p.contactId),
      ig: await ctx.db.get(p.identityId),
      msgr: await ctx.db.get(otherIdentity),
    }));
    expect(left.contact).not.toBeNull();
    expect(left.ig).toBeNull();
    expect(left.msgr).not.toBeNull();
  });

  test("outra pessoa na mesma conta e o mesmo contato em outro número da Meta não são tocados", async () => {
    const s = await seed();
    const target = await metaPerson(s);
    const bystander = await metaPerson(s, { externalId: OTHER });
    await mark(s, s.admin, target.conversationId);
    await drain();
    const left = await t.run(async (ctx) => ({
      c: await ctx.db.get(bystander.conversationId),
      i: await ctx.db.get(bystander.identityId),
      l: await ctx.db.get(bystander.leadId),
    }));
    expect(left.c).not.toBeNull();
    expect(left.c?.archivedAt).toBeUndefined();
    expect(left.i).not.toBeNull();
    expect(left.l).not.toBeNull();
  });

  test("repetir a marcação (conversa ainda esperando a limpeza) recusa por falta de identidade, sem linha nova", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await mark(s, s.admin, p.conversationId);
    await expect(mark(s, s.admin, p.conversationId)).rejects.toThrow(/não tem mais identidade/);
    expect((await t.run(async (ctx) => await ctx.db.query("ignoredChats").collect())).length).toBe(1);
  });

  test("a forma por par (número + telefone) continua só para WhatsApp", async () => {
    const s = await seed();
    await expect(
      as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.instagramId, phone: "5585988884321", ack: true }),
    ).rejects.toThrow(WHATSAPP_ONLY_ERROR);
  });

  test("permissão: política owner (Ana é responsável pela conta; Bruno não)", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await expect(mark(s, s.bruno, p.conversationId)).rejects.toThrow(NOT_ALLOWED_ERROR);
    await expect(mark(s, s.ana, p.conversationId)).resolves.toMatchObject({ alreadyIgnored: false });
  });

  test("conversa de e-mail ou grupo segue recusada", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await t.run(async (ctx) => ctx.db.patch(p.conversationId, { channel: "email" } as never));
    await expect(mark(s, s.admin, p.conversationId)).rejects.toThrow(/WhatsApp, Instagram e Messenger/);
  });
});

describe("prévia", () => {
  test("Instagram: tipo, sem telefone, contato sai quando só havia a identidade", async () => {
    const s = await seed();
    const p = await metaPerson(s, { n: 5 });
    const preview = await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: p.conversationId });
    expect(preview).toMatchObject({
      allowed: true, kind: "instagram", alreadyIgnored: false, channelLabel: "@conta", phoneLast4: "", messageCount: 5, conversationsToDelete: 1,
      leadWillBeDeleted: true, contactWillBeDeleted: true, openDeal: { stageName: "Proposta enviada" }, conversationOnOtherNumber: false, mixedHistoryPossible: false,
    });
  });

  test("com histórico de WhatsApp o contato NÃO sai; com outra identidade também não", async () => {
    const s = await seed();
    const a = await metaPerson(s);
    await addWhatsappHistory(s, a.contactId);
    const pa = await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: a.conversationId });
    expect(pa).toMatchObject({ leadWillBeDeleted: true, contactWillBeDeleted: false });

    const b = await metaPerson(s, { externalId: OTHER });
    await t.run(async (ctx) =>
      ctx.db.insert("contactChannelIdentities", {
        organizationId: s.organizationId, contactId: b.contactId, channelConfigId: s.messengerId, kind: "messenger", externalId: "psid-b", createdAt: Date.now(),
      }),
    );
    const pb = await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: b.conversationId });
    expect(pb).toMatchObject({ contactWillBeDeleted: false });
  });

  test("recusado: só o motivo, sem sondar a identidade", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    const preview = await as(s.bruno).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: p.conversationId });
    expect(preview).toMatchObject({ allowed: false, refusal: NOT_ALLOWED_ERROR, kind: "instagram", phoneLast4: "", alreadyIgnored: false });
  });
});

describe("voltar e listas", () => {
  test("voltar reabre a entrada (nada volta, mas a pessoa entra de novo como contato novo)", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await mark(s, s.admin, p.conversationId);
    await drain();
    graphStub();
    // A exclusão do lead (da marcação) já deixou o seu webhook na fila: o ingest descartado não soma nenhum.
    const before = await footprint();
    await ingest(s, messageEvent({ mid: "ig_antes" }));
    expect(await footprint()).toEqual({ ...EMPTY, webhookJobs: before.webhookJobs });

    const [row] = await t.run(async (ctx) => await ctx.db.query("ignoredChats").collect());
    await expect(as(s.admin).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: row._id })).resolves.toEqual({ removed: true });
    expect((await t.run(async (ctx) => ctx.db.get(s.instagramId)))?.ignoredCount).toBe(0);
    const audit = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((a) => a.metadata?.op === "unignore"));
    expect(JSON.stringify(audit)).not.toContain(PSID);
    expect(audit?.description).toContain("um contato do Instagram");

    await ingest(s, messageEvent({ mid: "ig_depois" }));
    expect(await footprint()).toMatchObject({ identities: 1, contacts: 1, leads: 1, conversations: 1, messages: 1 });
  });

  test("listMyIgnoredChats e getIgnoredSummary: tipo e rótulo seguro, nunca o id da plataforma", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await mark(s, s.admin, p.conversationId);
    await drain();
    // Admin NÃO é responsável pela conta, mas marcou: a lista pessoal tem a linha.
    const mine = await as(s.admin).query(api.ignoredChats.listMyIgnoredChats, { organizationId: s.organizationId });
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ channelConfigId: s.instagramId, kind: "instagram", label: "@conta" });
    expect(mine[0].rows).toEqual([
      expect.objectContaining({ phone: "", kind: "instagram", displayLabel: "Contato do Instagram", setAt: expect.any(Number) }),
    ]);
    expect(JSON.stringify(mine)).not.toContain(PSID);
    // Ana é responsável: vê as linhas da conta dela.
    const ana = await as(s.ana).query(api.ignoredChats.listMyIgnoredChats, { organizationId: s.organizationId });
    expect(ana[0].rows).toHaveLength(1);

    const summary = await as(s.admin).query(api.ignoredChats.getIgnoredSummary, { organizationId: s.organizationId });
    expect(summary).toEqual([
      { channelConfigId: s.instagramId, label: "@conta", ownerNames: ["Ana"], count: 1, kind: "instagram", last4: [] },
    ]);
  });

  test("ops: recontagem enxerga também números da Meta", async () => {
    const s = await seed();
    await markRowByHand(s, s.instagramId);
    await t.run(async (ctx) => ctx.db.patch(s.instagramId, { ignoredCount: 5 }));
    const res = await t.mutation(internal.opsIgnoredChats.internalListIgnoredCounts, { organizationId: s.organizationId });
    expect(res.channels).toEqual([expect.objectContaining({ channelConfigId: s.instagramId, stored: 5, actual: 1, drift: true })]);
  });
});

describe("varredura (+120 s): ingest com snapshot velho que recriou a identidade", () => {
  test("identidade, contato e lead sem conversa criados depois da marcação saem", async () => {
    const s = await seed();
    const p = await metaPerson(s);
    await mark(s, s.admin, p.conversationId);
    await drain();
    // Corrida: o ingest que já tinha o snapshot antigo roda `internalRouteMetaInbound` depois da marcação.
    await t.mutation(internal.metaMessaging.internalRouteMetaInbound, { configId: s.instagramId, surface: "instagram", userId: PSID });
    expect(await footprint()).toMatchObject({ identities: 1, contacts: 1, leads: 1 });
    const [row] = await t.run(async (ctx) => await ctx.db.query("ignoredChats").collect());
    const found = await t.mutation(internal.ignoredChats.internalSweepIgnoredChat, { ignoredChatId: row._id });
    expect(found).toBe(1);
    await drain();
    expect(await footprint()).toMatchObject({ identities: 0, contacts: 0, leads: 0, conversations: 0 });
  });
});

describe("saída: o CRM não envia para a identidade fora do CRM", () => {
  /** Pessoa + linha marcada à mão (a identidade continua: é o cenário de corrida/recriação). */
  async function markedPerson(s: Seed) {
    const p = await metaPerson(s, { n: 1 });
    await markRowByHand(s, s.instagramId);
    return p;
  }

  test("envio manual recusa com o texto PT-BR", async () => {
    const s = await seed();
    const p = await markedPerson(s);
    await expect(
      as(s.admin).mutation(api.conversations.sendMessage, { conversationId: p.conversationId, content: "oi" }),
    ).rejects.toThrow(IGNORED_IDENTITY_SEND_ERROR);
    expect(await t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound").length)).toBe(0);
  });

  test("o mesmo contato sem marcação envia normalmente (a recusa é só do par marcado)", async () => {
    const s = await seed();
    const p = await metaPerson(s, { n: 1 });
    await expect(
      as(s.admin).mutation(api.conversations.sendMessage, { conversationId: p.conversationId, content: "oi" }),
    ).resolves.toBeTruthy();
  });

  test("dispatch: última barreira falha a mensagem automática, sem rede", async () => {
    const s = await seed();
    const p = await markedPerson(s);
    const net = graphStub();
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: p.conversationId, leadId: p.leadId, direction: "outbound", senderType: "ai",
        content: "lembrete", contentType: "text", isInternal: false, createdAt: Date.now(),
      } as never),
    );
    await t.action(internal.metaMessaging.internalDispatchMessage, { messageId });
    const msg = await t.run(async (ctx) => ctx.db.get(messageId));
    expect(msg?.deliveryStatus).toBe("failed");
    expect(msg?.metadata?.deliveryError).toBe(IGNORED_IDENTITY_SEND_ERROR);
    expect(net.calls).toEqual([]);
  });

  test("agendar uma mensagem recusa", async () => {
    const s = await seed();
    const p = await markedPerson(s);
    await expect(
      as(s.admin).mutation(api.scheduledMessages.schedule, {
        conversationId: p.conversationId, content: "depois", scheduledAt: Date.now() + 3_600_000,
      } as never),
    ).rejects.toThrow(IGNORED_IDENTITY_SEND_ERROR);
  });
});
