// @vitest-environment node
/// <reference types="vite/client" />
/**
 * CAÇA A VAZAMENTO do catálogo: cenário compartilhado pelos `catalogLeakHunt*.test.ts` e os controles positivos dele.
 *
 * O segredo é o item de gestão da Bia ("Cobertura Jardim Secreto") e um item de gestão da empresa ("Galpão Reserva
 * Diretoria"). Cada tentativa, nos outros arquivos, é UM teste: alguém que não os alcança tenta ler, contar ou alterar.
 * Vazamento novo provado fica `test.skip` com `// VAZAMENTO:`; tire o `skip` ao corrigir.
 *
 * Mora num `.test.ts` porque só esse nome é aceito por `catalogSeams.test.ts` e ignorado pelos guards de escrita e pelo
 * empacotador do Convex. Os controles abaixo só se registram quando este é o arquivo em execução.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeProduct, type CatalogProductInput } from "./lib/catalog";
import { openItemWrites } from "./lib/catalogItemStore";
import { scopeFields } from "./lib/catalogScope";
import { cancelPendingJobs, trackT } from "./lib/pendingJobs.test-helper";
import { DEFAULT_PERMISSIONS, type Role } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

/** Quarta-feira, 30/09/2026, 12:00 em São Paulo. */
export const NOW = Date.UTC(2026, 8, 30, 15, 0);
export const DAY = 86_400_000;

export const SECRET = {
  name: "Cobertura Jardim Secreto",
  code: "CJS-777",
  externalCode: "ERP-SIGILO-9",
  category: "Coberturas Ocultas",
  brand: "Construtora Miragem",
  tag: "ultrassecreto",
  alias: "apelido velado",
  priceCents: 98765400,
  scheduledCents: 91234500,
  bairro: "Vila Sigilosa",
  quartos: 7,
  link: "https://imoveis.exemplo.test/jardim-secreto",
  note: "sinal pago pelo Beltrano Inventado",
  attachment: "planta-sigilosa.pdf",
  photo: "foto-sigilosa.png",
  flagNote: "confirmar metragem da dona",
} as const;
export const COMPANY_SECRET = { name: "Galpão Reserva Diretoria", code: "GRD-888", priceCents: 77665500 } as const;
export const HIDDEN = { name: "Quitinete Arquivada", code: "QTA-5", priceCents: 4321000 } as const;
export const OPEN = { name: "Casa Aurora", code: "CASA-1", priceCents: 25000000 } as const;

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
/** O que denuncia o segredo em qualquer resposta, sem caixa nem acento. */
const NEEDLES = [
  "jardim secreto", "cjs-777", "erp-sigilo", "coberturas ocultas", "construtora miragem", "ultrassecreto", "apelido velado",
  "98765400", "987.654", "91234500", "912.345", "vila sigilosa", "jardim-secreto", "beltrano inventado", "planta-sigilosa",
  "foto-sigilosa", "metragem da dona", "galpao reserva", "grd-888", "77665500", "776.655",
];
export const HIDDEN_NEEDLES = ["quitinete", "qta-5", "4321000", "43.210"];

const text = (value: unknown) => fold(typeof value === "string" ? value : (JSON.stringify(value) ?? ""));
/** Quais sinais do segredo aparecem em `value`. `echo` = o que a própria pessoa digitou e a resposta pode devolver. */
export function traces(value: unknown, needles: readonly string[] = NEEDLES, echo: string[] = []): string[] {
  let body = text(value);
  for (const typed of echo) body = body.replaceAll(fold(typed), "");
  return needles.filter((needle) => body.includes(fold(needle)));
}

