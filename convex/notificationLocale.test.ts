/// <reference types="vite/client" />
/**
 * Notificações no idioma de quem recebe: dicionários es/en cobrem todo tipo sem cair no português nem
 * deixar placeholder cru; o sino grava o texto no idioma de cada destinatário no MESMO evento.
 * (Que o português não mudou é provado pelos goldens de `lib/notificationCopy.test.ts`, sem alteração.)
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { COPY_TYPES, notificationCopy, whenLabel, type CopyInput } from "./lib/notificationCopy";
import { NOTIFICATION_DICTIONARIES } from "./lib/notificationDict";
import { UI_LOCALES, type UiLocale } from "./lib/uiLocale";
import { buildPushPayload } from "./lib/webPush";
import { createNotification } from "./lib/notify";
import { notifyBillingAdmins } from "./lib/billingNotify";
import { notifyClosureConflicts } from "./lib/schedConflictNotify";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

// 07/11/2026 15:00 UTC = 12:00 em São Paulo.
const NOW = Date.UTC(2026, 10, 7, 15, 0);
const TOMORROW_1730 = Date.UTC(2026, 10, 8, 20, 30);

/** Pelo menos uma entrada por tipo (o `Record` faz o `tsc` cobrar tipo novo) e as variações com texto próprio. */
const SAMPLES: Record<CopyInput["type"], CopyInput[]> = {
  task_assigned: [
    { type: "task_assigned", taskTitle: "Ligar para o cliente", actorName: "Bruno", dueAt: TOMORROW_1730 },
    { type: "task_assigned", taskTitle: "Ligar para o cliente" },
  ],
  webhook_auto_disabled: [
    { type: "webhook_auto_disabled", webhookName: "ERP" },
    { type: "webhook_auto_disabled", webhookName: "" },
  ],
  approval_requested: [
    { type: "approval_requested", kind: "campaign_launch", actorName: "Agente SDR", entityName: "Black Friday" },
    { type: "approval_requested", kind: "group_post_activate", entityName: "Bom dia" },
    { type: "approval_requested", kind: "opt_out_remove", actorName: "Agente SDR" },
    { type: "approval_requested", kind: "custom", actorName: "Agente SDR" },
  ],
  task_comment_mention: [{ type: "task_comment_mention", taskTitle: "Proposta", actorName: "Bruno", excerpt: "@Ana pode revisar?" }],
  task_due_soon: [
    { type: "task_due_soon", taskTitle: "Proposta", dueAt: TOMORROW_1730 },
    { type: "task_due_soon", taskTitle: "Proposta", dueNow: true },
    { type: "task_due_soon", taskTitle: "Proposta", snoozed: true },
    { type: "task_due_soon", taskTitle: "Proposta" },
  ],
  task_overdue: [{ type: "task_overdue", taskTitle: "Contrato", dueAt: NOW - 3_600_000 }],
  handoff_requested: [
    { type: "handoff_requested", contactName: "Ana Souza", reason: "Quer desconto" },
    { type: "handoff_requested", contactName: "Ana Souza", fromHumanName: "Bruno" },
  ],
  handoff_resolved: [
    { type: "handoff_resolved", contactName: "Ana Souza", actorName: "Bruno", outcome: "accepted" },
    { type: "handoff_resolved", contactName: "Ana Souza", actorName: "Bruno", outcome: "rejected" },
  ],
  ai_draft_pending: [
    { type: "ai_draft_pending", contactName: "Ana Souza" },
    { type: "ai_draft_pending", groupName: "Sementes", count: 3 },
  ],
  campaign_completed: [
    { type: "campaign_completed", campaignName: "Black Friday", sent: 10, failed: 1, replied: 2 },
    { type: "campaign_completed", campaignName: "Black Friday", sent: 1, failed: 0, replied: 1 },
  ],
  campaign_paused: [{ type: "campaign_paused", campaignName: "Black Friday", reason: "Muitas falhas" }],
  group_joined: [{ type: "group_joined", groupName: "Sementes" }],
  group_mention: [
    { type: "group_mention", groupName: "Sementes", senderName: "Carla", preview: "oi" },
    { type: "group_mention", groupName: "Sementes", count: 3 },
    { type: "group_mention", groupName: "Sementes", keyword: "orçamento", count: 2 },
  ],
  group_post_pending: [{ type: "group_post_pending", postName: "Oferta", preview: "Texto" }],
  group_post_failed: [
    { type: "group_post_failed", kind: "paused", postName: "Oferta" },
    { type: "group_post_failed", kind: "not_sent", postName: "Oferta" },
    { type: "group_post_failed", kind: "ai_failed", postName: "Oferta" },
  ],
  group_opportunity: [{ type: "group_opportunity", groupName: "Sementes", label: "Oportunidade", summary: "Quer comprar" }],
  group_digest: [{ type: "group_digest", groupName: "Sementes", summary: "Resumo" }],
  ai_followup_needs_human: [
    { type: "ai_followup_needs_human", contactName: "Ana Souza", reason: "Sem resposta" },
    { type: "ai_followup_needs_human", reason: "Sem resposta" },
    { type: "ai_followup_needs_human", contactName: "Ana Souza", reason: "a IA pediu ajuda da equipe", askedTeam: true },
    { type: "ai_followup_needs_human", taskTitle: "Retomar contato", reason: "a IA pediu ajuda da equipe", askedTeam: true },
  ],
  conversation_transferred: [
    { type: "conversation_transferred", kind: "assign", actorName: "Bruno", contactName: "Ana Souza" },
    { type: "conversation_transferred", kind: "transfer", actorName: "Bruno", contactName: "Ana Souza", departmentName: "Vendas" },
    { type: "conversation_transferred", kind: "transfer", actorName: "Bruno", contactName: "Ana Souza" },
  ],
  conversation_returned_to_ai: [{ type: "conversation_returned_to_ai", contactName: "Davi Moreira", hours: 4 }],
  channel_session_lost: [
    { type: "channel_session_lost", provider: "whatsapp", channelName: "Principal" },
    { type: "channel_session_lost", provider: "meta", channelName: "Loja", state: "revoked" },
    { type: "channel_session_lost", provider: "meta", channelName: "Loja", state: "reauth_required" },
    { type: "channel_session_lost", provider: "meta", channelName: "Loja" },
  ],
  ai_spend_warning: [{ type: "ai_spend_warning", pct: 80, costBrl: "R$ 80,00", capBrl: "R$ 100,00", month: "11/2026" }],
  ai_spend_reached: [
    { type: "ai_spend_reached", costBrl: "R$ 100,00", capBrl: "R$ 100,00", blockMode: true },
    { type: "ai_spend_reached", costBrl: "R$ 100,00", capBrl: "R$ 100,00", blockMode: false },
  ],
  new_message: [
    { type: "new_message", contactName: "Ana Souza", count: 1, preview: "oi" },
    { type: "new_message", contactName: "Ana Souza", count: 4 },
  ],
  lead_assigned: [
    { type: "lead_assigned", leadTitle: "Ana Souza", actorName: "Bruno" },
    { type: "lead_assigned", leadTitle: "Ana Souza" },
  ],
  plan_usage_warning: [
    { type: "plan_usage_warning", meter: "ai", pct: 80, month: "11/2026" },
    { type: "plan_usage_warning", meter: "campaign", pct: 80, month: "11/2026" },
  ],
  plan_usage_reached: [
    { type: "plan_usage_reached", meter: "ai", overageEnabled: true },
    { type: "plan_usage_reached", meter: "ai", overageEnabled: false },
    { type: "plan_usage_reached", meter: "campaign", overageEnabled: false },
  ],
  plan_overage_cap_reached: [{ type: "plan_overage_cap_reached", capBrl: "R$ 50,00" }],
  trial_ending: [
    { type: "trial_ending", daysLeft: 1, endsAt: "10/11/2026" },
    { type: "trial_ending", daysLeft: 3, endsAt: "10/11/2026", cardPending: true },
  ],
  plan_read_only: [
    { type: "plan_read_only", reason: "trial_ended", endsAt: "10/11/2026" },
    { type: "plan_read_only", reason: "manual" },
  ],
  plan_payment_overdue: [
    { type: "plan_payment_overdue", dueDate: "10/11/2026" },
    { type: "plan_payment_overdue" },
    { type: "plan_payment_overdue", cardRefused: true, amountBrl: "R$ 99,00", worksUntil: "20/11/2026" },
    { type: "plan_payment_overdue", cardRefused: true },
  ],
  plan_payment_received: [
    { type: "plan_payment_received", planLabel: "Profissional", amountBrl: "R$ 99,00" },
    { type: "plan_payment_received", cardSwitch: true },
  ],
  plan_charge_upcoming: [
    { type: "plan_charge_upcoming", planLabel: "Profissional", amountBrl: "R$ 99,00", dueDate: "10/12/2026", paymentMethod: "card" },
    { type: "plan_charge_upcoming", planLabel: "Profissional", paymentMethod: "invoice" },
  ],
  plan_changed: [{ type: "plan_changed", planLabel: "Profissional" }],
  plan_change_scheduled: [{ type: "plan_change_scheduled", planLabel: "Profissional", effectiveAt: "10/12/2026" }],
  plan_cancel_scheduled: [{ type: "plan_cancel_scheduled", endsAt: "10/12/2026" }],
  plan_canceled: [{ type: "plan_canceled" }],
  plan_refunded: [
    { type: "plan_refunded", amountBrl: "R$ 99,00" },
    { type: "plan_refunded", duplicate: true },
  ],
  appointment_conflict: [
    { type: "appointment_conflict", kind: "resource_closed", count: 1, resourceName: "Sala 1", dateLabel: "10/11" },
    { type: "appointment_conflict", kind: "capacity", count: 3 },
    { type: "appointment_conflict", kind: "resource_removed", count: 2, resourceName: "Sala 1" },
    { type: "appointment_conflict", kind: "resource_closed", count: 2, resourceName: "Sala 1", problem: "failed" },
  ],
  appointment_no_outcome: [
    { type: "appointment_no_outcome", count: 1 },
    { type: "appointment_no_outcome", count: 5 },
    { type: "appointment_no_outcome", count: 50, capped: true },
  ],
  appointment_pending_approval: [
    { type: "appointment_pending_approval", label: "qui, 27/11/2026 às 10:00 (Corte)" },
    { type: "appointment_pending_approval", firstName: "Ana" },
    { type: "appointment_pending_approval", dailyCap: 5, label: "qui, 27/11/2026 às 10:00 (Corte)" },
    { type: "appointment_pending_approval", expiredCount: 1 },
    { type: "appointment_pending_approval", expiredCount: 4 },
    { type: "appointment_pending_approval", expiredOwn: true },
  ],
  appointment_created: [
    { type: "appointment_created", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00" },
    { type: "appointment_created", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00", inConflict: true },
    { type: "appointment_created", contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00", approved: true },
  ],
  appointment_suggestion: (["confirmou", "remarcou", "cancelou", "aprovar", "substituir", "correcao"] as const).flatMap((kind) => [
    { type: "appointment_suggestion", kind, contactName: "Ana Souza", whenLabel: "qui, 27/11 às 10:00", fromLabel: "qua, 26/11 às 09:00" } as CopyInput,
    { type: "appointment_suggestion", kind, contactName: "Ana Souza" } as CopyInput,
  ]),
  appointment_ai_booked: [
    { type: "appointment_ai_booked", label: "qui, 27/11/2026 às 10:00 (Corte)" },
    { type: "appointment_ai_booked", kind: "rescheduled", label: "qui, 27/11/2026 às 10:00", fromLabel: "qua, 26/11/2026 às 09:00" },
    { type: "appointment_ai_booked", kind: "cancelled", label: "qui, 27/11/2026 às 10:00" },
    { type: "appointment_ai_booked", kind: "withdrawn", label: "qui, 27/11/2026 às 10:00" },
  ],
  appointment_changed_by_other: (["booked", "rescheduled", "moved_in", "moved_out", "cancelled", "undone", "restored", "reinstated", "unapproved"] as const).map(
    (kind) =>
      ({ type: "appointment_changed_by_other", kind, actorName: "Bruno", serviceName: "Corte", whenLabel: "qui, 27/11/2026 às 10:00", fromLabel: "qua, 26/11/2026 às 09:00", people: 2 }) as CopyInput
  ),
  support_reply: [
    { type: "support_reply", ticketNumber: 12, kind: "reply", subject: "Dúvida" },
    { type: "support_reply", ticketNumber: 12, kind: "reply", count: 3 },
    { type: "support_reply", ticketNumber: 12, kind: "resolved" },
  ],
  private_contact_removed: [{ type: "private_contact_removed", actorName: "Bruno", stageName: "Proposta", channelName: "Principal", phoneLast4: "••• 1234" }],
  catalog_flag: (["price", "availability", "photo", "info", "other"] as const).map((reason) => ({
    type: "catalog_flag" as const, itemName: "Sala Ipê", reason, actorName: "Bruno",
  })),
};

/** Títulos que são iguais em português e no idioma (cognatos). */
const SAME_TITLE_OK: Record<"es" | "en", Set<string>> = {
  es: new Set(["Reembolso solicitado"]),
  en: new Set(),
};

/** Tipos cujo corpo, nos exemplos, é só texto de quem escreveu (prévia, motivo, tarefa): pode ser igual nos idiomas. */
const BODY_IS_USER_TEXT: ReadonlySet<CopyInput["type"]> = new Set([
  "task_assigned",
  "handoff_requested",
  "task_comment_mention",
  "campaign_paused",
  "group_post_pending",
  "group_post_failed",
  "group_mention",
  "group_opportunity",
  "group_digest",
  "ai_followup_needs_human",
  "conversation_transferred",
  "channel_session_lost",
  "new_message",
  "support_reply",
  "private_contact_removed", // "Etapa" é igual em es (termo fixo do glossário)
]);

const RAW = /undefined|\[object|NaN|\$\{|\{\{|\bnull\b/;
// Letras que só existem em português: nenhuma frase es/en pode tê-las (os dados de exemplo são acentuados de propósito, então limpamos antes).
const PT_ONLY = /[ãõç]/i;

describe("dicionários de notificação", () => {
  test("todo tipo do formatador tem exemplo, e todo idioma de interface tem dicionário", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...COPY_TYPES].sort());
    expect(Object.keys(NOTIFICATION_DICTIONARIES).sort()).toEqual([...UI_LOCALES].sort());
  });

  const inputs = Object.values(SAMPLES).flat();
  test.each(["es", "en"] as const)("cada exemplo em %s difere do português e não tem placeholder cru", (locale) => {
    expect(inputs.length).toBeGreaterThan(100);
    for (const input of inputs) {
      const pt = notificationCopy(input, { now: NOW });
      const out = notificationCopy(input, { now: NOW, locale });
      const label = `${input.type}:${JSON.stringify(input)}`;
      // Título e corpo separados; só os cognatos legítimos (lista curta e explícita) podem repetir o título.
      if (!SAME_TITLE_OK[locale].has(pt.title)) expect(out.title, label).not.toBe(pt.title);
      if (pt.body !== undefined && !BODY_IS_USER_TEXT.has(input.type)) expect(out.body, label).not.toBe(pt.body);
      expect(out.title, label).toBeTruthy();
      if (pt.body !== undefined) expect(out.body, label).toBeTruthy();
      for (const text of [out.title, out.body ?? ""]) {
        expect(text, label).not.toMatch(RAW);
      }
    }
  });

  test.each(["es", "en"] as const)("%s: nenhuma frase fixa usa letras do português", (locale) => {
    // Só o texto do dicionário: rodamos com dados sem acento e conferimos título e corpo.
    const clean = (s: string) => s.replace(/[ÀÁÂÃÇÉÊÍÓÔÕÚàáâãçéêíóôõú]/g, "x");
    for (const input of Object.values(SAMPLES).flat()) {
      const out = notificationCopy(JSON.parse(clean(JSON.stringify(input))) as CopyInput, { now: NOW, locale });
      expect(`${out.title} ${out.body ?? ""}`, input.type).not.toMatch(PT_ONLY);
    }
  });

  test("sem idioma = português, idêntico ao idioma pt-BR explícito", () => {
    for (const input of Object.values(SAMPLES).flat()) {
      expect(notificationCopy(input, { now: NOW, locale: "pt-BR" })).toEqual(notificationCopy(input, { now: NOW }));
    }
  });

  test("datas no fuso da org e no idioma de quem recebe", () => {
    const sp = { timeZone: "America/Sao_Paulo", now: NOW };
    expect(whenLabel(TOMORROW_1730, sp)).toBe("amanhã às 17:30");
    expect(whenLabel(TOMORROW_1730, { ...sp, locale: "es" })).toBe("mañana a las 17:30");
    expect(whenLabel(TOMORROW_1730, { ...sp, locale: "en" })).toBe("tomorrow at 17:30");
    const far = Date.UTC(2026, 10, 25, 15, 0);
    expect(whenLabel(far, sp)).toBe("em 25/11 às 12:00");
    expect(whenLabel(far, { ...sp, locale: "es" })).toBe("el 25/11 a las 12:00");
    expect(whenLabel(far, { ...sp, locale: "en" })).toBe("on 11/25 at 12:00");
  });

  test("nomes que são telefone ou e-mail viram o rótulo do idioma, sem vazar o número", () => {
    const es = notificationCopy({ type: "new_message", contactName: "+55 11 98765-4321", count: 1, preview: "ligue 11 98765 4321" }, { locale: "es" });
    expect(es.title).toBe("Mensaje nuevo de Contacto");
    expect(es.body).toBe("ligue [teléfono]");
    const en = notificationCopy({ type: "new_message", contactName: "ana@example.com", count: 1, preview: "mail ana@example.com" }, { locale: "en" });
    expect(en.title).toBe("New message from Contact");
    expect(en.body).toBe("mail [email]");
  });

  test("push: idioma e botões do aparelho acompanham o membro", () => {
    const n = { _id: "n1", organizationId: "o1", type: "handoff_requested" as const, title: "t", createdAt: 1 };
    const base = { notification: n as never, appBaseUrl: "https://app.example.test", showPreview: true, renotify: false };
    const pt = buildPushPayload(base);
    expect(pt.notification.lang).toBe("pt-BR");
    expect(pt.hnb.actions?.map((a) => a.title)).toEqual(["Assumir", "Abrir"]);
    const es = buildPushPayload({ ...base, locale: "es" });
    expect(es.notification.lang).toBe("es");
    expect(es.hnb.actions?.map((a) => a.title)).toEqual(["Tomar", "Abrir"]);
    const en = buildPushPayload({ ...base, locale: "en" });
    expect(en.notification.lang).toBe("en");
    expect(en.hnb.actions?.map((a) => a.title)).toEqual(["Take over", "Open"]);
  });
});

describe("sino no idioma de quem recebe (convex-test)", () => {
  let t: TestConvex<typeof schema>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-15T15:00:00Z"));
    for (const level of ["log", "warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation(() => {});
    t = convexTest(schema, modules);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function seed() {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Org Idiomas",
        slug: "org-idiomas",
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        billing: { plan: "profissional", status: "active", overrides: { aiAttendances: 10, campaignSends: 10 }, updatedAt: 1 },
        createdAt: now,
        updatedAt: now,
      });
      const mk = async (name: string, uiLocale?: UiLocale) => {
        const userId = await ctx.db.insert("users", { name, email: `${name.toLowerCase()}@example.test` });
        return await ctx.db.insert("teamMembers", {
          organizationId, userId, name, role: "admin", type: "human", status: "active",
          ...(uiLocale ? { uiLocale } : {}),
          createdAt: now, updatedAt: now,
        });
      };
      return { organizationId, esId: await mk("Carla", "es"), enId: await mk("Dave", "en"), ptId: await mk("Eva") };
    });
  }

  const notesOf = (memberId: Id<"teamMembers">) =>
    t.run((ctx) =>
      ctx.db.query("notifications").withIndex("by_member_and_created", (q) => q.eq("memberId", memberId)).collect()
    );

  test("mesmo evento: membro es recebe em espanhol, en em inglês e quem não tem idioma em português", async () => {
    const s = await seed();
    const sent = await t.run((ctx) =>
      notifyBillingAdmins(ctx, { organizationId: s.organizationId, type: "plan_canceled", data: {}, dedupeKey: "k-canceled" })
    );
    expect(sent).toBe(3);
    const [es] = await notesOf(s.esId);
    const [en] = await notesOf(s.enId);
    const [pt] = await notesOf(s.ptId);
    expect(pt.title).toBe("Assinatura cancelada");
    expect(es.title).toBe("Suscripción cancelada");
    expect(en.title).toBe("Subscription canceled");
    expect(es.body).toContain("modo solo lectura");
    expect(en.body).toContain("read-only");
    expect(pt.body).toContain("modo só leitura");
  });

  test("texto com data usa o idioma do membro e o fuso da org", async () => {
    const s = await seed();
    for (const memberId of [s.esId, s.ptId, s.enId]) {
      await t.run((ctx) =>
        createNotification(ctx, {
          organizationId: s.organizationId,
          memberId,
          type: "task_due_soon",
          copyFor: (locale) =>
            notificationCopy({ type: "task_due_soon", taskTitle: "Proposta", dueAt: Date.UTC(2026, 9, 16, 20, 30) }, { timeZone: "America/Sao_Paulo", now: Date.now(), locale }),
        })
      );
    }
    expect((await notesOf(s.ptId))[0].title).toBe("Proposta vence amanhã às 17:30");
    expect((await notesOf(s.esId))[0].title).toBe("Proposta vence mañana a las 17:30");
    expect((await notesOf(s.enId))[0].title).toBe("Proposta is due tomorrow at 17:30");
  });

  test("agrupamento: o patch também é regravado no idioma do membro", async () => {
    const s = await seed();
    const mk = (memberId: Id<"teamMembers">) =>
      t.run((ctx) =>
        createNotification(ctx, {
          organizationId: s.organizationId,
          memberId,
          type: "new_message",
          copyFor: (locale) => notificationCopy({ type: "new_message", contactName: "Ana Souza", count: 1 }, { locale }),
          coalesce: { key: "new_message:c1", render: (count, locale) => notificationCopy({ type: "new_message", contactName: "Ana Souza", count }, { locale }) },
        })
      );
    await mk(s.esId);
    await mk(s.esId);
    await mk(s.ptId);
    await mk(s.ptId);
    const es = await notesOf(s.esId);
    const pt = await notesOf(s.ptId);
    expect(es).toHaveLength(1);
    expect(es[0].title).toBe("2 mensajes nuevos de Ana Souza");
    expect(pt).toHaveLength(1);
    expect(pt[0].title).toBe("2 mensagens novas de Ana Souza");
  });

  test("fan-out real com coalesce.render: membros es, en e pt no mesmo evento, também no patch", async () => {
    const s = await seed();
    const run = () =>
      t.run((ctx) =>
        notifyClosureConflicts(ctx, {
          organizationId: s.organizationId,
          closureKey: "fechamento-1",
          kind: "resource_closed",
          count: 1,
          resourceName: "Sala 1",
          firstDate: "2026-11-10",
          lastDate: "2026-11-12",
        })
      );
    await run();
    expect((await notesOf(s.ptId))[0].title).toBe("1 agendamento precisa de novo lugar");
    expect((await notesOf(s.ptId))[0].body).toContain("Sala 1 fechou em 10/11 a 12/11");
    expect((await notesOf(s.esId))[0].body).toContain("Sala 1 cerró el 10/11 al 12/11");
    expect((await notesOf(s.enId))[0].body).toContain("Sala 1 closed on Nov 10 to Nov 12");
    await run(); // mesmo closureKey: o patch regrava com a contagem acumulada, no idioma de cada um
    const [pt] = await notesOf(s.ptId);
    const [es] = await notesOf(s.esId);
    const [en] = await notesOf(s.enId);
    expect(pt.title).toBe("2 agendamentos precisam de novo lugar");
    expect(es.title).toBe("2 citas necesitan un nuevo lugar");
    expect(en.title).toBe("2 appointments need a new place");
    expect(await notesOf(s.esId)).toHaveLength(1);
  });

  test("datas de cobrança: inglês usa mês abreviado, espanhol e português mantêm DD/MM/AAAA", () => {
    const input = { type: "trial_ending", daysLeft: 3, endsAt: "10/11/2026" } as const;
    expect(notificationCopy(input).body).toContain("em 10/11/2026");
    expect(notificationCopy(input, { locale: "es" }).body).toContain("el 10/11/2026");
    expect(notificationCopy(input, { locale: "en" }).body).toContain("on Nov 10, 2026");
    expect(notificationCopy({ type: "ai_spend_warning", pct: 80, costBrl: "R$ 1,00", capBrl: "R$ 2,00", month: "2026-11" }, { locale: "en" }).body).toContain("in Nov 2026");
  });

  test("tipo de oportunidade, setor e 'nenhum grupo' saem no idioma de quem recebe", () => {
    const opp = (locale?: "es" | "en") =>
      notificationCopy({ type: "group_opportunity", groupName: "Sementes", label: "Pedido de orçamento", tipo: "orcamento", summary: "x" }, { locale }).title;
    expect(opp()).toBe("Pedido de orçamento no grupo Sementes");
    expect(opp("es")).toBe("Solicitud de presupuesto en el grupo Sementes");
    expect(opp("en")).toBe("Quote request in the group Sementes");
    const dept = (locale?: "es" | "en") =>
      notificationCopy({ type: "conversation_transferred", kind: "transfer", actorName: "Bruno", contactName: "Ana", departmentName: "" }, { locale }).title;
    expect(dept()).toBe("Bruno transferiu a conversa com Ana para o setor");
    expect(dept("en")).toBe("Bruno transferred the conversation with Ana to the department");
    const none = (locale?: "es" | "en") =>
      notificationCopy({ type: "group_post_failed", kind: "not_sent", postName: "Oferta", noneReceived: true }, { locale }).body;
    expect(none()).toBe("Nenhum grupo recebeu a mensagem");
    expect(none("es")).toBe("Ningún grupo recibió el mensaje");
  });

  test("título e corpo já prontos (sem copyFor) continuam gravados como vieram", async () => {
    const s = await seed();
    await t.run((ctx) =>
      createNotification(ctx, { organizationId: s.organizationId, memberId: s.esId, type: "plan_changed", title: "Texto fixo", body: "Corpo fixo" })
    );
    const [n] = await notesOf(s.esId);
    expect({ title: n.title, body: n.body }).toEqual({ title: "Texto fixo", body: "Corpo fixo" });
  });
});
