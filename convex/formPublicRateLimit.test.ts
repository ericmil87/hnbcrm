/// <reference types="vite/client" />
/**
 * Tetos do formulário público (`lib/formRateLimit.ts`):
 *  - por IP por formulário (60/h): o 61º envio do mesmo IP recebe 429 sem gravar nada;
 *  - por destinatário da confirmação (3/dia, todos os formulários): o envio continua
 *    valendo, só o e-mail de confirmação deixa de ser agendado.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  FORM_CONFIRMATION_LIMIT_PER_DAY,
  FORM_IP_LIMIT_PER_HOUR,
  FORM_RATE_LIMIT_MESSAGE,
  formConfirmationThrottleKey,
  formIpThrottleKey,
  retryAfterSeconds,
} from "./lib/formRateLimit";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 17, 15, 0);
const IP = "203.0.113.7";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed(t: TestConvex<typeof schema>, opts: { confirmation?: boolean; slug?: string } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Form",
      slug: `org-${opts.slug ?? "form"}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", {});
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const formId = await ctx.db.insert("forms", {
      organizationId,
      name: "Contato",
      slug: opts.slug ?? "contato-limite",
      status: "published",
      fields: [
        { id: "f1", type: "text", label: "Nome", isRequired: false },
        { id: "f2", type: "email", label: "E-mail", isRequired: false, crmMapping: { entity: "contact", field: "email" } },
      ],
      theme: { primaryColor: "#000", backgroundColor: "#fff", textColor: "#000", borderRadius: "md", showBranding: false },
      settings: {
        submitButtonText: "Enviar",
        successMessage: "ok",
        notifyOnSubmission: false,
        leadTitle: "Lead do site",
        boardId,
        stageId,
        assignmentMode: "none",
        defaultPriority: "medium",
        defaultTemperature: "cold",
        tags: [],
        honeypotEnabled: true,
        ...(opts.confirmation ? { confirmationEmail: { enabled: true, subject: "Recebemos" } } : {}),
      },
      createdBy: adminId,
      submissionCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, formId };
  });
}

function submit(
  t: TestConvex<typeof schema>,
  formId: Id<"forms">,
  i: number,
  extra: Record<string, unknown> = {},
) {
  return t.mutation(internal.formSubmissions.internalProcessSubmission, {
    formId,
    // Dados diferentes a cada envio: o detector de duplicata (60 s) não entra no caminho.
    data: { f1: `Pessoa ${i}`, f2: `pessoa${i}@cliente.com.br` },
    honeypotTriggered: false,
    ...extra,
  });
}

async function count(t: TestConvex<typeof schema>, table: "formSubmissions" | "leads") {
  return await t.run(async (ctx) => (await ctx.db.query(table).collect()).length);
}

async function confirmationJobs(t: TestConvex<typeof schema>): Promise<string[]> {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((j) => j.name.includes("sendConfirmationEmail"))
      .map((j) => (j.args[0] as { toEmail: string }).toEmail),
  );
}

describe("chaves do teto (puras)", () => {
  test("nunca guardam IP nem e-mail crus e separam por formulário", async () => {
    const a = await formIpThrottleKey(IP, "form_a");
    const b = await formIpThrottleKey(IP, "form_b");
    expect(a).toMatch(/^form ip:[0-9a-f]{16}$/);
    expect(a).not.toContain(IP);
    expect(a).not.toBe(b);
    expect(await formIpThrottleKey(null, "form_a")).toBeNull();
    expect(await formIpThrottleKey("  ", "form_a")).toBeNull();

    const c = await formConfirmationThrottleKey(" Pessoa@Cliente.com.br ");
    expect(c).toMatch(/^form confirm:[0-9a-f]{16}$/);
    expect(c).toBe(await formConfirmationThrottleKey("pessoa@cliente.com.br"));
    expect(c).not.toContain("cliente");
    expect(await formConfirmationThrottleKey("")).toBeNull();
  });

  test("retryAfterSeconds arredonda para cima e nunca é zero", () => {
    expect(retryAfterSeconds(0)).toBe(1);
    expect(retryAfterSeconds(1)).toBe(1);
    expect(retryAfterSeconds(1500)).toBe(2);
  });
});

describe("teto por IP por formulário", () => {
  test(`o envio ${FORM_IP_LIMIT_PER_HOUR + 1} do mesmo IP é recusado sem gravar nada`, async () => {
    const t = convexTest(schema, modules);
    const { formId } = await seed(t);
    for (let i = 0; i < FORM_IP_LIMIT_PER_HOUR; i++) {
      const r = await submit(t, formId, i, { clientIpKey: IP });
      expect(r.success).toBe(true);
    }
    const before = { subs: await count(t, "formSubmissions"), leads: await count(t, "leads") };
    const form = await t.run(async (ctx) => ctx.db.get(formId));

    const blocked = await submit(t, formId, 999, { clientIpKey: IP });
    expect(blocked).toMatchObject({ success: false, rateLimited: true, message: FORM_RATE_LIMIT_MESSAGE });
    expect(blocked.retryAfterSeconds).toBe(60 * 60);
    expect(await count(t, "formSubmissions")).toBe(before.subs);
    expect(await count(t, "leads")).toBe(before.leads);
    expect((await t.run(async (ctx) => ctx.db.get(formId)))?.submissionCount).toBe(form?.submissionCount);
  });

  test("o spam do honeypot também conta no teto", async () => {
    const t = convexTest(schema, modules);
    const { formId } = await seed(t);
    for (let i = 0; i < FORM_IP_LIMIT_PER_HOUR; i++) {
      await submit(t, formId, i, { clientIpKey: IP, honeypotTriggered: true });
    }
    const blocked = await submit(t, formId, 999, { clientIpKey: IP, honeypotTriggered: true });
    expect(blocked.rateLimited).toBe(true);
  });

  test("outro IP, outro formulário e a janela seguinte continuam passando", async () => {
    const t = convexTest(schema, modules);
    const { formId } = await seed(t);
    const { formId: otherForm } = await seed(t, { slug: "outro-form" });
    for (let i = 0; i < FORM_IP_LIMIT_PER_HOUR; i++) await submit(t, formId, i, { clientIpKey: IP });

    expect((await submit(t, formId, 1000, { clientIpKey: IP })).rateLimited).toBe(true);
    expect((await submit(t, formId, 1001, { clientIpKey: "198.51.100.9" })).success).toBe(true);
    expect((await submit(t, otherForm, 1002, { clientIpKey: IP })).success).toBe(true);
    // Sem IP (chamada interna ou borda sem cabeçalho): sem teto por IP.
    expect((await submit(t, formId, 1003)).success).toBe(true);

    vi.setSystemTime(NOW + 60 * 60 * 1000);
    expect((await submit(t, formId, 1004, { clientIpKey: IP })).success).toBe(true);
  });

  test("a chave gravada não tem o IP", async () => {
    const t = convexTest(schema, modules);
    const { formId } = await seed(t);
    await submit(t, formId, 1, { clientIpKey: IP });
    const keys = await t.run(async (ctx) => (await ctx.db.query("authEmailThrottle").collect()).map((r) => r.email));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^form ip:/);
    expect(keys[0]).not.toContain(IP);
  });
});

describe("teto de e-mails de confirmação por destinatário", () => {
  test(`depois de ${FORM_CONFIRMATION_LIMIT_PER_DAY} no dia, o envio vale mas a confirmação é pulada`, async () => {
    const t = convexTest(schema, modules);
    const { formId } = await seed(t, { confirmation: true });
    const { formId: otherForm } = await seed(t, { confirmation: true, slug: "outro-conf" });
    const victim = "vitima@exemplo-real.com.br";
    for (let i = 0; i < FORM_CONFIRMATION_LIMIT_PER_DAY; i++) {
      const target = i % 2 === 0 ? formId : otherForm; // soma entre formulários
      const r = await submit(t, target, i, { data: { f1: `Pessoa ${i}`, f2: victim } });
      expect(r.success).toBe(true);
    }
    expect(await confirmationJobs(t)).toHaveLength(FORM_CONFIRMATION_LIMIT_PER_DAY);

    const r = await submit(t, formId, 99, { data: { f1: "Mais um", f2: "VITIMA@exemplo-real.com.br" } });
    expect(r.success).toBe(true);
    expect(r.leadId).toBeDefined();
    expect(await confirmationJobs(t)).toHaveLength(FORM_CONFIRMATION_LIMIT_PER_DAY);

    // Outro destinatário não é afetado.
    await submit(t, formId, 100, { data: { f1: "Outra", f2: "outra@cliente.com.br" } });
    expect(await confirmationJobs(t)).toHaveLength(FORM_CONFIRMATION_LIMIT_PER_DAY + 1);

    // Dia seguinte: volta a confirmar.
    vi.setSystemTime(NOW + 24 * 60 * 60 * 1000);
    await submit(t, formId, 101, { data: { f1: "Amanhã", f2: victim } });
    expect((await confirmationJobs(t)).filter((e) => e.toLowerCase() === victim)).toHaveLength(
      FORM_CONFIRMATION_LIMIT_PER_DAY + 1,
    );
  });

  test("formulário sem confirmação não consome o teto", async () => {
    const t = convexTest(schema, modules);
    const { formId } = await seed(t);
    for (let i = 0; i < FORM_CONFIRMATION_LIMIT_PER_DAY + 2; i++) {
      await submit(t, formId, i, { data: { f1: `P ${i}`, f2: "mesmo@cliente.com.br" } });
    }
    const keys = await t.run(async (ctx) => (await ctx.db.query("authEmailThrottle").collect()).map((r) => r.email));
    expect(keys.filter((k) => k.startsWith("form confirm:"))).toHaveLength(0);
  });
});

describe("rota HTTP", () => {
  test("429 com Retry-After e mensagem em PT-BR quando o IP estoura", async () => {
    const t = convexTest(schema, modules);
    await seed(t, { slug: "form-http" });
    const post = (i: number) =>
      t.fetch("/api/v1/forms/public/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": IP },
        body: JSON.stringify({ slug: "form-http", data: { f1: `Pessoa ${i}`, f2: `p${i}@cliente.com.br` } }),
      });
    for (let i = 0; i < FORM_IP_LIMIT_PER_HOUR; i++) {
      expect((await post(i)).status).toBe(200);
    }
    const res = await post(999);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe(String(60 * 60));
    const body = await res.json();
    expect(body.message).toBe(FORM_RATE_LIMIT_MESSAGE);
  });
});
