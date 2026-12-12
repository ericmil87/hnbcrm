/// <reference types="vite/client" />
/**
 * Carteira por responsável — correções das bordas (lote C): `/conversations/receive` (contato e lead do
 * restrito), `/inbound/lead` e formulário como ingest de sistema (`systemIngest`), nome do lead em tarefa
 * delegada (Copiloto, cartão do Telegram), e-mails fora do `createNotification` (formulário, digest,
 * reserva do aviso), `/imports/*` e `/audit-logs` da REST, canal no painel do lead da REST.
 * A e B são agentes concorrentes (um número cada); C é agente sem número; admin vê tudo.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { loadCardContext } from "./lib/telegramContext";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { loadMemberScope } from "./lib/memberScopeDb";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T15:00:00Z"));
  for (const level of ["log", "warn", "info"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  t = convexTest(schema, modules);
});
afterEach(async () => {
  // Os e-mails agendados não rodam (sem o componente Resend): cancela o que sobrou em vez de drenar.
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const PHONE_A = "5511987650001";
const KEYS = { admin: "hnb_key_admin_c", A: "hnb_key_a_c", B: "hnb_key_b_c", C: "hnb_key_c_c" } as const;

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  const hashes = {
    admin: await sha256Hex(KEYS.admin),
    A: await sha256Hex(KEYS.A),
    B: await sha256Hex(KEYS.B),
    C: await sha256Hex(KEYS.C),
  };
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org C",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@acme.com.br` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, email: `${name.toLowerCase()}@acme.com.br`, role, type: "human", status: "active",
        // Desde a interseção chave ∩ membro, o membro também precisa das permissões amplas.
        permissions: DEFAULT_PERMISSIONS.admin,
        createdAt: now, updatedAt: now,
      });
      return memberId;
    };
    const admin = await mk("Admin", "admin");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
    const C = await mk("CorretorC", "agent");
    for (const [k, id] of [["admin", admin], ["A", A], ["B", B], ["C", C]] as const) {
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: id, name: k, keyHash: hashes[k], isActive: true, createdAt: now,
        // Permissões da chave amplas: o corte vem da carteira (papel agent), não do nível da chave.
        permissions: DEFAULT_PERMISSIONS.admin,
      });
    }
    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ownerMemberIds: [owner], createdAt: now, updatedAt: now,
      });
    const chA = await channel("Número A", A);
    const chB = await channel("Número B", B);
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
      createdAt: now, updatedAt: now,
    });
    const contactA = await ctx.db.insert("contacts", {
      organizationId, firstName: "ClienteA", phone: PHONE_A, whatsappNumber: PHONE_A, email: "clientea@example.test",
      tags: [], createdAt: now, updatedAt: now,
    });
    const leadA = await ctx.db.insert("leads", {
      organizationId, title: "LEAD-DO-A", contactId: contactA, channelConfigId: chA, assignedTo: A, boardId, stageId,
      value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
      conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationA = await ctx.db.insert("conversations", {
      organizationId, leadId: leadA, channel: "whatsapp", channelConfigId: chA, status: "active",
      lastMessageAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    const taskDelegated = await ctx.db.insert("tasks", {
      organizationId, title: "TAREFA-DELEGADA", type: "task", status: "pending", priority: "medium", createdBy: admin,
      assignedTo: B, assigneeIds: [B], leadId: leadA, contactId: contactA, dueDate: now + 86_400_000,
      searchText: "tarefa", createdAt: now, updatedAt: now,
    } as any);
    return { organizationId, admin, A, B, C, chA, chB, boardId, stageId, contactA, leadA, conversationA, taskDelegated };
  });
}

async function post(key: string, urlPath: string, body: Record<string, unknown>) {
  const res = await t.fetch(urlPath, {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
}
async function get(key: string, urlPath: string) {
  const res = await t.fetch(urlPath, { method: "GET", headers: { "X-API-Key": key } });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const emailJobs = (eventType: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((j) => j.name.includes("dispatchNotification"))
      .map((j) => j.args[0] as { recipientMemberId: Id<"teamMembers">; eventType: string })
      .filter((a) => a.eventType === eventType)
      .map((a) => a.recipientMemberId),
  );

describe("1. /conversations/receive — contato e lead do restrito", () => {
  const receive = (key: string, extra: Record<string, unknown> = {}) =>
    post(key, "/api/v1/conversations/receive", { contactPhone: PHONE_A, content: "oi", ...extra });

  test("restrito (B) com o número de um cliente do A: 201, contato e lead próprios, sem tocar no lead do A", async () => {
    const s = await seed();
    const r = await receive(KEYS.B);
    expect(r.status).toBe(201);
    expect(r.json.contactId).not.toBe(s.contactA);
    expect(r.json.leadId).not.toBe(s.leadA);
    const lead = await t.run((ctx) => ctx.db.get(r.json.leadId as Id<"leads">));
    expect(lead?.channelConfigId).toBe(s.chB);
    // O lead do A segue sem mensagem nenhuma do B.
    const msgsOfA = await t.run(async (ctx) =>
      ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", s.conversationA)).collect(),
    );
    expect(msgsOfA).toHaveLength(0);
    // Segunda mensagem do B: de novo 201 (nunca erro que dependa do dado alheio).
    const again = await receive(KEYS.B, { content: "de novo" });
    expect(again.status).toBe(201);
    expect(again.json.leadId).not.toBe(s.leadA);
    expect(again.json.contactId).not.toBe(s.contactA);
    // E reaproveita o contato e o lead DELE (visto ao vivo no DEV: cada chamada criava outro contato).
    expect(again.json.contactId).toBe(r.json.contactId);
    expect(again.json.leadId).toBe(r.json.leadId);
  });

  test("restrito sem número (C): lead novo atribuído a ele, sem erro", async () => {
    const s = await seed();
    const r = await receive(KEYS.C);
    expect(r.status).toBe(201);
    const lead = await t.run((ctx) => ctx.db.get(r.json.leadId as Id<"leads">));
    expect(lead?.assignedTo).toBe(s.C);
    expect(r.json.leadId).not.toBe(s.leadA);
  });

  test("o dono do número (A) e o admin reaproveitam o contato e o lead de sempre", async () => {
    const s = await seed();
    const a = await receive(KEYS.A);
    expect(a.status).toBe(201);
    expect(a.json).toMatchObject({ contactId: s.contactA, leadId: s.leadA });
    const adm = await receive(KEYS.admin, { content: "olá" });
    expect(adm.json).toMatchObject({ contactId: s.contactA, leadId: s.leadA });
  });

  test("módulo desligado: B se comporta como o admin", async () => {
    const s = await seed({ moduleOn: false });
    const r = await receive(KEYS.B);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ contactId: s.contactA, leadId: s.leadA });
  });
});

describe("2. /inbound/lead — entrada de sistema, o lead nunca se perde", () => {
  const inbound = (key: string, extra: Record<string, unknown> = {}) =>
    post(key, "/api/v1/inbound/lead", {
      title: "Lead do site",
      contact: { phone: PHONE_A, firstName: "ClienteA" },
      message: "quero saber mais",
      channel: "whatsapp",
      ...extra,
    });

  test("chave de restrito, cliente que já é de outra carteira: lead, conversa e nota criados", async () => {
    const s = await seed();
    const r = await inbound(KEYS.B);
    expect(r.status).toBe(201);
    expect(r.json.success).toBe(true);
    const lead = await t.run((ctx) => ctx.db.get(r.json.leadId as Id<"leads">));
    expect(lead?.title).toBe("Lead do site");
    expect(lead?.contactId).toBe(s.contactA);
    const notes = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.conversationId === r.json.conversationId),
    );
    expect(notes).toHaveLength(1);
    expect(notes[0].isInternal).toBe(true);
    // A autoria segue sendo a do dono da chave.
    expect(notes[0].senderId).toBe(s.B);
    // A resposta só traz ids (os mesmos campos de um lead novo).
    expect(Object.keys(r.json).sort()).toEqual(
      expect.arrayContaining(["success", "leadId", "contactId", "boardId", "stageId", "conversationId"]),
    );
  });

  test("admin e módulo desligado: igual a antes", async () => {
    await seed();
    expect((await inbound(KEYS.admin)).json.success).toBe(true);
  });

  test("funções internas: sem a flag o restrito é barrado; com a flag a captura passa", async () => {
    const s = await seed();
    const args = {
      organizationId: s.organizationId, title: "X", contactId: s.contactA, boardId: s.boardId, teamMemberId: s.B,
      assignedTo: s.admin,
    };
    await expect(t.mutation(internal.leads.internalCreateLead, args)).rejects.toThrow();
    const id = await t.mutation(internal.leads.internalCreateLead, { ...args, systemIngest: true });
    expect(id).toBeTruthy();
    await expect(
      t.mutation(internal.conversations.internalSendMessage, {
        conversationId: s.conversationA, content: "nota", isInternal: true, teamMemberId: s.B,
      }),
    ).rejects.toThrow();
    const m = await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: s.conversationA, content: "nota", isInternal: true, teamMemberId: s.B, systemIngest: true,
    });
    expect(m).toBeTruthy();
  });

  test("a flag só aparece na rota de captura e no formulário (varredura do código)", () => {
    const dir = path.resolve(__dirname);
    const read = (f: string) => readFileSync(path.join(dir, f), "utf8");
    const files = [
      "router.ts", "formSubmissions.ts", "telegramCopilot.ts", "lib/telegramActions.ts", "lib/copilotAttendantTools.ts",
      "copilot.ts", "mcp.ts", "groupsInternal.ts", "campaigns.ts", "startConversation.ts",
    ];
    for (const f of files) {
      let src = "";
      try { src = read(f); } catch { continue; }
      const hits = (src.match(/systemIngest\s*:\s*true/g) ?? []).length;
      const allowed = f === "router.ts" ? 3 : f === "formSubmissions.ts" ? 1 : 0;
      expect(hits, f).toBe(allowed);
    }
  });
});

describe("3. nome do lead em tarefa delegada fora da carteira", () => {
  test("Copiloto (listTasks): B não recebe o nome do lead do A; admin recebe", async () => {
    const s = await seed();
    const run = (memberId: Id<"teamMembers">) =>
      t.query(internal.copilot.internalRunCopilotReadTool, {
        name: "listTasks", argsJson: "{}", organizationId: s.organizationId, memberId, now: Date.now(),
      });
    const b: any = await run(s.B);
    expect(JSON.stringify(b)).toContain("TAREFA-DELEGADA");
    expect(JSON.stringify(b)).not.toContain("LEAD-DO-A");
    const adm: any = await run(s.admin);
    expect(JSON.stringify(adm)).toContain("LEAD-DO-A");
  });

  test("cartão do Telegram da tarefa: restrito sem o lead; sem escopo informado, como antes", async () => {
    const s = await seed();
    const card = (withScope: "B" | "admin" | "none") =>
      t.run(async (ctx) => {
        const member = (await ctx.db.get(withScope === "B" ? s.B : s.admin))!;
        const memberScope = withScope === "none" ? undefined : await loadMemberScope(ctx, member);
        return await loadCardContext(ctx.db, {
          organizationId: s.organizationId, now: Date.now(), appBaseUrl: "https://app.example.test",
          taskId: s.taskDelegated, ...(memberScope ? { memberScope } : {}),
        });
      });
    const b = await card("B");
    expect(b?.task?.title).toBe("TAREFA-DELEGADA");
    expect(b?.lead).toBeUndefined();
    expect((await card("admin"))?.lead?.title).toBe("LEAD-DO-A");
    expect((await card("none"))?.lead?.title).toBe("LEAD-DO-A");
  });
});

describe("4. e-mails fora do createNotification", () => {
  async function seedForm(s: Awaited<ReturnType<typeof seed>>, createdBy: Id<"teamMembers">, assignedTo: Id<"teamMembers">) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("forms", {
        organizationId: s.organizationId, name: "Contato", slug: `f-${Math.random().toString(36).slice(2)}`, status: "published",
        fields: [
          { id: "f1", type: "text", label: "Nome", isRequired: false, crmMapping: { entity: "contact", field: "firstName" } },
          { id: "f2", type: "email", label: "E-mail", isRequired: false, crmMapping: { entity: "contact", field: "email" } },
        ],
        theme: { primaryColor: "#000", backgroundColor: "#fff", textColor: "#000", borderRadius: "md", showBranding: false },
        settings: {
          submitButtonText: "Enviar", successMessage: "ok", notifyOnSubmission: true,
          notifyMemberIds: [s.admin, s.A, s.B], leadTitle: "Lead do site", boardId: s.boardId, stageId: s.stageId,
          assignmentMode: "specific", assignedTo, defaultPriority: "medium", defaultTemperature: "cold", tags: [],
          honeypotEnabled: false,
        },
        createdBy, submissionCount: 0, createdAt: now, updatedAt: now,
      } as any);
    });
  }
  const submit = (formId: Id<"forms">) =>
    t.mutation(internal.formSubmissions.internalProcessSubmission, {
      formId, data: { f1: "Maria", f2: "maria@example.test" }, honeypotTriggered: false,
    });

  test("formulário criado por restrito cria o lead; o e-mail só vai a quem vê o lead", async () => {
    const s = await seed();
    // Formulário criado pelo B, lead atribuído ao A: sem a flag o lead se perderia (B só atribui a si).
    const formId = await seedForm(s, s.B, s.A);
    const r: any = await submit(formId);
    expect(r.success).toBe(true);
    const recipients = await emailJobs("formSubmission");
    expect(recipients).toContain(s.admin);
    expect(recipients).toContain(s.A);
    expect(recipients).not.toContain(s.B);
  });

  test("módulo desligado: todos recebem", async () => {
    const s = await seed({ moduleOn: false });
    const formId = await seedForm(s, s.B, s.A);
    await submit(formId);
    const recipients = await emailJobs("formSubmission");
    expect(new Set(recipients)).toEqual(new Set([s.admin, s.A, s.B]));
  });

  test("digest: restrito não recebe; admin sim; módulo desligado todos", async () => {
    for (const moduleOn of [true, false]) {
      t = convexTest(schema, modules);
      const s = await seed({ moduleOn });
      await t.mutation(internal.email.internalSendOrgDigest, { organizationId: s.organizationId, now: Date.now() });
      const recipients = new Set(await emailJobs("dailyDigest"));
      expect(recipients.has(s.admin)).toBe(true);
      expect(recipients.has(s.A)).toBe(!moduleOn);
      expect(recipients.has(s.B)).toBe(!moduleOn);
    }
  });

  test("reserva do aviso: reconfere a carteira na entrega (assunto saiu da carteira = sem e-mail)", async () => {
    const s = await seed();
    const { nB, nA } = await t.run(async (ctx) => {
      const base = {
        organizationId: s.organizationId, type: "task_overdue" as const, title: "t", body: "b", taskId: s.taskDelegated,
        createdAt: Date.now(),
      };
      // Tarefa delegada ao B (ele vê) e outra do A (B não vê), ambas com o B como destinatário.
      const other = await ctx.db.insert("tasks", {
        organizationId: s.organizationId, title: "T-A", type: "task", status: "pending", priority: "medium", createdBy: s.A,
        assignedTo: s.A, assigneeIds: [s.A], leadId: s.leadA, searchText: "t", createdAt: Date.now(), updatedAt: Date.now(),
      } as any);
      const nB = await ctx.db.insert("notifications", { ...base, memberId: s.B } as any);
      const nA = await ctx.db.insert("notifications", { ...base, taskId: other, memberId: s.B } as any);
      return { nB, nA };
    });
    const reaches = async (id: Id<"notifications">) => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await t.mutation(internal.email.dispatchNotification, {
          organizationId: s.organizationId, recipientMemberId: s.B, eventType: "taskOverdue",
          templateData: { taskTitle: "x", dueDate: "01/11", taskUrl: "https://app.example.test/app/tarefas" },
          onlyIfUnread: [id],
        });
        return spy.mock.calls.some((c) => String(c[0]).includes("falha ao enfileirar"));
      } finally {
        spy.mockRestore();
      }
    };
    expect(await reaches(nB)).toBe(true);
    expect(await reaches(nA)).toBe(false);
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
      }
    });
    await t.finishInProgressScheduledFunctions();
  });
});

describe("5. /imports/* e /audit-logs da REST", () => {
  test("restrito é recusado em todas as rotas de importação; admin segue", async () => {
    await seed();
    const refused = "importação é feita por um administrador ou gerente";
    const list = await get(KEYS.B, "/api/v1/imports");
    expect(list.status).toBe(400);
    expect(JSON.stringify(list.json)).toContain(refused);
    for (const [method, p] of [
      ["GET", "/api/v1/imports/get?id=x"], ["GET", "/api/v1/imports/failed-rows?id=x"],
    ] as const) {
      const res = await t.fetch(p, { method, headers: { "X-API-Key": KEYS.B } });
      expect(res.status, p).toBe(400);
    }
    const create = await post(KEYS.B, "/api/v1/imports", { entity: "contacts", duplicateStrategy: "skip", fileName: "a.csv", csv: "a\n1" });
    expect(create.status).toBe(400);
    expect(JSON.stringify(create.json)).toContain(refused);
    const files = await t.run((ctx) => ctx.db.query("files").collect());
    expect(files).toHaveLength(0);
    expect((await get(KEYS.admin, "/api/v1/imports")).status).toBe(200);
  });

  test("módulo desligado: o agente (com a permissão) lista como antes", async () => {
    await seed({ moduleOn: false });
    const res = await get(KEYS.B, "/api/v1/imports");
    expect(JSON.stringify(res.json)).not.toContain("importação é feita por");
  });

  test("/audit-logs: restrito recebe lista vazia; admin recebe os registros", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.insert("auditLogs", {
        organizationId: s.organizationId, entityType: "lead", entityId: s.leadA, action: "create", actorType: "system",
        description: "x", severity: "low", createdAt: Date.now(),
      } as any);
    });
    const b = await get(KEYS.B, "/api/v1/audit-logs");
    expect(b.json.logs ?? []).toHaveLength(0);
    const adm = await get(KEYS.admin, "/api/v1/audit-logs");
    expect((adm.json.logs ?? []).length).toBeGreaterThan(0);
  });
});

describe("6. conversas da REST com leadId e canal (restrito)", () => {
  test("canal diferente do filtro não volta no painel do lead", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadA, channel: "webchat", channelConfigId: s.chA, status: "active",
        lastMessageAt: now, messageCount: 0, createdAt: now, updatedAt: now,
      });
    });
    const q = (channel: string) =>
      t.query(internal.conversations.internalGetConversations, {
        organizationId: s.organizationId, leadId: s.leadA, channel: channel as any, actorMemberId: s.A,
      });
    const wa: any = await q("whatsapp");
    expect(wa.conversations.map((c: any) => c.channel)).toEqual(["whatsapp"]);
    const web: any = await q("webchat");
    expect(web.conversations.map((c: any) => c.channel)).toEqual(["webchat"]);
  });
});
