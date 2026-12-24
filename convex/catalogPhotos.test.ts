// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Fotos do catálogo no atendente: o sistema baixa e converte para JPEG, escreve
 * a legenda e envia em balões, direto ou depois da aprovação do rascunho. O
 * download e o LLM são simulados.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import sharp from "sharp";
import { api, internal } from "./_generated/api";
import { openItemWrites } from "./lib/catalogItemStore";
import schema from "./schema";
import { normalizeProduct } from "./lib/catalog";
import { createCatalogSession, renderCatalogReply, viewForModel } from "./lib/catalogAi";

const download = vi.hoisted(() => ({ fail: false, calls: [] as string[] }));
vi.mock("./lib/safeFetchNode", () => ({
  safeFetch: vi.fn(async (url: string) => {
    download.calls.push(url);
    if (download.fail) return { ok: false, code: "HTTP_STATUS", status: 404 };
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#ff0000" } }).webp().toBuffer();
    return { ok: true, bytes: new Uint8Array(bytes), mime: "image/webp" };
  }),
}));

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const product = (code: string, name: string, priceCents: number, photo = true) =>
  normalizeProduct({ code, name, priceCents, imageUrls: photo ? [`https://img.test/${code}.webp`] : [] });

describe("marcador de foto", () => {
  const session = () => {
    const s = createCatalogSession();
    viewForModel(s, [product("A", "Base", 2970), product("B", "Cera", 2900), product("C", "Pente", 500, false)]);
    return s;
  };

  test("só produto com foto oferece o marcador", () => {
    const view = viewForModel(createCatalogSession(), [product("A", "Base", 1), product("C", "Pente", 1, false)]);
    expect(view.map((v) => "foto" in v)).toEqual([true, false]);
  });

  test("a legenda vem do cadastro e a linha repetida do item some", () => {
    const r = renderCatalogReply(session(), "Olha:\n{{p1.item}}\n{{p1.foto}}\n{{p2.foto}}\nQual?");
    if (!r.ok) throw new Error(r.reason);
    expect(r.photos.map((p) => p.caption)).toEqual(["Base\nR$ 29,70", "Cera\nR$ 29,00"]);
    expect(r.text).toBe("Olha:\n\n[foto 1: Base — R$ 29,70]\n\n[foto 2: Cera — R$ 29,00]\n\nQual?");
    expect(r.used.map((u) => u.code)).toEqual(["A", "B"]);
  });

  test("sem foto sai em texto; o mesmo produto não repete; teto de quatro", () => {
    const s = createCatalogSession();
    viewForModel(s, [1, 2, 3, 4, 5].map((i) => product(`P${i}`, `Item ${i}`, 100)).concat(product("C", "Pente", 500, false)));
    const r = renderCatalogReply(s, "{{p6.foto}}\n{{p1.foto}}\n{{p1.foto}}\n{{p2.foto}}\n{{p3.foto}}\n{{p4.foto}}\n{{p5.foto}}");
    if (!r.ok) throw new Error(r.reason);
    expect(r.photos).toHaveLength(4);
    expect(r.text).toContain("Pente por R$ 5,00");
    expect(r.text).toContain("Item 5 por R$ 1,00");
  });
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
  download.fail = false;
  download.calls.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function seed(t: TestConvex<typeof schema>, mode: "autopilot" | "suggest") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja",
      settings: {
        timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true },
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      createdAt: now, updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "dona@loja.test" });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Dona", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode, disclosureMode: "on_demand" }, createdAt: now, updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: humanId } } },
    });
    const items = openItemWrites(ctx, organizationId);
    for (const p of [product("A", "Base Matte", 2970), product("B", "Base Glow", 3100)]) {
      await items.insert({ organizationId, scopeKey: "team", ...p, createdAt: now, updatedAt: now });
    }
    await items.flush();
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "555000111",
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente", contactId, boardId, stageId, assignedTo: agentId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active",
      lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, leadId, conversationId };
  });
}

const ANSWER = "Olha só:\n\n{{p1.foto}}\n{{p2.foto}}\n\nQual você prefere?";

