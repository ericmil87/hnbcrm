// @vitest-environment node
/// <reference types="vite/client" />
/**
 * CAÇA A VAZAMENTO, superfície RASTRO: auditoria, sino, linha do tempo do lead, webhook e feed de eventos depois da vida
 * inteira de um item de gestão (criar, editar, disponibilidade, preço agendado, planilha, massa, sinalizar, exportar,
 * enviar no chat e excluir). O download de foto é simulado (falha). Cenário: `catalogLeakHuntSetup.test.ts`.
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CATALOG_FILE_NOT_DELETABLE } from "./lib/catalogFileAccess";
import {
  DAY, drainPages, NOW, OPEN, OUTSIDERS, page, refusal, scenario, SECRET, traces, useLeakHuntClock, type Person, type Scenario,
} from "./catalogLeakHuntSetup.test";

vi.mock("./lib/safeFetchNode", () => ({ safeFetch: vi.fn(async () => ({ ok: false, code: "HTTP_STATUS", status: 404 })) }));

useLeakHuntClock();

/** Os nomes contêm os sinais do segredo ("jardim secreto", "cjs-777"), então `traces` os reconhece. */
const TWIN = { code: "CJS-777-B", name: "Cobertura Jardim Secreto Dois", priceCents: SECRET.priceCents, brand: SECRET.brand, category: SECRET.category, tags: [SECRET.tag] };

async function subscribe(s: Scenario) {
  await s.t.run((ctx) => ctx.db.insert("webhooks", {
    organizationId: s.organizationId, name: "Tudo", url: "https://hooks.exemplo.test/x", events: ["*"], isActive: true, createdAt: NOW,
  }));
  await s.t.run(async (ctx) => {
    for (const row of await ctx.db.query("eventFeed").collect()) await ctx.db.delete(row._id);
  });
}

/** Tudo o que saiu: o feed e o que foi entregue à fila dos webhooks. */
async function emitted(s: Scenario) {
  return await s.t.run(async (ctx) => {
    const feed = (await ctx.db.query("eventFeed").collect()).map((e) => ({ event: e.event as string, payload: e.payload as Record<string, unknown> }));
    const queued = (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((j) => j.name.includes("internalEnqueueEvent"))
      .map((j) => j.args[0] as { event: string; payload: Record<string, unknown> })
      .map(({ event, payload }) => ({ event, payload }));
    return { feed, queued, all: [...feed, ...queued] };
  });
}

/** Cria o gêmeo de gestão da Bia e passa por todas as escritas do módulo. */
async function life(s: Scenario, opts: { remove?: boolean } = {}): Promise<Id<"catalogItems">> {
  const org = { organizationId: s.organizationId };
  const bia = s.as("bia");
  const tick = () => vi.setSystemTime(Date.now() + 1000);
  const itemId = await bia.mutation(api.catalog.createProduct, {
    ...org, product: TWIN, ownerMemberId: s.people.bia.memberId, visibility: "admins", fields: { bairro: SECRET.bairro, quartos: 7 }, link: SECRET.link,
  } as never);
  tick();
  await bia.mutation(api.catalog.updateProduct, { ...org, productId: itemId, product: { ...TWIN, priceCents: SECRET.priceCents, description: "nova" } });
  await bia.mutation(api.catalogFields.setItemFields, { ...org, itemId, fields: { quartos: 8 } });
  await bia.mutation(api.catalogAvailability.setItemAvailability, { itemId, availability: "reserved", note: SECRET.note });
  await bia.mutation(api.catalogAvailability.confirmItemAvailability, { itemId });
  await bia.mutation(api.catalogPrices.setScheduledPrices, { itemId, scheduledPrices: [{ priceCents: SECRET.scheduledCents, startsAt: NOW + 2 * DAY }] });
  tick();
  const runId = await bia.mutation(api.catalogImportRuns.startRun, { ...org, fileName: "planilha.xlsx" });
  expect(await bia.mutation(api.catalog.importProducts, { ...org, runId, dryRun: false, products: [{ ...TWIN, description: "da planilha" }] })).toMatchObject({ updated: 1 });
  await bia.mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 0, updated: 1, missingChanged: 0 });
  await bia.mutation(api.catalogImportRuns.undoRun, { ...org, runId });
  await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [itemId, s.companySecretId], change: { kind: "visible", visible: false } });
  await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [itemId], change: { kind: "visible", visible: true } });
  await s.as("ana").mutation(api.catalog.applyProfiles, { ...org, mode: "add", items: [{ productId: itemId, profile: [{ key: "vista", values: ["mar"] }] }] });
  tick();
  const { flagId } = await s.as("gil").mutation(api.catalogFlags.flagItem, { itemId, reason: "price", note: SECRET.flagNote });
  await bia.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed", note: "acertado com o Beltrano Inventado" });
  await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [itemId], change: { kind: "scope", ownerMemberId: s.people.gil.memberId } });
  await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [itemId], change: { kind: "scope", ownerMemberId: s.people.bia.memberId } });
  if (opts.remove) await bia.mutation(api.catalog.removeProduct, { ...org, productId: itemId });
  return itemId;
}

