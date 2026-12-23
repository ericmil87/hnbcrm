// @vitest-environment node
/// <reference types="vite/client" />
/**
 * CAÇA A VAZAMENTO, superfície EXPORTAÇÃO E BACKUP: a planilha do catálogo pedida por quem não é da gestão, os arquivos
 * pedidos pela gestão nas mãos de outra pessoa e o backup completo. Cenário: `catalogLeakHuntSetup.test.ts`.
 */
import * as XLSX from "xlsx";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { CATALOG_EXPORT_DENIED } from "./lib/catalogAccess";
import { attempt, HIDDEN, KEY, OPEN, refusal, scenario, SECRET, traces, useLeakHuntClock, type Person, type Scenario } from "./catalogLeakHuntSetup.test";

useLeakHuntClock();

const job = (s: Scenario, id: Id<"exportJobs">) => s.t.run(async (ctx) => (await ctx.db.get(id))!);
/** O conteúdo do arquivo, em texto. */
async function fileText(s: Scenario, id: Id<"exportJobs">): Promise<string> {
  const { resultStorageId, format, status, error } = await job(s, id);
  expect([status, error]).toEqual(["completed", undefined]);
  const bytes = await s.t.run(async (ctx) => await (await ctx.storage.get(resultStorageId!))!.arrayBuffer());
  if (format !== "xlsx") return new TextDecoder().decode(bytes);
  const book = XLSX.read(bytes, { type: "array" });
  return JSON.stringify(book.SheetNames.map((name) => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1 })));
}
async function exportAs(s: Scenario, who: Person, args: Record<string, unknown> = {}) {
  const id = await s.as(who).mutation(api.catalogExport.createExport, { organizationId: s.organizationId, format: "csv", ...args } as never);
  await s.drain();
  return id as Id<"exportJobs">;
}

describe("planilha pedida por quem não é da gestão", () => {
  test.each(["csv", "xlsx"] as const)("Paula (edit_all) em %s: só os itens da equipe, e a contagem é a deles", async (format) => {
    const s = await scenario();
    const id = await exportAs(s, "paula", { format });
    const content = await fileText(s, id);
    s.clean(content);
    expect(content).toContain(OPEN.name);
    expect(content).toContain(HIDDEN.name);
    expect((await job(s, id)).rowCount).toBe(2);
  });

  test.each([
    ["visão da gestão", { view: "management" }], ["visão 'meus'", { view: "mine" }], ["busca", { search: SECRET.name }], ["categoria", { category: SECRET.category }],
    ["marca", { brand: SECRET.brand }], ["etiqueta", { tag: SECRET.tag }], ["preço", { minPriceCents: SECRET.priceCents }],
    ["campo do ramo", { fieldFilters: [{ key: "bairro", op: "eq", value: SECRET.bairro }] }],
  ])("Paula filtrando por %s recebe o mesmo que num filtro que ninguém atende", async (_label, filter) => {
    const s = await scenario();
    const outcome = async (asked: Record<string, unknown>) => {
      const { status, error, rowCount, resultStorageId } = await job(s, await exportAs(s, "paula", { filter: asked }));
      return { status, error, rowCount, resultStorageId };
    };
    const answer = await outcome(filter);
    expect(answer.resultStorageId).toBeUndefined();
    s.clean(answer);
    expect(answer).toEqual(await outcome({ search: "ninguemtemisso" }));
  });

  test("Paula pedindo pelo id do segredo", async () => {
    const s = await scenario();
    const id = await exportAs(s, "paula", { filter: { productIds: [s.secretId, s.companySecretId, s.openId] } });
    s.clean(await fileText(s, id));
    expect((await job(s, id)).rowCount).toBe(1);
  });

  test.each(["caio", "edu", "nadia", "bia"] as const)("%s não exporta, nem lista, nem baixa", async (who) => {
    const s = await scenario();
    const boss = await exportAs(s, "ana");
    const org = { organizationId: s.organizationId };
    expect(await refusal(s.as(who).mutation(api.catalogExport.createExport, { ...org, format: "csv" }))).toBe(CATALOG_EXPORT_DENIED);
    expect(await refusal(s.as(who).query(api.catalogExport.listExports, org))).toBe(CATALOG_EXPORT_DENIED);
    expect(await refusal(s.as(who).query(api.catalogExport.downloadUrl, { ...org, jobId: boss }))).toBe(CATALOG_EXPORT_DENIED);
  });

  test("módulo desligado: nem a gestão exporta", async () => {
    const s = await scenario({ catalog: false });
    await refusal(s.as("ana").mutation(api.catalogExport.createExport, { organizationId: s.organizationId, format: "csv" }));
    expect(await s.as("ana").query(api.catalogExport.listExports, { organizationId: s.organizationId })).toEqual([]);
  });
});