type Who = { userId: Id<"users">; memberId: Id<"teamMembers"> };
export type Person = "ana" | "gil" | "bia" | "caio" | "edu" | "nadia" | "paula" | "ia";
/** Quem NÃO pode alcançar o segredo pelo app. */
export const OUTSIDERS = ["caio", "edu", "nadia", "paula"] as const;
export type KeyName = "ana" | "bia" | "caio" | "edu" | "paula" | "ia" | "orgB";
/** Chaves que não alcançam o segredo e podem ler o catálogo. */
export const OUTSIDER_KEYS = ["caio", "edu", "paula", "ia", "orgB"] as const;
export const KEY = (name: KeyName) => `hnb_test_caca_${name}_0001`;

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Extra = Partial<Omit<Doc<"catalogItems">, "_id" | "_creationTime" | "visibility" | "ownerMemberId">>;
type Scope = { visibility?: "team" | "admins"; ownerMemberId?: Id<"teamMembers"> };

async function plant(t: TestConvex<typeof schema>, organizationId: Id<"organizations">, input: CatalogProductInput, scope: Scope = {}, extra: Extra = {}) {
  return await t.run(async (ctx) => {
    const items = openItemWrites(ctx, organizationId);
    const id = await items.insert({
      organizationId, ...normalizeProduct(input), ...(scope.ownerMemberId ? { ownerMemberId: scope.ownerMemberId } : {}),
      ...scopeFields(scope), createdAt: NOW, updatedAt: NOW, ...extra,
    });
    await items.flush();
    return id;
  });
}