const ownNotices = (s: Scenario, who: Person) =>
  drainPages((cursor) => s.as(who).query(api.notifications.list, { organizationId: s.organizationId, paginationOpts: page(50, cursor) }) as Promise<{ page: { title?: string }[]; isDone: boolean; continueCursor: string }>);

describe("auditoria (auditLogs: view)", () => {
  const FILTERS: [string, (s: Scenario) => Record<string, unknown>][] = [
    ["sem filtro", () => ({})],
    ["entityType catalogItem", () => ({ entityType: "catalogItem" })],
    ["entityType catalogImport", () => ({ entityType: "catalogImport" })],
    ["autora Bia", (s) => ({ actorId: s.people.bia.memberId })],
    ["autora Bia + catalogItem", (s) => ({ actorId: s.people.bia.memberId, entityType: "catalogItem" })],
    ["autora Ana (lotes)", (s) => ({ actorId: s.people.ana.memberId })],
    ["ação criar", () => ({ action: "create" })],
    ["ação alterar", () => ({ action: "update" })],
    ["ação excluir", () => ({ action: "delete" })],
    ["gravidade baixa", () => ({ severity: "low" })],
    ["gravidade média", () => ({ severity: "medium" })],
    ["período", () => ({ startDate: NOW - DAY, endDate: NOW + DAY })],
    ["página de um em um", () => ({ limit: 1 })],
  ];
  const CASES = FILTERS.flatMap(([label, build]) => [false, true].map((remove) => [label, remove ? "excluído" : "vivo", remove, build] as const));

  test.each(CASES)("%s, item %s: Caio, Nádia e Paula não leem nada do segredo, seguindo o cursor", async (_label, _state, remove, build) => {
    const s = await scenario();
    const itemId = await life(s, { remove });
    for (const who of ["caio", "nadia", "paula"] as const) {
      const seen: unknown[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 80; guard++) {
        const result = await s.as(who).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, ...build(s), ...(cursor ? { cursor } : {}) } as never) as { logs: unknown[]; nextCursor: string | null };
        seen.push(...result.logs);
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      s.clean(seen);
      expect(JSON.stringify(seen), who).not.toContain(itemId);
    }
  });

  test("controle: a Ana lê os registros, e eles citam o segredo", async () => {
    const s = await scenario();
    await life(s);
    const { logs } = await s.as("ana").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, entityType: "catalogItem", limit: 200 });
    expect(traces(logs)).toEqual(expect.arrayContaining(["jardim secreto", "98765400"]));
  });

  test("item da equipe que vira de gestão: o histórico antigo dele some para o Caio", async () => {
    const s = await scenario();
    await s.as("ana").mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: s.openId, product: { ...OPEN, priceCents: 26000000 } });
    const read = async () => JSON.stringify((await s.as("caio").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })).logs);
    expect(await read()).toContain("Aurora");
    await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.openId], change: { kind: "scope", visibility: "admins" } });
    expect(await read()).not.toContain("Aurora");
  });

  test("Edu, sem auditLogs: view, não lê auditoria nenhuma", async () => {
    const s = await scenario();
    await life(s);
    expect((await s.as("edu").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })).logs).toEqual([]);
  });

  // A rota genérica recusa arquivo do catálogo até a quem edita o item (a remoção é pela ficha).
  test("a Bia tenta apagar o anexo do segredo pela rota genérica de arquivos: o nome dele não aparece para o Caio", async () => {
    const s = await scenario();
    expect(await refusal(s.as("bia").mutation(api.files.deleteFile, { fileId: s.attachment.fileId }))).toBe(CATALOG_FILE_NOT_DELETABLE);
    await s.untouched();
    s.clean((await s.as("caio").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, entityType: "file" })).logs);
  });
});