describe("o arquivo da gestão nas mãos de quem não é", () => {
  test("controle: o arquivo da Ana leva o segredo", async () => {
    const s = await scenario();
    const id = await exportAs(s, "ana");
    expect(traces(await fileText(s, id))).toContain("jardim secreto");
    expect((await job(s, id)).rowCount).toBe(4);
  });

  test("Paula não lista nem baixa a planilha da Ana pela tela do catálogo", async () => {
    const s = await scenario();
    const id = await exportAs(s, "ana", { filter: { search: SECRET.name } });
    expect(await s.as("paula").query(api.catalogExport.listExports, { organizationId: s.organizationId })).toEqual([]);
    expect(await s.as("paula").query(api.catalogExport.downloadUrl, { organizationId: s.organizationId, jobId: id })).toBeNull();
  });

  test("Paula não a alcança por Configurações → Dados (nem o filtro, que cita o segredo)", async () => {
    const s = await scenario();
    const id = await exportAs(s, "ana", { filter: { search: SECRET.name, brand: SECRET.brand } });
    expect(await s.as("paula").query(api.exports.getExportJobs, { organizationId: s.organizationId })).toEqual([]);
    expect(await s.as("paula").query(api.exports.getExportJob, { organizationId: s.organizationId, jobId: id })).toBeNull();
    expect(await s.as("paula").query(api.exports.getExportDownloadUrl, { organizationId: s.organizationId, jobId: id })).toBeNull();
  });

  test("a chave da Paula não a alcança por GET /exports, /exports/get e /exports/download", async () => {
    const s = await scenario();
    const id = await exportAs(s, "ana", { filter: { search: SECRET.name } });
    const list = await s.rest("paula", "GET", "/exports");
    expect(list.status).toBe(200);
    s.clean(list.raw);
    expect(list.raw).not.toContain(id);
    for (const route of ["get", "download"]) {
      const answer = await s.rest("paula", "GET", `/exports/${route}?id=${encodeURIComponent(id)}`);
      expect(answer.status).toBe(404);
      s.clean(answer.raw);
    }
  });

  test("a organização B não a baixa", async () => {
    const s = await scenario();
    const id = await exportAs(s, "ana");
    expect(await s.as(s.olga).query(api.catalogExport.downloadUrl, { organizationId: s.otherOrgId, jobId: id })).toBeNull();
    await refusal(s.as(s.olga).query(api.catalogExport.downloadUrl, { organizationId: s.organizationId, jobId: id }));
  });

  test("o Gil deixa de ser gerente: a planilha que ele pediu antes não pode mais ser baixada por ele", async () => {
    const s = await scenario();
    const id = await exportAs(s, "gil");
    expect(traces(await fileText(s, id))).toContain("jardim secreto");
    await s.t.run(async (ctx) => {
      const paula = (await ctx.db.get(s.people.paula.memberId))!;
      await ctx.db.patch(s.people.gil.memberId, { role: "agent", permissions: paula.permissions });
    });
    expect(await s.as("gil").query(api.catalog.getProduct, { organizationId: s.organizationId, productId: s.secretId })).toBeNull();
    expect(await s.as("gil").query(api.catalogExport.downloadUrl, { organizationId: s.organizationId, jobId: id })).toBeNull();
  });

  test("o Gil deixa de ser gerente: a planilha também sai das listas e de Configurações → Dados; tarefa sem o carimbo conta como da gestão", async () => {
    const s = await scenario();
    // Gerente com acesso a Dados.
    await s.t.run((ctx) => ctx.db.patch(s.people.gil.memberId, { permissions: { ...DEFAULT_PERMISSIONS.manager, settings: "manage" } as never }));
    const id = await exportAs(s, "gil");
    const org = { organizationId: s.organizationId };
    expect(await s.as("gil").query(api.exports.getExportDownloadUrl, { ...org, jobId: id })).toBeTruthy();
    await s.t.run(async (ctx) => {
      const paula = (await ctx.db.get(s.people.paula.memberId))!;
      await ctx.db.patch(s.people.gil.memberId, { role: "agent", permissions: paula.permissions });
    });
    for (const old of [false, true]) {
      if (old) await s.t.run((ctx) => ctx.db.patch(id, { managementView: undefined }));
      expect(await s.as("gil").query(api.catalogExport.listExports, org)).toEqual([]);
      expect(await s.as("gil").query(api.exports.getExportJobs, org)).toEqual([]);
      expect(await s.as("gil").query(api.exports.getExportJob, { ...org, jobId: id })).toBeNull();
      expect(await s.as("gil").query(api.exports.getExportDownloadUrl, { ...org, jobId: id })).toBeNull();
      expect(await s.as("ana").query(api.catalogExport.downloadUrl, { ...org, jobId: id })).toBeTruthy();
    }
  });

  test("a Paula baixa a que ela mesma pediu, na tela do catálogo e em Dados", async () => {
    const s = await scenario();
    const id = await exportAs(s, "paula");
    expect((await job(s, id)).managementView).toBe(false);
    expect(await s.as("paula").query(api.catalogExport.downloadUrl, { organizationId: s.organizationId, jobId: id })).toBeTruthy();
    expect(await s.as("paula").query(api.exports.getExportDownloadUrl, { organizationId: s.organizationId, jobId: id })).toBeTruthy();
  });

  test("o Gil deixa de ser gerente com a planilha ainda na fila: ela sai com os olhos de agora", async () => {
    const s = await scenario();
    const id = await s.as("gil").mutation(api.catalogExport.createExport, { organizationId: s.organizationId, format: "csv" });
    await s.t.run(async (ctx) => {
      const paula = (await ctx.db.get(s.people.paula.memberId))!;
      await ctx.db.patch(s.people.gil.memberId, { role: "agent", permissions: paula.permissions });
    });
    await s.drain();
    s.clean(await fileText(s, id));
  });
});

