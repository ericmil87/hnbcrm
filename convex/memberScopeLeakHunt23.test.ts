/// <reference types="vite/client" />
/**
 * Carteira por responsável — caça a vazamentos (rodada 23). NÃO commitado.
 *
 * - Testes "LEAK n": afirmam o comportamento SEGURO e FALHAM hoje (vazamento confirmado).
 * - Testes "SAFE": caminhos de alto risco exercitados e que estão fechados (passam).
 * - Testes "OFF": módulo desligado, o agente vê o mesmo de sempre (passam).
 * - "fuzz": varredura genérica de toda query/mutation pública (só roda com FUZZ_KIND=query|mutation;
 *   FUZZ_POOL=shared|appt troca os ids; FUZZ_FILTER=regex). Ela termina com throw de propósito: o
 *   log sai na mensagem do erro (console.log some no edge-runtime). Linhas FUZZ-LEAK = marcador de A
 *   no resultado de B.
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { insertFileRow } from "./lib/storageUsage";
import { MARK, seedMatrix, asMember, cancelPendingJobs, type Seed, type T } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: T;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

export async function seedExtra(t: T, s: Seed) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(s.tA.leadId, { channelConfigId: s.chA } as never);
    await ctx.db.patch(s.tB.leadId, { channelConfigId: s.chB } as never);
    await ctx.db.patch(s.tN.leadId, { channelConfigId: s.chNone } as never);
    await ctx.db.patch(s.tA.contactId, { email: "segredoa@example.test", company: "EMPRESA-SEGREDO-DO-A" } as never);
    await ctx.db.patch(s.taskA, { title: "TAREFA-SEGREDO-DO-A", description: "DESC-SEGREDO-DO-A" });
    const handoffA = await ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId: s.tA.leadId, conversationId: s.tA.conversationId,
      fromMemberId: s.ai.memberId, reason: "REPASSE-SEGREDO-DO-A", summary: "RESUMO-SEGREDO-DO-A",
      suggestedActions: [], origin: "ai_tool", status: "pending", createdAt: now,
    });
    const commentA = await ctx.db.insert("taskComments", {
      organizationId: s.organizationId, taskId: s.taskA, authorId: s.A.memberId, authorType: "human",
      content: "COMENT-SEGREDO-DO-A", createdAt: now, updatedAt: now,
    });
    const activityA = await ctx.db.insert("activities", {
      organizationId: s.organizationId, leadId: s.tA.leadId, type: "note", actorId: s.A.memberId, actorType: "human",
      content: "NOTA-ATIV-SEGREDO-DO-A", createdAt: now,
    });
    const eventA = await ctx.db.insert("calendarEvents", {
      organizationId: s.organizationId, title: "EVENTO-SEGREDO-DO-A", eventType: "meeting", startTime: now + 3_600_000,
      endTime: now + 7_200_000, allDay: false, status: "scheduled", leadId: s.tA.leadId, contactId: s.tA.contactId,
      createdBy: s.A.memberId, assignedTo: s.A.memberId, createdAt: now, updatedAt: now,
    });
    const docStorage = await ctx.storage.store(new Blob(["doc-bytes"], { type: "application/pdf" }));
    const docFileId = await insertFileRow(ctx, {
      organizationId: s.organizationId, storageId: docStorage, name: "CONTRATO-SEGREDO-DO-A.pdf", mimeType: "application/pdf",
      size: 9, fileType: "lead_document", leadId: s.tA.leadId, uploadedBy: s.A.memberId, createdAt: now,
    } as never);
    const leadDocA = await ctx.db.insert("leadDocuments", {
      organizationId: s.organizationId, leadId: s.tA.leadId, fileId: docFileId, title: "DOC-SEGREDO-DO-A",
      uploadedBy: s.A.memberId, createdAt: now,
    });
    const notifA = await ctx.db.insert("notifications", {
      organizationId: s.organizationId, memberId: s.A.memberId, type: "new_message", title: "AVISO-SEGREDO-DO-A",
      conversationId: s.tA.conversationId, createdAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: s.organizationId, entityType: "lead", entityId: s.tA.leadId, action: "update",
      actorId: s.A.memberId, actorType: "human", description: "AUDIT-SEGREDO-DO-A", severity: "low", createdAt: now,
    } as never);
    const threadA = await ctx.db.insert("copilotThreads", { organizationId: s.organizationId, memberId: s.A.memberId, title: "THREAD-SEGREDO-DO-A", createdAt: now, updatedAt: now });
    await ctx.db.insert("copilotMessages", { organizationId: s.organizationId, threadId: threadA, role: "assistant", content: "COPILOTO-SEGREDO-DO-A", status: "done", createdAt: now });
    const pendingA = await ctx.db.insert("pendingActions", {
      organizationId: s.organizationId, requestedBy: s.A.memberId, threadId: threadA, tool: "deleteLead", args: { leadId: s.tA.leadId },
      preview: "Vou excluir LEAD-SEGREDO-DO-A", status: "pending", expiresAt: now + 3_600_000, createdAt: now,
    });
    const campaignA = await ctx.db.insert("campaigns", {
      organizationId: s.organizationId, name: "CAMPANHA-SEGREDO-DO-A", status: "paused", channelConfigId: s.chA, provider: "bridge",
      content: { kind: "text", variants: [{ text: "TEXTOCAMP-SEGREDO-DO-A" }] },
      audience: { source: "manual" },
      schedule: { timezone: "America/Sao_Paulo", windowStartHour: 9, windowEndHour: 20, days: [1, 2, 3, 4, 5] },
      pacing: { minDelaySec: 1, maxDelaySec: 3, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 200 },
      safeMode: true, safety: { checkNumbersFirst: false },
      stats: { total: 1, pending: 0, queued: 0, sent: 1, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
      createdBy: s.admin.memberId, createdAt: now, updatedAt: now,
    } as never);
    const recipientA = await ctx.db.insert("campaignRecipients", {
      organizationId: s.organizationId, campaignId: campaignA, phone: MARK.A.phone, displayName: MARK.A.contact, leadId: s.tA.leadId,
      contactId: s.tA.contactId, conversationId: s.tA.conversationId, status: "sent", attempts: 1, sentAt: now, createdAt: now,
    } as never);
    const viewA = await ctx.db.insert("savedViews", {
      organizationId: s.organizationId, createdBy: s.A.memberId, name: "VISAO-SEGREDO-DO-A", entityType: "leads", isShared: false, filters: {}, createdAt: now, updatedAt: now,
    } as never);
    return { handoffA, commentA, activityA, eventA, docFileId, leadDocA, notifA, threadA, pendingA, campaignA, recipientA, viewA };
  });
}


export async function seedShared(t: T, s: Seed) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const contactId = await ctx.db.insert("contacts", {
      organizationId: s.organizationId, firstName: "Compartilhado", phone: "5511977776666", searchText: "compartilhado 5511977776666",
      tags: [], createdAt: now, updatedAt: now,
    });
    const lead = async (title: string, ch: Id<"channelConfigs">, text: string) => {
      const leadId = await ctx.db.insert("leads", {
        organizationId: s.organizationId, title, contactId, boardId: s.boardId, stageId: s.stageId, value: 777, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
        channelConfigId: ch, createdAt: now, updatedAt: now,
      } as never);
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 1, channelConfigId: ch,
        lastMessageAt: now, lastInboundAt: now, lastMessagePreview: text, unreadCount: 2, createdAt: now, updatedAt: now,
      } as never);
      const messageId = await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId, leadId, direction: "inbound", senderType: "contact", content: text,
        contentType: "text", isInternal: false, createdAt: now,
      } as never);
      return { leadId, conversationId, messageId };
    };
    const SA = await lead("LEADCOMP-SEGREDO-DO-A", s.chA, "MSGCOMP-SEGREDO-DO-A");
    const SB = await lead("LEADCOMP-DO-B", s.chB, "MSGCOMP-DO-B");
    const taskSA = await ctx.db.insert("tasks", {
      organizationId: s.organizationId, title: "TASKCOMP-SEGREDO-DO-A", type: "task", status: "pending", priority: "medium",
      leadId: SA.leadId, contactId, createdBy: s.A.memberId, assignedTo: s.A.memberId, dueDate: now + 3_600_000, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("taskComments", {
      organizationId: s.organizationId, taskId: taskSA, authorId: s.A.memberId, authorType: "human", content: "COMCOMP-SEGREDO-DO-A", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("activities", {
      organizationId: s.organizationId, leadId: SA.leadId, type: "note", actorId: s.A.memberId, actorType: "human", content: "ATIVCOMP-SEGREDO-DO-A", createdAt: now,
    });
    const eventSA = await ctx.db.insert("calendarEvents", {
      organizationId: s.organizationId, title: "EVCOMP-SEGREDO-DO-A", eventType: "meeting", startTime: now + 3_600_000, endTime: now + 7_200_000,
      allDay: false, status: "scheduled", leadId: SA.leadId, contactId, createdBy: s.A.memberId, assignedTo: s.A.memberId, createdAt: now, updatedAt: now,
    });
    const handoffSA = await ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId: SA.leadId, conversationId: SA.conversationId, fromMemberId: s.ai.memberId,
      reason: "HOCOMP-SEGREDO-DO-A", suggestedActions: [], origin: "ai_tool", status: "pending", createdAt: now,
    });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.organizationId, name: "Consulta", durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    } as never);
    const apptSA = await ctx.db.insert("schedAppointments", {
      organizationId: s.organizationId, serviceId, serviceName: "Consulta", kind: "normal",
      startTime: now + 86_400_000, endTime: now + 86_400_000 + 1_800_000, blockStart: now + 86_400_000, blockEnd: now + 86_400_000 + 1_800_000,
      localDate: "2026-12-08", status: "scheduled", origin: "staff", resources: [], leadId: SA.leadId, contactId, conversationId: SA.conversationId,
      contactName: "APPTCOMP-SEGREDO-DO-A", notes: "NOTAAPPT-SEGREDO-DO-A", createdBy: s.A.memberId, statusChangedAt: now, createdAt: now, updatedAt: now,
    } as never);
    // tarefa DELEGADA a B sobre o lead de A (limite aceito: vem sem o nome do lead)
    const taskDelegated = await ctx.db.insert("tasks", {
      organizationId: s.organizationId, title: "Delegada a B", type: "task", status: "pending", priority: "medium",
      leadId: s.tA.leadId, contactId: s.tA.contactId, createdBy: s.A.memberId, assignedTo: s.B.memberId, assigneeIds: [s.B.memberId, s.B2.memberId], dueDate: now + 3_600_000, createdAt: now, updatedAt: now,
    } as never);
    // repasse dirigido a B sobre a conversa de A
    const handoffToB = await ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId: s.tA.leadId, conversationId: s.tA.conversationId, fromMemberId: s.A.memberId, toMemberId: s.B.memberId,
      reason: "Ajuda aqui", suggestedActions: [], origin: "human", status: "pending", createdAt: now,
    });
    // evento de B apontando o lead de A (criado antes do módulo)
    const eventBonA = await ctx.db.insert("calendarEvents", {
      organizationId: s.organizationId, title: "Evento do B", eventType: "meeting", startTime: now + 3_600_000, endTime: now + 7_200_000,
      allDay: false, status: "scheduled", leadId: s.tA.leadId, contactId: s.tA.contactId, createdBy: s.B.memberId, assignedTo: s.B.memberId, attendees: [s.B2.memberId], createdAt: now, updatedAt: now,
    });
    return { contactId, SA, SB, taskSA, eventSA, handoffSA, apptSA, serviceId, taskDelegated, handoffToB, eventBonA };
  });
}

// ───────────────────────── fuzz ─────────────────────────
type J = any;
function build(vd: J, name: string, pool: Record<string, string>, opt: boolean, ctxNow: number): { v?: unknown; skip?: boolean } {
  switch (vd.type) {
    case "id": {
      const v = pool[vd.tableName];
      return v ? { v } : { skip: true };
    }
    case "string": {
      if (/timezone|tz/i.test(name)) return { v: "America/Sao_Paulo" };
      if (/date/i.test(name)) return { v: "2026-12-08" };
      return { v: "SEGREDO" };
    }
    case "number":
    case "bigint": {
      if (/limit|numitems|pagesize|take|days/i.test(name)) return { v: 50 };
      if (/^(to|end|until|before)/i.test(name) || /(To|End|Until|Before)$/.test(name)) return { v: ctxNow + 30 * 86_400_000 };
      if (/^(from|start|since|after)/i.test(name) || /(From|Start|Since|After)$/.test(name)) return { v: ctxNow - 30 * 86_400_000 };
      return { v: ctxNow };
    }
    case "boolean":
      return { v: false };
    case "null":
      return { v: null };
    case "literal":
      return { v: vd.value };
    case "union": {
      for (const m of vd.value) {
        if (m.type === "null") continue;
        const r = build(m, name, pool, opt, ctxNow);
        if (!r.skip) return r;
      }
      return { v: null };
    }
    case "array": {
      const r = build(vd.value, name, pool, opt, ctxNow);
      return r.skip ? { v: [] } : { v: [r.v] };
    }
    case "object": {
      if (vd.value.numItems && vd.value.cursor) return { v: { numItems: 50, cursor: null } };
      const out: Record<string, unknown> = {};
      for (const [k, f] of Object.entries<J>(vd.value)) {
        if (f.optional && !opt) continue;
        const r = build(f.fieldType, k, pool, opt, ctxNow);
        if (r.skip) {
          if (f.optional) continue;
          return { skip: true };
        }
        out[k] = r.v;
      }
      return { v: out };
    }
    case "record":
      return { v: {} };
    case "any":
      return { v: {} };
    default:
      return { skip: true };
  }
}

function buildArgs(argsJson: J, pool: Record<string, string>, mode: "req" | "optIds" | "all", now: number) {
  if (argsJson.type !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [k, f] of Object.entries<J>(argsJson.value)) {
    const ft = f.fieldType;
    if (f.optional) {
      if (mode === "req") continue;
      const isId = ft.type === "id" || (ft.type === "union" && ft.value.some((m: J) => m.type === "id"));
      const isSearch = ft.type === "string" && /search|query|term|^q$|text/i.test(k);
      if (mode === "optIds" && !isId && !isSearch) continue;
    }
    const r = build(ft, k, pool, mode === "all", now);
    if (r.skip) {
      if (f.optional) continue;
      return null;
    }
    out[k] = r.v;
  }
  return out;
}

const HIDDEN_MARKS = ["SEGREDO-DO-A", MARK.A.contact, MARK.A.phone, "segredoa@example", "SEGREDO-SEM-DONO", MARK.N.contact, MARK.N.lead, "SEGREDO-LEGADO", MARK.LEGACY.contact, MARK.LEGACY.lead];

const LOG: string[] = [];
const KIND = process.env.FUZZ_KIND; // "query" | "mutation"
const FILTER = process.env.FUZZ_FILTER ? new RegExp(process.env.FUZZ_FILTER) : null;

test.runIf(!!KIND)("fuzz", async () => {
  const fns: { mod: string; name: string; args: J; kind: string }[] = [];
  for (const [path, load] of Object.entries(modules)) {
    if (path.includes("/lib/") || path.includes("_generated") || path.includes(".test")) continue;
    const mod = path.replace(/^\.\//, "").replace(/\.ts$/, "");
    if (mod.includes("/")) continue;
    let m: Record<string, J>;
    try {
      m = (await load()) as Record<string, J>;
    } catch {
      LOG.push(["FUZZ-LOADFAIL", mod].join(" "));
      continue;
    }
    for (const [name, f] of Object.entries(m)) {
      if (typeof f !== "function" || !f.isPublic) continue;
      const kind = f.isQuery ? "query" : f.isMutation ? "mutation" : f.isAction ? "action" : "";
      if (kind !== KIND) continue;
      if (FILTER && !FILTER.test(`${mod}.${name}`)) continue;
      let args: J = { type: "object", value: {} };
      try {
        args = JSON.parse(f.exportArgs());
      } catch {}
      fns.push({ mod, name, args, kind });
    }
  }
  LOG.push(["FUZZ-COUNT", fns.length].join(" "));
  for (const fn of fns) {
    for (const mode of ["req", "optIds", "all"] as const) {
      for (const who of ["B", "B2"] as const) {
        vi.useRealTimers();
        vi.useFakeTimers();
        const tt = convexTest(schema, modules);
        const s = await seedMatrix(tt);
        const x = await seedExtra(tt, s);
        const pool: Record<string, string> = {
          organizations: s.organizationId, conversations: s.tA.conversationId, leads: s.tA.leadId, contacts: s.tA.contactId,
          messages: s.tA.messageId, files: s.tA.fileId, tasks: s.taskA, handoffs: x.handoffA, taskComments: x.commentA,
          activities: x.activityA, calendarEvents: x.eventA, leadDocuments: x.leadDocA, notifications: x.notifA,
          groupChats: s.groupChatId, channelConfigs: s.chA, scheduledMessages: s.scheduledA, aiFollowUps: s.followUpA,
          teamMembers: who === "B" ? s.B.memberId : s.B2.memberId, boards: s.boardId, stages: s.stageId, departments: s.departmentId,
          conversationLabels: s.labelId, schedInterpretations: s.interpretationA, _storage: s.tA.storageId,
          copilotThreads: x.threadA, pendingActions: x.pendingA, campaigns: x.campaignA, campaignRecipients: x.recipientA, savedViews: x.viewA,
        };
        if (process.env.FUZZ_POOL === "shared") {
          const sh = await seedShared(tt, s);
          Object.assign(pool, {
            contacts: sh.contactId, leads: sh.SB.leadId, conversations: sh.SB.conversationId, messages: sh.SB.messageId,
            tasks: sh.taskDelegated, handoffs: sh.handoffToB, calendarEvents: sh.eventBonA, schedAppointments: sh.apptSA,
            schedServices: sh.serviceId, channelConfigs: s.chB, files: s.tB.fileId,
          });
        } else if (process.env.FUZZ_POOL === "appt") {
          const sh = await seedShared(tt, s);
          Object.assign(pool, { schedAppointments: sh.apptSA, schedServices: sh.serviceId, handoffs: sh.handoffSA, tasks: sh.taskSA, calendarEvents: sh.eventSA, leads: sh.SA.leadId, conversations: sh.SA.conversationId, messages: sh.SA.messageId });
        }
        const args = buildArgs(fn.args, pool, mode, Date.now());
        if (!args) {
          if (who === "B" && mode === "req") LOG.push(["FUZZ-SKIP", `${fn.mod}.${fn.name}`, JSON.stringify(Object.keys(fn.args.value ?? {}))].join(" "));
          break;
        }
        const ref = (api as J)[fn.mod][fn.name];
        const caller = asMember(tt, s[who]);
        try {
          const r = fn.kind === "query" ? await caller.query(ref, args) : await caller.mutation(ref, args);
          const json = JSON.stringify(r) ?? "null";
          const hits = HIDDEN_MARKS.filter((mk) => json.includes(mk));
          if (fn.kind === "query" && who === "B2") {
            try {
              const ra = JSON.stringify(await asMember(tt, s.admin).query(ref, { ...args, ...(args.teamMemberId ? {} : {}) })) ?? "null";
              const ah = HIDDEN_MARKS.filter((mk) => ra.includes(mk));
              LOG.push(["FUZZ-ADMIN", `${fn.mod}.${fn.name}`, mode, ah.length ? "EFFECTIVE" : "NOMARK", json === ra ? "SAME" : "DIFF", ra.slice(0, 100)].join(" "));
            } catch (e) {
              LOG.push(["FUZZ-ADMIN", `${fn.mod}.${fn.name}`, mode, "ADMINERR", String(e).slice(0, 100)].join(" "));
            }
          }
          if (fn.kind === "query") {
            if (hits.length) LOG.push(["FUZZ-LEAK", `${fn.mod}.${fn.name}`, who, mode, JSON.stringify(Object.keys(args)), hits.join("|"), json.slice(0, 300)].join(" "));
            else if (process.env.FUZZ_VERBOSE) LOG.push(["FUZZ-OK", `${fn.mod}.${fn.name}`, who, mode, json.slice(0, 120)].join(" "));
          } else {
            LOG.push(["FUZZ-MUT-OK", `${fn.mod}.${fn.name}`, who, mode, JSON.stringify(args).slice(0, 200), "=>", json.slice(0, 100), hits.join("|")].join(" "));
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (true) LOG.push(["FUZZ-ERR", `${fn.mod}.${fn.name}`, who, mode, msg.slice(0, 160).replace(/\n/g, " ")].join(" "));
        }
        try {
          await cancelPendingJobs(tt);
        } catch {}
      }
    }
  }
  throw new Error("FUZZLOG\n" + LOG.join("\n"));
}, 3_600_000);

const J2 = (x: unknown) => JSON.stringify(x) ?? "null";
const HID = ["SEGREDO-DO-A", MARK.A.contact, MARK.A.phone, "segredoa@example"];
function expectNoA(x: unknown, label = "") {
  const json = J2(x);
  for (const m of HID) expect(json, `${label} vazou ${m}`).not.toContain(m);
}
async function setup(opts: { moduleOn?: boolean } = {}) {
  const s = await seedMatrix(t, opts);
  const x = await seedExtra(t, s);
  const sh = await seedShared(t, s);
  return { s, x, sh };
}
async function refused(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

// ───────────────────────── LEAKS (falham hoje) ─────────────────────────

test("LEAK 1: auditLogs.getAuditLogs devolve a auditoria da org inteira a um agent (auditLogs: none)", async () => {
  const { s } = await setup();
  // LEAK: só `requireAuth`; nem permissão `auditLogs:view` nem carteira. Descrição + changes.before/after de leads de A.
  let result: unknown = null;
  const err = await refused(asMember(t, s.B).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId }).then((r) => (result = r)));
  if (err === null) expectNoA(result, "getAuditLogs");
});

test("LEAK 2: campaigns.listCampaigns / getCampaign (UI e REST) mostram a campanha do número de A", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  // LEAK: nome, texto das variantes, stats e número. Só getCampaignReport/getCampaignRecipients cortam.
  const list = await B.query(api.campaigns.listCampaigns, { organizationId: s.organizationId } as never);
  const one = await B.query(api.campaigns.getCampaign, { campaignId: x.campaignA } as never);
  const rest = await t.query(internal.campaignsInternal.internalListCampaigns, { organizationId: s.organizationId, actorMemberId: s.B.memberId } as never);
  const restOne = await t.query(internal.campaignsInternal.internalGetCampaign, { campaignId: x.campaignA, actorMemberId: s.B.memberId } as never);
  expectNoA(list, "listCampaigns");
  expectNoA(one, "getCampaign");
  expectNoA(rest, "internalListCampaigns");
  expectNoA(restOne, "internalGetCampaign");
});

test("LEAK 3: restrito com campaigns:full opera a campanha do número de A e cria campanha no número de A", async () => {
  const { s, x } = await setup();
  await t.run(async (ctx) => {
    const m = await ctx.db.get(s.B2.memberId);
    await ctx.db.patch(s.B2.memberId, { permissions: { ...(m!.permissions as object), campaigns: "full" } } as never);
    await ctx.db.patch(x.campaignA, { status: "running" } as never);
  });
  const B2 = asMember(t, s.B2);
  // LEAK (escrita em carteira alheia): nenhum handler de escrita de campanha olha o número.
  const pauseErr = await refused(B2.mutation(api.campaigns.pauseCampaign, { campaignId: x.campaignA } as never));
  const statusAfter = (await t.run((c) => c.db.get(x.campaignA)))?.status;
  const createErr = await refused(
    B2.mutation(api.campaigns.createCampaign, {
      organizationId: s.organizationId, name: "do B2 no numero do A", channelConfigId: s.chA,
      content: { kind: "text", variants: [{ text: "oi" }] }, audience: { source: "manual" },
    } as never),
  );
  await cancelPendingJobs(t);
  const problems: string[] = [];
  if (statusAfter !== "running") problems.push(`pauseCampaign(campanha de A) passou: status=${statusAfter} erro=${pauseErr}`);
  if (createErr === null) problems.push("createCampaign(channelConfigId de A) passou");
  expect(problems).toEqual([]);
});

test("LEAK 4: tasks.getTasksByContact devolve a tarefa do LEAD de A num contato compartilhado", async () => {
  const { s, sh } = await setup();
  const B = asMember(t, s.B);
  // Contato com um lead em chA e outro em chB: B vê o contato. A tarefa é do lead de A (leadId oculto).
  expect(await B.query(api.tasks.getTask, { taskId: sh.taskSA })).toBeNull(); // por id: fechado
  // LEAK: a lista por contato não reconfere a tarefa (canSeeTaskDoc decide pelo lead quando há leadId).
  const byContact = await B.query(api.tasks.getTasksByContact, { contactId: sh.contactId });
  const list = await B.query(api.tasks.getTasks, { organizationId: s.organizationId, contactId: sh.contactId } as never);
  const rest = await t.query(internal.tasks.internalGetTasks, { organizationId: s.organizationId, contactId: sh.contactId, actorMemberId: s.B.memberId } as never);
  const problems: string[] = [];
  for (const [label, r] of [["getTasksByContact", byContact], ["getTasks(contactId)", list], ["internalGetTasks(contactId) REST", rest]] as const) {
    const json = J2(r);
    const found = ["TASKCOMP-SEGREDO-DO-A", "LEADCOMP-SEGREDO-DO-A"].filter((m) => json.includes(m));
    if (found.length) problems.push(`${label}: ${found.join("+")}`);
  }
  expect(problems).toEqual([]);
});

test("LEAK 5: teamMembers.updateMemberAvatar aceita o arquivo de A e devolve a URL assinada", async () => {
  const { s } = await setup();
  const B = asMember(t, s.B);
  expect(await B.query(api.files.getFileUrl, { fileId: s.tA.fileId } as never)).toBeNull(); // porta fechada
  // LEAK: avatarFileId só é conferido por org; getTeamMembers resolve a URL do blob (anexo da conversa de A).
  const err = await refused(B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: s.tA.fileId } as never));
  const me = ((await B.query(api.teamMembers.getTeamMembers, { organizationId: s.organizationId } as never)) as any[]).find((m) => m._id === s.B.memberId);
  expect(err === null && !!me?.avatarUrl, `avatarUrl=${me?.avatarUrl}`).toBe(false);
});

test("LEAK 6: contacts.createContact / updateContactPhoto aceitam o documento do lead de A como foto", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  expect(await B.query(api.files.getFile, { fileId: x.docFileId } as never)).toBeNull(); // porta fechada
  // LEAK: photoFileId só é conferido por org; getContact devolve photoUrl/avatarUrl do contrato de A.
  const created = await B.mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "Meu", photoFileId: x.docFileId } as never).catch(() => null);
  const c1 = created ? ((await B.query(api.contacts.getContact, { contactId: created } as never)) as any) : null;
  await B.mutation(api.contacts.updateContactPhoto, { contactId: s.tB.contactId, photoFileId: s.tA.fileId } as never).catch(() => null);
  const c2 = (await B.query(api.contacts.getContact, { contactId: s.tB.contactId } as never)) as any;
  expect(c1?.photoUrl ?? null, "createContact(photoFileId de A)").toBeNull();
  expect(c2?.photoFileId === s.tA.fileId ? c2?.photoUrl : null, "updateContactPhoto(photoFileId de A)").toBeNull();
});

test("LEAK 7: startConversation.previewStartConversation devolve nome e telefone de contato fora da carteira", async () => {
  const { s } = await setup();
  const B = asMember(t, s.B);
  // A mesma pergunta em matchPhoneContacts volta vazia ("não pode virar oráculo de telefones de colegas").
  expect(await B.query(api.phoneContactsImport.matchPhoneContacts, { organizationId: s.organizationId, rows: [{ key: "k", phones: [MARK.A.phone], emails: [] }] })).toEqual([]);
  expect(await B.query(api.contacts.getContact, { contactId: s.tA.contactId } as never)).toBeNull();
  // LEAK: por id (qualquer contactId da org) e por telefone (telefone → nome do contato de A).
  const byId = (await B.query(api.startConversation.previewStartConversation, { organizationId: s.organizationId, contactId: s.tA.contactId } as never)) as any;
  const byPhone = (await B.query(api.startConversation.previewStartConversation, { organizationId: s.organizationId, phone: MARK.A.phone, channelConfigId: s.chB } as never)) as any;
  expect(byId.lead).toBeNull(); // lead e conversa de A já somem (ok)
  expectNoA(byId.contact, "preview por contactId");
  expectNoA(byPhone.contact, "preview por telefone");
});

test("LEAK 8: optOuts.listOptOuts lista telefones de clientes de A; addOptOut bloqueia o cliente de A", async () => {
  const { s } = await setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: MARK.A.phone, contactId: s.tA.contactId, source: "manual", createdAt: Date.now() } as never);
  });
  const B = asMember(t, s.B);
  expect(await B.query(api.optOuts.isContactOptedOut, { contactId: s.tA.contactId } as never)).toBeNull(); // por contato: fechado
  // LEAK: a lista (campaigns:view, padrão do agent) traz telefone + contactId de toda a org.
  const list = await B.query(api.optOuts.listOptOuts, { organizationId: s.organizationId, paginationOpts: { numItems: 20, cursor: null } } as never);
  // Escrita: B descadastra o telefone de um cliente de C/N (sem contato visível), campanhas de A param de ir.
  const addErr = await refused(B.mutation(api.optOuts.addOptOut, { organizationId: s.organizationId, phone: MARK.N.phone } as never));
  const problems: string[] = [];
  if (J2(list).includes(MARK.A.phone)) problems.push("listOptOuts traz o telefone do cliente de A");
  if (addErr === null) problems.push("addOptOut(telefone de contato fora da carteira) passou");
  expect(problems).toEqual([]);
});

test("LEAK 9 (existência): taskComments.updateComment/deleteComment distinguem comentário oculto de inexistente", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  // LEAK (só existência): checagem de autor roda ANTES de assertCommentTaskAccess.
  const upd = await refused(B.mutation(api.taskComments.updateComment, { commentId: x.commentA, content: "x" } as never));
  const del = await refused(B.mutation(api.taskComments.deleteComment, { commentId: x.commentA } as never));
  expect(upd).toMatch(/not found|n[aã]o encontrad/i);
  expect(del).toMatch(/not found|n[aã]o encontrad/i);
});

test("LEAK 10 (escrita): tarefa de B aceita parentTaskId/blockedBy apontando a tarefa oculta de A", async () => {
  const { s } = await setup();
  const B = asMember(t, s.B);
  // LEAK (escrita em carteira alheia, sem leitura): A passa a ter subtarefa/bloqueio criado por B. Nada de A volta a B.
  const sub = await refused(B.mutation(api.tasks.createTask, { organizationId: s.organizationId, title: "sub", type: "task", priority: "low", parentTaskId: s.taskA } as never));
  const blk = await refused(B.mutation(api.tasks.createTask, { organizationId: s.organizationId, title: "blk", type: "task", priority: "low", blockedBy: [s.taskA] } as never));
  expectNoA(await B.query(api.tasks.getTasks, { organizationId: s.organizationId } as never), "getTasks após vincular"); // enriquecimento: fechado
  expect(sub, "createTask(parentTaskId de A)").not.toBeNull();
  expect(blk, "createTask(blockedBy de A)").not.toBeNull();
});

// ───────────────────────── SAFE (exercitados, fechados) ─────────────────────────

test("SAFE: ponteiros mistos (doc de B apontando doc de A) são recusados", async () => {
  const { s, x, sh } = await setup();
  const B = asMember(t, s.B);
  const org = s.organizationId;
  const now = Date.now();
  const own = (await B.mutation(api.tasks.createTask, { organizationId: org, title: "minha", type: "task", priority: "low" } as never)) as Id<"tasks">;
  const attempts: [string, () => Promise<unknown>][] = [
    ["createTask(leadId A)", () => B.mutation(api.tasks.createTask, { organizationId: org, title: "x", type: "task", priority: "low", leadId: s.tA.leadId } as never)],
    ["createTask(contactId A)", () => B.mutation(api.tasks.createTask, { organizationId: org, title: "x", type: "task", priority: "low", contactId: s.tA.contactId } as never)],
    ["updateTask(own, leadId A)", () => B.mutation(api.tasks.updateTask, { taskId: own, leadId: s.tA.leadId } as never)],
    ["updateTask(own, contactId A)", () => B.mutation(api.tasks.updateTask, { taskId: own, contactId: s.tA.contactId } as never)],
    ["bulkUpdateTasks(taskA)", () => B.mutation(api.tasks.bulkUpdateTasks, { taskIds: [s.taskA], action: "complete" } as never).then(async () => { if ((await t.run((c) => c.db.get(s.taskA)))?.status === "pending") throw new Error("not found (no-op)"); })],
    ["addComment(taskA)", () => B.mutation(api.taskComments.addComment, { taskId: s.taskA, content: "x" } as never)],
    ["createEvent(leadId A)", () => B.mutation(api.calendar.createEvent, { organizationId: org, title: "e", eventType: "meeting", startTime: now + 1000, endTime: now + 3_600_000, leadId: s.tA.leadId } as never)],
    ["createEvent(contactId A)", () => B.mutation(api.calendar.createEvent, { organizationId: org, title: "e", eventType: "meeting", startTime: now + 1000, endTime: now + 3_600_000, contactId: s.tA.contactId } as never)],
    ["createEvent(taskId A)", () => B.mutation(api.calendar.createEvent, { organizationId: org, title: "e", eventType: "meeting", startTime: now + 1000, endTime: now + 3_600_000, taskId: s.taskA } as never)],
    ["linkContact(leadB, contactA)", () => B.mutation(api.leads.linkContact, { leadId: s.tB.leadId, contactId: s.tA.contactId } as never)],
    ["updateLead(leadB, contactId A)", () => B.mutation(api.leads.updateLead, { leadId: s.tB.leadId, contactId: s.tA.contactId } as never)],
    ["createLead(contactId A)", () => B.mutation(api.leads.createLead, { organizationId: org, title: "novo", boardId: s.boardId, contactId: s.tA.contactId } as never)],
    ["assignLead(leadA -> B)", () => B.mutation(api.leads.assignLead, { leadId: s.tA.leadId, assignedTo: s.B.memberId } as never)],
    ["addLeadDocument(leadB, doc de A)", () => B.mutation(api.leads.addLeadDocument, { leadId: s.tB.leadId, fileId: x.docFileId } as never)],
    ["addLeadDocument(leadB, anexo de A)", () => B.mutation(api.leads.addLeadDocument, { leadId: s.tB.leadId, fileId: s.tA.fileId } as never)],
    ["saveFile(storageId de A)", () => B.mutation(api.files.saveFile, { organizationId: org, storageId: s.tA.storageId, name: "x.jpg", mimeType: "image/jpeg", size: 16, fileType: "other" } as never)],
    ["createConversation(lead A)", () => B.mutation(api.conversations.createConversation, { organizationId: org, leadId: s.tA.leadId, channel: "internal" } as never)],
    ["forwardMessage(msg A -> conv B)", () => B.mutation(api.conversations.forwardMessage, { messageId: s.tA.messageId, targetConversationId: s.tB.conversationId } as never)],
    ["forwardMessage(msg B -> conv A)", () => B.mutation(api.conversations.forwardMessage, { messageId: s.tB.messageId, targetConversationId: s.tA.conversationId } as never)],
    ["sendMessage(conv B, anexo de A)", () => B.mutation(api.conversations.sendMessage, { conversationId: s.tB.conversationId, content: "oi", contentType: "image", attachments: [s.tA.fileId] } as never)],
    ["assumeConversation(conv A)", () => B.mutation(api.conversations.assumeConversation, { conversationId: s.tA.conversationId } as never)],
    ["createActivity(lead A)", () => B.mutation(api.activities.createActivity, { leadId: s.tA.leadId, type: "note", content: "x" } as never)],
    ["requestHandoff(lead A)", () => B.mutation(api.handoffs.requestHandoff, { leadId: s.tA.leadId, reason: "x", suggestedActions: [] } as never)],
    ["acceptHandoff(repasse aberto de A)", () => B.mutation(api.handoffs.acceptHandoff, { handoffId: sh.handoffSA } as never)],
    ["bookAppointment(lead A)", () => B.mutation(api.schedulingMutations.bookAppointment, { organizationId: org, serviceId: sh.serviceId, startTime: Math.ceil((now + 3 * 86_400_000) / 3_600_000) * 3_600_000, leadId: s.tA.leadId, contactId: s.tA.contactId } as never)],
    ["bookAppointment(conv A)", () => B.mutation(api.schedulingMutations.bookAppointment, { organizationId: org, serviceId: sh.serviceId, startTime: Math.ceil((now + 4 * 86_400_000) / 3_600_000) * 3_600_000, conversationId: s.tA.conversationId } as never)],
    ["cancelAppointment(A)", () => B.mutation(api.schedulingMutations.cancelAppointment, { organizationId: org, appointmentId: sh.apptSA } as never)],
    ["confirmPendingAction(de A)", () => B.mutation(api.copilot.confirmPendingAction, { actionId: x.pendingA, pendingActionId: x.pendingA } as never)],
  ];
  const passed: string[] = [];
  for (const [label, f] of attempts) if ((await refused(f())) === null) passed.push(label);
  await cancelPendingJobs(t);
  expect(passed).toEqual([]);
  const snap = await t.run(async (c) => ({ lead: await c.db.get(s.tA.leadId), task: await c.db.get(s.taskA), appt: await c.db.get(sh.apptSA), doc: await c.db.get(x.docFileId) }));
  expect(snap.lead?.assignedTo).toBeUndefined();
  expect(snap.task?.status).toBe("pending");
  expect((snap.appt as any)?.status).toBe("scheduled");
  expect(snap.doc?.leadId).toBe(s.tA.leadId);
});

test("SAFE: leituras por id, listas, buscas e contadores de B não trazem nada de A", async () => {
  const { s, x, sh } = await setup();
  await t.run(async (ctx) => {
    for (const tk of await ctx.db.query("tasks").collect()) await ctx.db.patch(tk._id, { searchText: `${tk.title} ${tk.description ?? ""}`.toLowerCase() } as never);
  });
  const org = s.organizationId;
  const now = Date.now();
  for (const who of [s.B, s.B2]) {
    const B = asMember(t, who);
    const reads: [string, () => Promise<unknown>][] = [
      ["getContactWithLeads(compartilhado)", () => B.query(api.contacts.getContactWithLeads, { contactId: sh.contactId } as never)],
      ["getEventsByContact(compartilhado)", () => B.query(api.calendar.getEventsByContact, { contactId: sh.contactId } as never)],
      ["scheduling.listForContact(compartilhado)", () => B.query(api.scheduling.listForContact, { contactId: sh.contactId, now } as never)],
      ["groupChats.listGroupsForContact(A)", () => B.query(api.groupChats.listGroupsForContact, { organizationId: org, contactId: s.tA.contactId } as never)],
      ["getAppointment(A)", () => B.query(api.scheduling.getAppointment, { appointmentId: sh.apptSA } as never)],
      ["getAppointmentContactPhone(A)", () => B.query(api.scheduling.getAppointmentContactPhone, { appointmentId: sh.apptSA } as never)],
      ["listAgendaDay", () => B.query(api.scheduling.listAgendaDay, { organizationId: org, localDate: "2026-12-08" } as never)],
      ["getTask(delegada sobre lead de A)", () => B.query(api.tasks.getTask, { taskId: sh.taskDelegated } as never)],
      ["getEvent(evento de B no lead de A)", () => B.query(api.calendar.getEvent, { eventId: sh.eventBonA } as never)],
      ["getLeadDocuments(lead A)", () => B.query(api.files.getLeadDocuments, { leadId: s.tA.leadId } as never)],
      ["getActivities(lead A)", () => B.query(api.activities.getActivities, { leadId: s.tA.leadId } as never)],
      ["getComments(taskA)", () => B.query(api.taskComments.getComments, { taskId: s.taskA } as never)],
      ["getCampaignReport(A)", () => B.query(api.campaigns.getCampaignReport, { campaignId: x.campaignA } as never).catch(() => null)],
      ["getCampaignRecipients(A)", () => B.query(api.campaigns.getCampaignRecipients, { campaignId: x.campaignA, paginationOpts: { numItems: 20, cursor: null } } as never)],
      ["getCampaignsForLead(A)", () => B.query(api.campaigns.getCampaignsForLead, { leadId: s.tA.leadId } as never)],
      ["copilot.getThreadMessages(A)", () => B.query(api.copilot.getThreadMessages, { threadId: x.threadA } as never).catch(() => null)],
      ["copilot.listPendingActions", () => B.query(api.copilot.listPendingActions, { organizationId: org } as never)],
      ["savedViews(leads)", () => B.query(api.savedViews.getSavedViews, { organizationId: org, entityType: "leads" } as never)],
      ["searchContacts(nome)", () => B.query(api.contacts.searchContacts, { organizationId: org, searchText: MARK.A.contact })],
      ["searchContacts(telefone)", () => B.query(api.contacts.searchContacts, { organizationId: org, searchText: MARK.A.phone })],
      ["searchConversationsByContact", () => B.query(api.conversations.searchConversationsByContact, { organizationId: org, searchQuery: MARK.A.contact })],
      ["searchTasks", () => B.query(api.tasks.searchTasks, { organizationId: org, searchText: "segredo" })],
      ["dashboardSummary", () => B.query(api.dashboard.getDashboardSummary, { organizationId: org } as never)],
      ["notifications.list", () => B.query(api.notifications.list, { organizationId: org, paginationOpts: { numItems: 20, cursor: null } } as never)],
    ];
    for (const [label, f] of reads) {
      let r: unknown;
      try {
        r = await f();
      } catch (e) {
        throw new Error(`${label}: ${(e as Error).message}`);
      }
      expectNoA(r, label);
    }
    // contadores: carteira de B (2 leads: o dele e o compartilhado em chB), não os 8 da org
    const counts = (await B.query(api.boards.getLeadCountsByBoard, { organizationId: org } as never)) as any[];
    expect(counts[0].count).toBe(2);
    const pipeline = (await B.query(api.dashboard.getPipelineStats, { organizationId: org } as never)) as any[];
    expect(pipeline[0].stages[0].leadCount).toBe(2);
    expect((await B.query(api.scheduling.listAgendaRange, { organizationId: org, fromLocalDate: "2026-12-07", toLocalDate: "2026-12-09" })).days.every((d) => d.active === 0)).toBe(true);
  }
  // excluir a thread do Copiloto de A é no-op
  await asMember(t, s.B).mutation(api.copilot.deleteThread, { threadId: x.threadA });
  expect(await t.run((c) => c.db.get(x.threadA))).not.toBeNull();
  // bulk em lead de A: no-op
  await asMember(t, s.B2).mutation(api.leads.bulkDeleteLeads, { organizationId: org, leadIds: [s.tA.leadId] } as never).catch(() => null);
  expect(await t.run((c) => c.db.get(s.tA.leadId))).not.toBeNull();
  const rel = (await asMember(t, s.B).mutation(api.contacts.bulkSetContactRelation, { organizationId: org, contactIds: [s.tA.contactId], relation: "personal" } as never)) as any;
  expect(rel.changed).toBe(0);
  await cancelPendingJobs(t);
});

// ───────────────────────── Módulo DESLIGADO ─────────────────────────

test("OFF: com o módulo desligado o agent lê tudo como antes (5 leituras)", async () => {
  const { s, sh } = await setup({ moduleOn: false });
  const B = asMember(t, s.B);
  const org = s.organizationId;
  const convs = J2(await B.query(api.conversations.getConversations, { organizationId: org } as never));
  expect(convs).toContain(s.tA.conversationId);
  expect(convs).toContain(s.tLegacy.conversationId);
  const leads = J2(await B.query(api.leads.getLeads, { organizationId: org } as never));
  for (const mk of [MARK.A.lead, MARK.N.lead, MARK.LEGACY.lead, "LEADCOMP-SEGREDO-DO-A"]) expect(leads).toContain(mk);
  const contacts = J2(await B.query(api.contacts.getContacts, { organizationId: org, paginationOpts: { numItems: 50, cursor: null } } as never).catch(() => B.query(api.contacts.getContacts, { organizationId: org } as never)));
  for (const mk of [MARK.A.contact, MARK.N.contact, MARK.LEGACY.contact]) expect(contacts).toContain(mk);
  const tasks = J2(await B.query(api.tasks.getTasks, { organizationId: org } as never));
  expect(tasks).toContain("TAREFA-SEGREDO-DO-A");
  expect(tasks).toContain("TASKCOMP-SEGREDO-DO-A");
  expect(J2(await B.query(api.tasks.getTask, { taskId: sh.taskSA }))).toContain(MARK.A.contact.slice(0, 0) + "TASKCOMP-SEGREDO-DO-A");
  // aviso de B sobre a conversa de A (existia antes de qualquer corte) continua no sino
  await t.run(async (ctx) => {
    await ctx.db.insert("notifications", { organizationId: org, memberId: s.B.memberId, type: "new_message", title: "AVISO-PARA-B", conversationId: s.tA.conversationId, createdAt: Date.now() });
  });
  expect(J2(await B.query(api.notifications.list, { organizationId: org, paginationOpts: { numItems: 20, cursor: null } } as never))).toContain("AVISO-PARA-B");
  expect(await B.query(api.notifications.unreadCount, { organizationId: org } as never)).toBe(1);
  // detalhes por id e contadores
  expect(await B.query(api.leads.getLead, { leadId: s.tA.leadId } as never)).not.toBeNull();
  expect(await B.query(api.contacts.getContact, { contactId: s.tA.contactId } as never)).not.toBeNull();
  expect(J2(await B.query(api.conversations.getMessages, { conversationId: s.tA.conversationId } as never))).toContain("SEGREDO-DO-A");
  expect(((await B.query(api.boards.getLeadCountsByBoard, { organizationId: org } as never)) as any[])[0].count).toBe(8);
});