describe("envio do segredo pela Bia no chat", () => {
  const send = async (s: Scenario) => {
    await s.as("bia").action(api.catalogSend.sendProducts, { conversationId: s.conversationId, intro: "Veja", items: [{ productId: s.secretId }] });
  };

  // Escolha escrita em `catalogSend.internalCommitSend`: o registro é da conversa e guarda só o id, nunca código, nome ou preço.
  test("auditoria do envio: o Caio não lê nome, código nem preço; o id do item aparece (comportamento atual)", async () => {
    const s = await scenario();
    await send(s);
    const { logs } = await s.as("caio").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, entityType: "conversation" });
    expect(logs).toHaveLength(1);
    expect(traces(logs)).toEqual([]);
    expect((logs[0] as { metadata: { productIds: string[] } }).metadata.productIds).toEqual([s.secretId]);
  });

  test("linha do tempo do lead: a atividade do envio não cita o item", async () => {
    const s = await scenario();
    await send(s);
    const activities = await s.as("caio").query(api.activities.getActivities, { leadId: s.leadId });
    expect(activities.length).toBeGreaterThan(0);
    s.clean(activities);
  });

  // DECISÃO PENDENTE: o texto enviado ao cliente (nome e preço) é mensagem comum e aparece a quem vê a conversa.
  test("a mensagem enviada traz nome e preço a quem vê a conversa, mas não id, código, nota nem anexo (comportamento atual)", async () => {
    const s = await scenario();
    await send(s);
    const messages = await s.t.run((ctx) => ctx.db.query("messages").collect());
    const signs = traces(messages);
    expect(signs).toContain("jardim secreto");
    expect(signs.filter((sign) => !["jardim secreto", "987.654"].includes(sign))).toEqual([]);
    expect(JSON.stringify(messages)).not.toContain(s.secretId);
  });

  // DECISÃO PENDENTE: concluir o pedido escreve o resumo (nome e valor do item) na linha do tempo do lead e no webhook `order.completed`.
  test("pedido concluído: a atividade e o webhook levam nome e valor do pedido (comportamento atual)", async () => {
    const s = await scenario();
    await subscribe(s);
    const orderId = await s.t.run((ctx) => ctx.db.insert("catalogOrders", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, status: "sent", delivery: false,
      items: [{ code: SECRET.code, quantity: 1, name: SECRET.name, unitPriceCents: SECRET.priceCents }], summaryText: `1x ${SECRET.name}`, totalCents: SECRET.priceCents, createdAt: NOW, updatedAt: NOW,
    }));
    await s.as("bia").mutation(api.catalogOrders.finishOrder, { orderId, status: "closed" });
    expect(traces(await s.as("caio").query(api.activities.getActivities, { leadId: s.leadId }))).toEqual(["jardim secreto"]);
    const completed = (await emitted(s)).feed.filter((e) => e.event === "order.completed");
    expect(completed).toHaveLength(1);
    expect(traces(completed)).toEqual(expect.arrayContaining(["jardim secreto", "98765400"]));
    expect(JSON.stringify(completed)).not.toContain(s.secretId);
  });
});

describe("sino", () => {
  test.each(OUTSIDERS)("%s não recebe aviso nenhum com o segredo, na vida inteira do item", async (who) => {
    const s = await scenario();
    const itemId = await life(s);
    const rows = await ownNotices(s, who);
    s.clean(rows);
    expect(JSON.stringify(rows)).not.toContain(itemId);
    s.clean(await s.as(who).query(api.notifications.unreadSummary, { organizationId: s.organizationId }));
  });

  test("controle: a Bia recebeu o aviso com o nome", async () => {
    const s = await scenario();
    const rows = await drainPages((cursor) => s.as("bia").query(api.notifications.list, { organizationId: s.organizationId, paginationOpts: page(50, cursor) }) as Promise<{ page: unknown[]; isDone: boolean; continueCursor: string }>);
    expect(traces(rows)).toContain("jardim secreto");
  });

  test("a sinalização de item de gestão sem dono (fila) não avisa a Paula, que atende a fila", async () => {
    const s = await scenario();
    await s.as("gil").mutation(api.catalogFlags.flagItem, { itemId: s.companySecretId, reason: "info" });
    const rows = await ownNotices(s, "paula");
    s.clean(rows);
    // A da Casa Aurora chegou: ela está mesmo na fila.
    expect(JSON.stringify(rows)).toContain("Aurora");
  });

  test("troca de dono do segredo: o Caio, dono por um momento, perde o aviso não lido quando deixa de ser", async () => {
    const s = await scenario();
    const move = (ownerMemberId: Id<"teamMembers">) =>
      s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.secretId], change: { kind: "scope", ownerMemberId } });
    await move(s.people.caio.memberId);
    const unread = async () => (await s.as("caio").query(api.notifications.list, { organizationId: s.organizationId, unreadOnly: true, paginationOpts: page() })).page;
    expect(traces(await unread())).toContain("jardim secreto");
    await move(s.people.bia.memberId);
    s.clean(await unread());
  });

  test.each(["lido", "resolvido"] as const)("item que vira de gestão depois de o aviso da Paula ser %s: o nome também sai", async (how) => {
    const s = await scenario();
    if (how === "resolvido") {
      const [flag] = await s.as("bia").query(api.catalogFlags.listItemFlags, { itemId: s.openId });
      await s.as("ana").mutation(api.catalogFlags.resolveFlag, { flagId: flag.flagId, resolution: "correct" });
    } else {
      await s.t.run(async (ctx) => {
        for (const n of await ctx.db.query("notifications").collect()) await ctx.db.patch(n._id, { readAt: NOW });
      });
    }
    expect(JSON.stringify(await ownNotices(s, "paula"))).toContain("Aurora");
    await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.openId], change: { kind: "scope", visibility: "admins" } });
    expect(JSON.stringify(await ownNotices(s, "paula"))).not.toContain("Aurora");
    // Quem ainda vê o item não perde o aviso.
    expect(JSON.stringify(await ownNotices(s, "gil"))).toContain("Aurora");
  });

  test("item da equipe que vira de gestão: o aviso antigo some da lista inteira da Paula, não só dos não lidos", async () => {
    const s = await scenario();
    expect(JSON.stringify(await ownNotices(s, "paula"))).toContain("Aurora");
    await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.openId], change: { kind: "scope", visibility: "admins" } });
    expect(JSON.stringify(await ownNotices(s, "paula"))).not.toContain("Aurora");
  });
});