describe("a contagem da exportação da gestão", () => {
  test("auditoria: o registro da exportação da Ana não dá ao Caio o total com os itens de gestão", async () => {
    const s = await scenario();
    await exportAs(s, "ana");
    const { logs } = await s.as("caio").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, entityType: "exportJob" });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.map((log: { metadata?: { rowCount?: number } }) => log.metadata?.rowCount).filter((n: unknown) => n !== undefined)).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain("(4 registros)");
    // O tamanho em bytes cresce com os itens escondidos: diz o mesmo que o total.
    expect(logs.filter((log: { metadata?: object }) => log.metadata && "size" in log.metadata)).toEqual([]);
  });

  test("evento export.completed da planilha da Ana não leva o total com os itens de gestão", async () => {
    const s = await scenario();
    await exportAs(s, "ana");
    const events = await s.t.run(async (ctx) => (await ctx.db.query("eventFeed").collect()).filter((e) => e.event === "export.completed"));
    expect(events).toHaveLength(1);
    expect((events[0].payload as { rowCount?: number }).rowCount).not.toBe(4);
    expect(events[0].payload).not.toHaveProperty("rowCount");
    expect(events[0].payload).not.toHaveProperty("size");
  });

  test("auditoria: o filtro usado na exportação (que cita o segredo) não aparece para o Caio", async () => {
    const s = await scenario();
    await exportAs(s, "ana", { filter: { search: SECRET.name, brand: SECRET.brand, tag: SECRET.tag, productIds: [s.secretId] } });
    s.clean((await s.as("caio").query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId })).logs);
    s.clean(await s.t.run(async (ctx) => (await ctx.db.query("eventFeed").collect()).map((e) => e.payload)));
  });
});

describe("backup completo", () => {
  const backup = async (s: Scenario, who: Person) => {
    const id = (await s.as(who).mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "json", scope: "full_backup" })) as Id<"exportJobs">;
    await s.drain();
    return id;
  };

  // DECISÃO PENDENTE: backup completo leva itens de gestão a quem tem settings:manage
  test("pedido pela Paula: leva o segredo inteiro (comportamento atual)", async () => {
    const s = await scenario();
    const id = await backup(s, "paula");
    expect(traces(await fileText(s, id))).toEqual(expect.arrayContaining(["jardim secreto", "98765400", "vila sigilosa", "beltrano inventado"]));
    expect(await s.as("paula").query(api.exports.getExportJob, { organizationId: s.organizationId, jobId: id })).not.toBeNull();
  });

  // DECISÃO PENDENTE: backup completo leva itens de gestão a quem tem settings:manage
  test("pedido pela Ana: a Paula também o baixa, pela tela e pela chave de API (comportamento atual)", async () => {
    const s = await scenario();
    const id = await backup(s, "ana");
    expect(await s.as("paula").query(api.exports.getExportDownloadUrl, { organizationId: s.organizationId, jobId: id })).toEqual(expect.any(String));
    const answer = await s.t.fetch(`/api/v1/exports/download?id=${encodeURIComponent(id)}`, { headers: { "X-API-Key": KEY("paula") } });
    expect(answer.status).toBe(200);
    expect(traces(await answer.text())).toContain("jardim secreto");
  });

  test.each(["caio", "edu", "nadia", "bia"] as const)("%s, sem settings: manage, não pede nem baixa", async (who) => {
    const s = await scenario();
    const id = await backup(s, "ana");
    await refusal(s.as(who).mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "json", scope: "full_backup" }));
    for (const read of [
      s.as(who).query(api.exports.getExportJobs, { organizationId: s.organizationId }),
      s.as(who).query(api.exports.getExportJob, { organizationId: s.organizationId, jobId: id }),
      s.as(who).query(api.exports.getExportDownloadUrl, { organizationId: s.organizationId, jobId: id }),
    ]) {
      const answer = await attempt<unknown>(read);
      expect(JSON.stringify(answer) ?? "").not.toMatch(/https?:/);
    }
  });

  test("a exportação de contatos, leads ou tarefas não leva item do catálogo", async () => {
    const s = await scenario();
    for (const entity of ["contacts", "leads", "tasks"] as const) {
      const id = (await s.as("paula").mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "csv", scope: "entity", entity })) as Id<"exportJobs">;
      await s.drain();
      s.clean(await fileText(s, id));
    }
  });

  test("exports.createExportJob não aceita produtos (o caminho que não passa pela porta do catálogo)", async () => {
    const s = await scenario();
    const denied = await s.as("paula").mutation(api.exports.createExportJob, { organizationId: s.organizationId, format: "csv", scope: "entity", entity: "products" } as never)
      .then(() => "passou", (e: Error) => e.message);
    expect(denied).not.toBe("passou");
  });
});