/** Monta as duas organizações. O histórico, a sinalização e a faixa de preço do segredo nascem pelas funções de verdade. */
export async function scenario(opts: { catalog?: boolean; released?: boolean; shop?: boolean } = {}) {
  vi.setSystemTime(NOW);
  const t = trackT(convexTest(schema, modules));
  const at = { createdAt: NOW, updatedAt: NOW };
  const names: KeyName[] = ["ana", "bia", "caio", "edu", "paula", "ia", "orgB"];
  const hashes = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await sha256Hex(KEY(name))]))) as Record<KeyName, string>;

  const base = await t.run(async (ctx) => {
    const org = (slug: string) =>
      ctx.db.insert("organizations", {
        name: slug, slug,
        settings: {
          timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true },
          catalog: {
            released: true, extensions: { shop: true }, aiSharesQuantity: true,
            memberItems: { enabled: true, allowTeam: true, allowAdmins: true, teamUpdatesAvailability: true },
          },
          aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
        },
        ...at,
      });
    const organizationId = await org("org-a");
    const otherOrgId = await org("org-b");
    const member = async (orgId: Id<"organizations">, name: string, role: Role, permissions?: Record<string, string>): Promise<Who> => {
      const userId = await ctx.db.insert("users", { email: `${name}@caca.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: orgId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active",
        ...(role === "ai" ? { agentProfile: { kind: "attendant" as const, mode: "autopilot" as const, disclosureMode: "on_demand" as const } } : {}),
        ...(permissions ? { permissions: { ...DEFAULT_PERMISSIONS[role], ...permissions } as never } : {}), ...at,
      });
      return { userId, memberId };
    };
    const people: Record<Person, Who> = {
      ana: await member(organizationId, "Ana", "admin"),
      gil: await member(organizationId, "Gil", "manager"),
      bia: await member(organizationId, "Bia", "agent", { catalog: "edit_own" }),
      caio: await member(organizationId, "Caio", "agent", { catalog: "edit_own", auditLogs: "view" }),
      edu: await member(organizationId, "Edu", "agent", { catalog: "view" }),
      nadia: await member(organizationId, "Nádia", "agent", { catalog: "none", auditLogs: "view" }),
      paula: await member(organizationId, "Paula", "agent", { catalog: "edit_all", settings: "manage", auditLogs: "view" }),
      ia: await member(organizationId, "Atendente (IA)", "ai", { catalog: "manage", auditLogs: "view" }),
    };
    const olga = await member(otherOrgId, "Olga", "admin");
    const a = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...a.settings, aiConfig: { ...a.settings.aiConfig!, lgpdAck: { acceptedAt: NOW, acceptedBy: people.ana.memberId } } },
    });

    const key = (name: KeyName, orgId: Id<"organizations">, teamMemberId: Id<"teamMembers">, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("apiKeys", { organizationId: orgId, teamMemberId, name, keyHash: hashes[name], isActive: true, createdAt: NOW, ...extra } as never);
    for (const name of ["ana", "bia", "caio", "paula", "ia"] as const) await key(name, organizationId, people[name].memberId);
    const zero = Object.fromEntries(Object.keys(DEFAULT_PERMISSIONS.admin).map((category) => [category, "none"]));
    await key("edu", organizationId, people.edu.memberId, { permissions: { ...zero, catalog: "view" } });
    await key("orgB", otherOrgId, olga.memberId);
    await ctx.db.insert("eventFeedSettings", { organizationId, enabled: true, updatedAt: NOW });

    const defs = [
      { key: "bairro", label: "Bairro", type: "text" as const },
      { key: "quartos", label: "Quartos", type: "number" as const },
    ];
    for (const [order, def] of defs.entries()) {
      await ctx.db.insert("catalogFieldDefs", { organizationId, ...def, filterable: true, aiVisible: true, order, ...at });
    }
    await ctx.db.insert("catalogProfileTraits", {
      organizationId, name: "Vista", key: "vista", values: [{ value: "mar", synonyms: ["oceano"] }, { value: "rua", synonyms: [] }], multi: true, order: 0, ...at,
    });

    const upload = async (name: string, mimeType: string, kind: "catalog_image" | "catalog_attachment", body: string) => {
      const storageId = await ctx.storage.store(new Blob([body], { type: mimeType }));
      const fileId = await ctx.db.insert("files", {
        organizationId, storageId, name, mimeType, size: body.length, fileType: "other", uploadedBy: people.bia.memberId, metadata: { kind }, createdAt: NOW,
      });
      return { fileId, url: (await ctx.storage.getUrl(storageId))! };
    };
    const photo = await upload(SECRET.photo, "image/png", "catalog_image", "bytes da foto sigilosa");
    const attachment = await upload(SECRET.attachment, "application/pdf", "catalog_attachment", "bytes da planta sigilosa");
    const loosePhoto = await upload("foto-solta-da-bia.png", "image/png", "catalog_image", "bytes da foto solta");

    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...at });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, ...at });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], ...at });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente Fictício", contactId, boardId, stageId, assignedTo: people.ia.memberId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, ...at,
    });
    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "555000111", status: "active", ...at,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", lastInboundAt: NOW, messageCount: 0, ...at,
    });
    return { organizationId, otherOrgId, people, olga, photo, attachment, loosePhoto, leadId, contactId, conversationId };
  });
  const { organizationId, otherOrgId, people, photo, attachment } = base;

  const openId = await plant(t, organizationId, { ...OPEN, category: "Casas", brand: "Imobiliária Exemplo", tags: ["destaque"] }, {}, { fields: { bairro: "Centro Inventado", quartos: 2 } });
  const hiddenId = await plant(t, organizationId, { ...HIDDEN, visible: false }, {}, { fields: { quartos: 1 } });
  const secretId = await plant(
    t, organizationId,
    {
      name: SECRET.name, code: SECRET.code, externalCode: SECRET.externalCode, category: SECRET.category, brand: SECRET.brand,
      tags: [SECRET.tag], aliases: [SECRET.alias], priceCents: SECRET.priceCents, imageUrls: [photo.url], attributes: [{ name: "Vista", value: "mar" }],
    },
    { visibility: "admins", ownerMemberId: people.bia.memberId },
    {
      fields: { bairro: SECRET.bairro, quartos: SECRET.quartos }, link: SECRET.link, imageFiles: [{ url: photo.url, fileId: photo.fileId }],
      attachments: [{ fileId: attachment.fileId, name: SECRET.attachment, mimeType: "application/pdf", size: 24 }],
    },
  );
  const companySecretId = await plant(t, organizationId, { ...COMPANY_SECRET }, { visibility: "admins" });
  const foreignId = await plant(t, otherOrgId, { code: "FORA-1", name: "Terreno de Fora", priceCents: 100 });
  await t.run(async (ctx) => {
    for (const { fileId } of [photo, attachment]) {
      const file = (await ctx.db.get(fileId))!;
      await ctx.db.patch(fileId, { metadata: { ...file.metadata, productId: secretId } });
    }
  });

  const as = (who: Person | Who) => t.withIdentity({ subject: `${(typeof who === "string" ? people[who] : who).userId}|s1` });
  await as("bia").mutation(api.catalogPrices.setScheduledPrices, { itemId: secretId, scheduledPrices: [{ priceCents: SECRET.scheduledCents, startsAt: NOW + DAY }] });
  await as("bia").mutation(api.catalogAvailability.setItemAvailability, { itemId: secretId, quantity: 3, note: SECRET.note });
  const { flagId } = await as("ana").mutation(api.catalogFlags.flagItem, { itemId: secretId, reason: "info", note: SECRET.flagNote });
  const { flagId: companyFlagId } = await as("bia").mutation(api.catalogFlags.flagItem, { itemId: openId, reason: "photo" }).then(() =>
    as("ana").mutation(api.catalogFlags.flagItem, { itemId: companySecretId, reason: "price" }),
  );
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.setSystemTime(NOW);
  // Os gates por último: o cenário nasce com tudo ligado.
  if (opts.catalog === false || opts.released === false || opts.shop === false) {
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, {
        settings: {
          ...org.settings,
          modules: { ...org.settings.modules, catalog: opts.catalog ?? true },
          catalog: { ...org.settings.catalog, released: opts.released ?? true, extensions: { shop: opts.shop ?? true } },
        },
      });
    });
  }

  const ids = [secretId, companySecretId, photo.fileId, attachment.fileId, flagId, companyFlagId] as string[];
  const secretDocs = () =>
    t.run(async (ctx) => [await ctx.db.get(secretId), await ctx.db.get(companySecretId), await ctx.db.get(photo.fileId), await ctx.db.get(attachment.fileId)]);
  const before = await secretDocs();
  return {
    t, ...base, as, openId, hiddenId, secretId, companySecretId, foreignId, flagId, companyFlagId,
    plant: (input: CatalogProductInput, scope: Scope = {}, extra: Extra = {}) => plant(t, organizationId, input, scope, extra),
    /** Nem conteúdo nem id do segredo em `value`. */
    clean(value: unknown, echo: string[] = []) {
      expect(traces(value, [...NEEDLES, ...ids], [...echo])).toEqual([]);
    },
    /** Os dois itens e os arquivos dele continuam byte a byte como estavam. */
    async untouched() {
      expect(await secretDocs()).toEqual(before);
    },
    /** Cancela o que ficou agendado: antes de montar um segundo cenário no mesmo teste. */
    close: () => cancelPendingJobs(t),
    drain: () => t.finishAllScheduledFunctions(vi.runAllTimers),
    async rest(key: KeyName, method: "GET" | "POST", path: string, body?: unknown) {
      const resp = await t.fetch(`/api/v1${path}`, {
        method, headers: { "X-API-Key": KEY(key), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const raw = await resp.text();
      return { status: resp.status, raw, json: JSON.parse(raw) as Record<string, any> };
    },
  };
}
export type Scenario = Awaited<ReturnType<typeof scenario>>;

export const page = (numItems = 50, cursor: string | null = null) => ({ numItems, cursor });

/** Segue o cursor até o fim. */
export async function drainPages<T>(read: (cursor: string | null) => Promise<{ page: T[]; isDone: boolean; continueCursor: string }>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 20; guard++) {
    const result = await read(cursor);
    out.push(...result.page);
    if (result.isDone) return out;
    cursor = result.continueCursor;
  }
  throw new Error("a paginação não termina");
}

/** Relógio falso em cada teste. Chame no topo do arquivo. */
export function useLeakHuntClock() {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
}

/** Erro de quem escreveu o teste (argumento errado, função que não existe): não pode passar por recusa. */
const HARNESS_ERROR = /validat(or|ion) error|unexpected field|missing required field|does not match|Expected a Convex function|Could not find|is not a function|Cannot read|Unable to decode|Expected ID for table/i;

/** O texto que a pessoa recebe quando a chamada é recusada. */
export function told(error: unknown): string {
  const data = (error as { data?: unknown }).data;
  const message = String(data ?? (error as Error).message);
  if (HARNESS_ERROR.test(message)) throw error;
  return message.startsWith('"') ? String(JSON.parse(message)) : message;
}

/** A resposta ou, se recusada, o texto da recusa. */
export async function attempt<T>(promise: Promise<T>): Promise<T | string> {
  return await promise.catch(told);
}

/** Exige a recusa e devolve o texto dela. */
export async function refusal(promise: Promise<unknown>): Promise<string> {
  let passed = false;
  const message = await promise.then(() => ((passed = true), ""), told);
  if (passed) throw new Error("a chamada passou, e deveria recusar");
  return message;
}

// ── Controles positivos: sem eles, "não apareceu" poderia ser só um cenário quebrado ───────────────────────────────

if (expect.getState().testPath?.endsWith("catalogLeakHuntSetup.test.ts")) {
  useLeakHuntClock();
  describe("controles do cenário", () => {
    test.each(["ana", "gil", "bia"] as const)("%s vê o segredo inteiro, e os sinais são reconhecidos", async (who) => {
      const s = await scenario();
      const me = s.as(who);
      const detail = await me.query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId: s.secretId, now: NOW });
      expect(traces(detail)).toEqual(expect.arrayContaining([
        "jardim secreto", "cjs-777", "erp-sigilo", "coberturas ocultas", "construtora miragem", "ultrassecreto", "98765400", "91234500",
        "vila sigilosa", "jardim-secreto", "beltrano inventado", "planta-sigilosa",
      ]));
      expect(traces(await me.query(api.catalogAvailability.listAvailabilityHistory, { itemId: s.secretId }))).toContain("beltrano inventado");
      expect(await me.query(api.catalogFlags.listItemFlags, { itemId: s.secretId })).toHaveLength(1);
      expect((await me.query(api.catalog.searchProducts, { organizationId: s.organizationId, query: "miragem" })).map((r) => r.product._id)).toEqual([s.secretId]);
      expect(traces(await me.query(api.catalog.listFilterOptions, { organizationId: s.organizationId }))).toContain("coberturas ocultas");
    });

    test("a chave da dona lê o segredo pela API", async () => {
      const s = await scenario();
      const { status, raw } = await s.rest("bia", "GET", `/catalog/items/get?code=${SECRET.code}`);
      expect(status).toBe(200);
      expect(traces(raw)).toContain("jardim secreto");
    });

    test("as chaves e as pessoas de fora alcançam o item comum", async () => {
      const s = await scenario();
      for (const who of ["caio", "edu", "paula"] as const) {
        expect((await s.as(who).query(api.catalog.getProduct, { organizationId: s.organizationId, productId: s.openId }))?.name).toBe(OPEN.name);
        expect((await s.rest(who, "GET", `/catalog/items/get?code=${OPEN.code}`)).status).toBe(200);
      }
      expect((await s.rest("ia", "GET", `/catalog/items/get?code=${OPEN.code}`)).status).toBe(200);
      expect((await s.rest("orgB", "GET", "/catalog/items/get?code=FORA-1")).status).toBe(200);
    });
  });
}