describe("webhook `*` e feed de eventos", () => {
  test.each([["vivo", false], ["excluído", true]] as const)("a vida inteira do segredo (%s) não emite nenhum evento de item", async (_label, remove) => {
    const s = await scenario();
    await subscribe(s);
    const itemId = await life(s, { remove });
    const { all } = await emitted(s);
    expect(all.filter((e) => e.event.startsWith("catalog."))).toEqual([]);
    s.clean(all);
    expect(JSON.stringify(all)).not.toContain(itemId);
  });

  test("resumo da importação: o lote misto conta e lista só o item da equipe", async () => {
    const s = await scenario();
    await subscribe(s);
    await s.as("ana").mutation(api.catalog.importProducts, {
      organizationId: s.organizationId, dryRun: false,
      products: [{ code: SECRET.code, name: SECRET.name, priceCents: 5 }, { ...TWIN, visibility: "admins" }, { code: OPEN.code, name: OPEN.name, priceCents: 26000000 }],
    });
    const { feed, queued, all } = await emitted(s);
    expect(feed.map((e) => e.event)).toEqual(["catalog.items.imported"]);
    expect(queued).toEqual(feed);
    expect(feed[0].payload).toMatchObject({ created: 0, updated: 1, removed: 0, createdItemIds: [], updatedItemIds: [s.openId], removedItemIds: [] });
    s.clean(all);
  });

  test("importação só com itens de gestão não emite nem o resumo vazio", async () => {
    const s = await scenario();
    await subscribe(s);
    await s.as("bia").mutation(api.catalog.importProducts, { organizationId: s.organizationId, dryRun: false, products: [{ code: SECRET.code, name: SECRET.name, priceCents: 5 }] });
    expect((await emitted(s)).all).toEqual([]);
  });

  // Escolha escrita em `lib/catalogSideEffects.ts`: a integração precisa do id para descartar a cópia que já tinha.
  test("item da equipe que vira de gestão: o evento leva só o id e a visibilidade", async () => {
    const s = await scenario();
    await subscribe(s);
    await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.openId], change: { kind: "scope", visibility: "admins" } });
    const { feed, queued } = await emitted(s);
    expect(feed).toEqual([{ event: "catalog.item.updated", payload: { itemId: s.openId, visibility: "admins", changedFields: ["visibility"] } }]);
    expect(queued).toEqual(feed);
  });

  test("segredo que passa a ser da equipe: o evento não conta a disponibilidade nem a nota do tempo de gestão", async () => {
    const s = await scenario();
    await subscribe(s);
    await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.secretId], change: { kind: "scope", visibility: "team" } });
    const { all } = await emitted(s);
    expect(all.length).toBeGreaterThan(0);
    expect(traces(all)).toContain("jardim secreto");
    expect(traces(all)).not.toContain("beltrano inventado");
    expect(JSON.stringify(all)).not.toMatch(/previousAvailability|previousQuantity/);
  });

  test("GET /events pelas chaves de fora: nada do segredo", async () => {
    const s = await scenario();
    await subscribe(s);
    await life(s);
    // Controle: a mudança do item comum chega a quem lê o feed.
    await s.as("ana").mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [s.openId], change: { kind: "category", category: "Sobrados" } });
    vi.setSystemTime(Date.now() + 60_000);
    for (const key of ["caio", "paula", "ia", "edu"] as const) {
      const answer = await s.rest(key, "GET", "/events?limit=100");
      expect([key, answer.status]).toEqual([key, 200]);
      expect(answer.raw).toContain("Aurora");
      s.clean(answer.raw);
    }
  });

  test("módulo desligado: tentar escrever não emite nada", async () => {
    const s = await scenario({ catalog: false });
    await subscribe(s);
    await refusal(s.as("bia").mutation(api.catalogAvailability.setItemAvailability, { itemId: s.secretId, availability: "available" }));
    expect((await emitted(s)).all).toEqual([]);
  });
});