async function turn(t: TestConvex<typeof schema>, s: Awaited<ReturnType<typeof seed>>) {
  const messageId = await t.run((ctx) =>
    ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
      direction: "inbound", senderType: "contact", content: "me mostra as bases", contentType: "text", isInternal: false, createdAt: Date.now(),
    }),
  );
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const itemId = await t.run(async (ctx) => {
    const item = (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending")!;
    await ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1000 });
    return item._id;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{
            message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "replyToCustomer", arguments: JSON.stringify({ text: ANSWER }) } }] },
            finish_reason: "tool_calls",
          }],
          usage: { prompt_tokens: 50, completion_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ),
  );
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: itemId });
}

const messages = (t: TestConvex<typeof schema>, direction: "outbound" | "internal") =>
  t.run(async (ctx) => {
    const rows = (await ctx.db.query("messages").collect()).filter((m) => m.direction === direction);
    return await Promise.all(
      rows.sort((a, b) => a.createdAt - b.createdAt).map(async (m) => {
        const file = m.attachments?.[0] ? await ctx.db.get(m.attachments[0]) : null;
        return { id: m._id, content: m.content, type: m.contentType, mime: file?.mimeType, linked: file ? file.messageId === m._id : null, metadata: m.metadata };
      }),
    );
  });

const EXPECTED = [
  ["Olha só:", "text", undefined],
  ["Base Glow\nR$ 31,00", "image", "image/jpeg"],
  ["Base Matte\nR$ 29,70", "image", "image/jpeg"],
  ["Qual você prefere?", "text", undefined],
];

describe("fotos no turno do atendente", () => {
  test("responder sozinha: balões e fotos em JPEG, com nome e preço na legenda", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "autopilot");
    await turn(t, s);
    const sent = await messages(t, "outbound");
    expect(sent.map((m) => [m.content, m.type, m.mime])).toEqual(EXPECTED);
    expect(sent.filter((m) => m.linked !== null).every((m) => m.linked)).toBe(true);
    // Só o primeiro balão conta como resposta para o teto.
    expect(sent.map((m) => m.metadata?.replyPart)).toEqual([undefined, 1, 2, 3]);
  });

  test("sugestão: o rascunho mostra as fotos e a aprovação envia em balões", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "suggest");
    await turn(t, s);
    expect(await messages(t, "outbound")).toEqual([]);
    const [draft] = await messages(t, "internal");
    expect(draft.content).toBe("Olha só:\n\n[foto 1: Base Glow — R$ 31,00]\n\n[foto 2: Base Matte — R$ 29,70]\n\nQual você prefere?");
    await t.withIdentity({ subject: `${s.userId}|s1` }).mutation(api.attendant.acceptAiDraft, { draftMessageId: draft.id });
    const sent = await messages(t, "outbound");
    expect(sent.map((m) => [m.content, m.type, m.mime])).toEqual(EXPECTED);
    expect(sent.filter((m) => m.linked !== null).every((m) => m.linked)).toBe(true);
  });

  test("editar o rascunho: apagar a linha tira aquela foto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "suggest");
    await turn(t, s);
    const [draft] = await messages(t, "internal");
    await t.withIdentity({ subject: `${s.userId}|s1` }).mutation(api.attendant.acceptAiDraft, {
      draftMessageId: draft.id,
      editedText: "Essa aqui:\n[foto 2: Base Matte — R$ 29,70]",
    });
    expect((await messages(t, "outbound")).map((m) => m.content)).toEqual(["Essa aqui:", "Base Matte\nR$ 29,70"]);
  });

  test("foto indisponível: o produto sai em texto", async () => {
    download.fail = true;
    const t = convexTest(schema, modules);
    const s = await seed(t, "autopilot");
    await turn(t, s);
    const sent = await messages(t, "outbound");
    expect(sent.every((m) => m.type === "text")).toBe(true);
    expect(sent.map((m) => m.content).join("\n")).toContain("Base Matte\nR$ 29,70");
  });
});
