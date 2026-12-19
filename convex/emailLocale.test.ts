/// <reference types="vite/client" />
/**
 * E-mails no idioma de quem recebe.
 *
 * - Golden: o português é BYTE A BYTE o que os templates produziam antes da tradução (hash de assunto + HTML de
 *   cada amostra, gerado no código anterior). Texto de português mudou de propósito? Regere os hashes.
 * - es/en: diferem do português, sem placeholder cru, datas no idioma, dicionários completos.
 * - Entrega: destinatário sem `uiLocale` recebe português; com `uiLocale`, o idioma dele (membro, conta no reset,
 *   outro vínculo da mesma pessoa).
 * - Fora de propósito: `formConfirmation` (cliente final da organização) continua em português.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "./_generated/api";
import schema from "./schema";
import * as emailModule from "./email";
import { buildTemplate } from "./emailTemplates";
import { buildPasswordResetTemplate } from "./authEmailTemplates";
import { renderAllEmailSamples } from "./lib/emailSamples.test-helper";
import { EMAIL_DICTIONARIES } from "./lib/emailDict";
import { UI_LOCALES, type UiLocale } from "./lib/uiLocale";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const hash = (r: { subject: string; html: string }) => createHash("sha256").update(r.subject + "\n" + r.html).digest("hex").slice(0, 16);

const GOLDEN_PT: Record<string, string> = {
  "invite": "bd5bb79be237ee8c",
  "handoffRequested:human": "1297a034dce8b3f1",
  "handoffRequested:ai_keyword": "d1c31575447d0f59",
  "handoffRequested:ai_tool": "d1ec9852ab513b38",
  "handoffRequested:ai_failure": "be06990f231a13a0",
  "handoffRequested:bot_suspect": "a9b4db8ed24b4b68",
  "handoffRequested:ai_budget": "1cf1136755f79810",
  "handoffRequested:none": "1297a034dce8b3f1",
  "handoffRequested:human-reason": "1ca85c7a07b49114",
  "handoffRequested:pending": "9f47bac0748d174d",
  "handoffResolved:aceito": "fcc8b3f76c715eef",
  "handoffResolved:rejeitado": "c0bec928d230cfe9",
  "taskOverdue": "de5dfb062c935574",
  "taskOverdue:min": "29a7bc3a127e0304",
  "taskOverdueSummary:more": "f9fb0f2fa4c87de0",
  "taskOverdueSummary:all": "8056b93af9442272",
  "taskAssigned": "9d758de3d2d8f0a7",
  "taskAssigned:min": "361df09924f0f232",
  "taskCommentMention": "8a828fdb74893f45",
  "taskCommentMention:min": "a1eb5d1429f03673",
  "taskDueSoon:30": "4a36ed7c32d2c3af",
  "taskDueSoon:120": "0581596a865fc898",
  "taskDueSoon:none": "271909884bcc4b42",
  "leadAssigned": "8a7d50f7aa5df958",
  "leadAssigned:min": "3596172c88561ad2",
  "dailyDigest:0": "aab263e742f327c6",
  "dailyDigest:3": "05bedafbad5c5b67",
  "formSubmission": "3459c1e6baf7c3ae",
  "formSubmission:min": "229f5fb3da870b4d",
  "formConfirmation:default": "7479dcb3b371cead",
  "formConfirmation:custom": "599cfbffcadedd59",
  "groupPostPending:skip": "ac21c83a7369f0df",
  "groupPostPending:send": "2901ef10dbdc2373",
  "groupPostFailed": "91e788b331087800",
  "aiSpendAlert:warn-warn": "d3006a3fc0fb5ae0",
  "aiSpendAlert:reached-block": "b6d24e856acbb77f",
  "aiSpendAlert:reached-warn": "c37572bcbef8f6b9",
  "planAlert": "1176449cbbcac44b",
  "planAlert:nobody": "aec6f5ee52fd62a0",
  "billingNotices:plan_charge_upcoming:card": "5c6826d002ca66ad",
  "billingCritical:plan_charge_upcoming:card": "3c39d892c79a63ce",
  "billingNotices:plan_charge_upcoming:invoice": "7cacce9d887f7895",
  "billingCritical:plan_charge_upcoming:invoice": "fdad5de01ed43391",
  "billingNotices:plan_payment_received:-": "e0ff641f10b3b000",
  "billingCritical:plan_payment_received:-": "353fb02349ec9f17",
  "billingNotices:plan_payment_overdue:-": "84c7afa6f4e00d1c",
  "billingCritical:plan_payment_overdue:-": "3278ed2d27c8c651",
  "billingNotices:trial_ending:-": "8f5504dcf2193ef3",
  "billingCritical:trial_ending:-": "97747dce78e2defd",
  "channelSessionLost:logged_out": "d770e170bf5d297a",
  "channelSessionLost:temporarily_banned": "6cac8a105a3d3ad8",
  "channelSessionLost:banned": "44cb1aaaa8e566fc",
  "channelSessionLost:outdated": "03cc16a1939b6529",
  "channelSessionLost:disconnected": "ad9f6d78956292d7",
  "channelSessionLost:outro": "0d817c68f5a6e17a",
  "channelSessionLost:expires": "eeb2d2904864dc6c",
  "channelSessionLost:paused-one": "b0771a77ea48429a",
  "channelSessionLost:meta:data_access_expiring": "18d564c5203c60a3",
  "channelSessionLost:meta:revoked": "11adeb5c3516aafa",
  "channelSessionLost:meta:error": "38d65571c8b87f3a",
  "supportReply:reply": "4df6c0e9430be46b",
  "supportReply:resolved": "ea6b384dce4c2c00",
  "supportReply:min": "3c063b8c8836445f",
  "auth:reset": "7960388a7438c107",
  "auth:verification": "d0266a484ec3772a",
  "auth:welcome": "c9ef411b2671d304",
  "auth:welcome:noname": "a089680bfcfc948e",
  "auth:addedToOrg": "0c49dac9dc52d67a",
  "auth:addedToOrg:pending": "6a97dc89cc05ec4a"
};

describe("português idêntico ao de antes", () => {
  test("toda amostra (sem locale e com pt-BR) tem o hash anterior", () => {
    const bad: string[] = [];
    for (const locale of [undefined, "pt-BR" as const]) {
      for (const [name, r] of renderAllEmailSamples(locale)) if (GOLDEN_PT[name] !== hash(r)) bad.push(`${name} (${locale ?? "sem locale"})`);
    }
    expect(bad).toEqual([]);
    expect(renderAllEmailSamples().length).toBe(Object.keys(GOLDEN_PT).length);
  });
});

describe.each(["es", "en"] as const)("%s", (locale) => {
  const pt = new Map(renderAllEmailSamples("pt-BR"));
  const samples = renderAllEmailSamples(locale);

  test.each(samples.map(([n]) => n))("%s: assunto e corpo diferem do português, sem placeholder cru", (name) => {
    const r = new Map(samples).get(name)!;
    const base = pt.get(name)!;
    if (name.startsWith("formConfirmation")) {
      // Cliente final da organização: fora desta frente, igual ao português em qualquer idioma.
      expect(r).toEqual(base);
      return;
    }
    // Nos avisos de plano/cobrança o título vem pronto do chamador (já no idioma do destinatário).
    if (!/^(billing|planAlert)/.test(name)) expect(r.subject).not.toBe(base.subject);
    expect(r.html).not.toBe(base.html);
    expect(r.html).toContain(`<html lang="${locale}"`);
    for (const text of [r.subject, r.html]) {
      expect(text).not.toMatch(/\$\{|\{\{|\bundefined\b|\[object|\bNaN\b|\bnull\b/);
    }
    expect(r.subject).not.toMatch(/[\r\n]/);
  });

  test("a casca não fica em português", () => {
    const html = new Map(samples).get("leadAssigned")!.html;
    expect(html).not.toContain("Humanos e IAs no mesmo time");
    expect(html).not.toContain("Gerenciar preferências de e-mail");
  });
});

describe("dicionários completos", () => {
  type Leaf = [path: string, value: unknown];
  const leaves = (obj: unknown, prefix = ""): Leaf[] =>
    Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
      v && typeof v === "object" ? leaves(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v] as Leaf],
    );
  // Palavras iguais nos idiomas por serem a mesma palavra (não esquecimento).
  const SAME: Record<string, string[]> = {
    es: ["common.lead", "common.stage", "common.value", "common.company", "formSubmission.form", "groupPostPending.groups", "common.contact", "common.reason", "common.viewLead", "aiSpendAlert.spend", "channelSessionLost.title", "channelSessionLost.channel", "taskDueSoon.hours", "taskDueSoon.minutes", "handoffRequested.preheader", "handoffRequested.subject", "billing.subject", "dailyDigest.title"],
    en: ["common.lead", "billing.subject", "taskDueSoon.minutes", "dailyDigest.title"],
  };

  test.each(["es", "en"] as const)("%s: nenhuma frase igual à do português (fora a lista de palavras iguais)", (locale) => {
    const ptLeaves = new Map(leaves(EMAIL_DICTIONARIES["pt-BR"]));
    const same = leaves(EMAIL_DICTIONARIES[locale])
      .filter(([path, value]) => !SAME[locale].includes(path) && String(value) === String(ptLeaves.get(path)))
      .map(([path]) => path);
    expect(same).toEqual([]);
  });

  test("todo idioma de UI_LOCALES tem dicionário de e-mail", () => {
    for (const l of UI_LOCALES) expect(EMAIL_DICTIONARIES[l]).toBeDefined();
  });
});

describe("datas e horas no idioma", () => {
  const pick = (name: string, locale: UiLocale) => new Map(renderAllEmailSamples(locale)).get(name)!.html;

  test("resumo diário e tarefas: pt/es DD/MM/AAAA, en mês por extenso curto", () => {
    expect(pick("dailyDigest:0", "pt-BR")).toContain("11/11/2026");
    expect(pick("dailyDigest:0", "es")).toContain("11/11/2026");
    expect(pick("dailyDigest:0", "en")).toContain("Nov 11, 2026");
    expect(pick("dailyDigest:0", "en")).not.toContain("11/11/2026");
    expect(pick("taskOverdue", "en")).toContain("Nov 9, 2026");
    expect(pick("taskAssigned", "en")).toContain("Nov 9, 2026");
    expect(pick("taskOverdueSummary:all", "en")).toContain("Due: Nov 10, 2026");
    expect(pick("taskOverdueSummary:all", "es")).toContain("Vencimiento: 10/11/2026");
  });

  test("avisos de cobrança e gasto de IA: datas e mês no idioma, valores em reais iguais", () => {
    const en = pick("billingNotices:plan_charge_upcoming:card", "en");
    expect(en).toContain("Dec 14, 2026");
    expect(en).toContain("Jan 14, 2027: R$ 497,00");
    expect(en).toContain("R$ 497,00");
    expect(pick("aiSpendAlert:warn-warn", "en")).toContain("Nov 2026");
    expect(pick("aiSpendAlert:warn-warn", "es")).toContain("nov 2026");
    expect(pick("aiSpendAlert:warn-warn", "pt-BR")).toContain("2026-11");
  });

  test("publicação para aprovar: es/en reformatam o horário a partir do instante e do fuso; pt usa o texto pronto", () => {
    const base = { postName: "Promoção", scheduledFor: "13/11, 12:00", runAt: Date.UTC(2026, 10, 13, 15, 0), timezone: "America/Sao_Paulo", text: "Texto" };
    expect(buildTemplate("groupPostPending", base, "pt-BR").html).toContain("13/11, 12:00");
    expect(buildTemplate("groupPostPending", base).html).toContain("13/11, 12:00");
    expect(buildTemplate("groupPostPending", base, "es").html).toContain("13/11, 12:00");
    const en = buildTemplate("groupPostPending", base, "en");
    expect(en.html).toContain("Nov 13, 12:00 PM");
    expect(en.html).not.toContain("13/11");
    // Sem o instante (envio antigo já agendado): cai no texto pronto.
    expect(buildTemplate("groupPostPending", { ...base, runAt: undefined }, "en").html).toContain("13/11, 12:00");
    // Fuso inválido não derruba o e-mail.
    expect(() => buildTemplate("groupPostPending", { ...base, timezone: "Lugar/Nenhum" }, "en")).not.toThrow();
  });

  test("queda de canal: validade do ban no idioma, no fuso de São Paulo", () => {
    const d = { orgName: "Org", channelName: "Loja", state: "banned", expiresAt: Date.UTC(2026, 10, 14, 17, 30) };
    expect(buildTemplate("channelSessionLost", d, "en").html).toContain("Nov 14, 2026, 2:30 PM");
    expect(buildTemplate("channelSessionLost", d, "es").html).toMatch(/14\/11\/2026,? 14:30/);
    expect(buildTemplate("channelSessionLost", d).html).toContain("14/11/2026");
  });
});

describe("dado do usuário não é traduzido nem perde o escape", () => {
  test.each(["es", "en"] as const)("%s: nomes e notas entram como vieram, escapados", (locale) => {
    const r = buildTemplate("taskCommentMention", { authorName: "Ana <b>Souza</b>", taskTitle: "Enviar proposta", commentExcerpt: "Pode olhar até amanhã?", appUrl: "https://app.exemplo.test" }, locale);
    expect(r.html).toContain("Ana &lt;b&gt;Souza&lt;/b&gt;");
    expect(r.html).toContain("Enviar proposta");
    expect(r.html).toContain("Pode olhar até amanhã?");
    expect(r.html).not.toContain("<b>Souza</b>");
  });

  test("origem do pedido de ajuda desconhecida ou de protótipo cai no rótulo padrão", () => {
    for (const origin of ["constructor", "__proto__", "toString", "nada"]) {
      const r = buildTemplate("handoffRequested", { leadTitle: "Lead", origin, fromMemberName: "IA", leadUrl: "https://a.test/app/x" }, "en");
      expect(r.html).toContain("Request from a teammate");
    }
  });
});

describe("e-mail ao cliente final da organização continua em português", () => {
  test.each(UI_LOCALES)("formConfirmation com locale %s", (locale) => {
    const base = buildTemplate("formConfirmation", { formName: "Contato" });
    expect(buildTemplate("formConfirmation", { formName: "Contato" }, locale)).toEqual(base);
    expect(base.html).toContain('<html lang="pt-BR"');
    expect(base.subject).toBe("Confirmação: Contato");
  });
});

// ── Entrega: idioma de quem recebe ──

describe("entrega no idioma do destinatário", () => {
  let sent: Array<{ to: string; subject: string; html: string }>;
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(emailModule.resend, "sendEmail").mockImplementation((async (_ctx: unknown, args: { to: string; subject: string; html: string }) => {
      sent.push({ to: args.to, subject: args.subject, html: args.html });
      return "email-id";
    }) as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function seed(t: ReturnType<typeof convexTest>, locales: Array<UiLocale | undefined>) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const mkOrg = (slug: string) =>
        ctx.db.insert("organizations", { name: `Clínica ${slug}`, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now });
      const organizationId = await mkOrg("aurora-" + locales.join("-"));
      const members = [];
      for (const [i, uiLocale] of locales.entries()) {
        const userId = await ctx.db.insert("users", { email: `pessoa${i}@clinica-exemplo.com.br` });
        const memberId = await ctx.db.insert("teamMembers", {
          organizationId, userId, name: `Pessoa ${i}`, role: "admin", type: "human", status: "active",
          email: `pessoa${i}@clinica-exemplo.com.br`, ...(uiLocale ? { uiLocale } : {}), createdAt: now, updatedAt: now,
        });
        members.push({ userId, memberId });
      }
      return { organizationId, members };
    });
  }

  test("dispatchNotification: es, en e sem uiLocale (português)", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, members } = await seed(t, ["es", "en", undefined]);
    for (const m of members) {
      const ok = await t.mutation(internal.email.dispatchNotification, {
        organizationId, recipientMemberId: m.memberId, eventType: "leadAssigned",
        templateData: { leadTitle: "Marina Costa", assignedByName: "Bruno Lima", leadUrl: "https://app.exemplo.test/app/leads?lead=l1" },
      });
      expect(ok).toBe(true);
    }
    expect(sent.map((s) => s.subject)).toEqual(["Lead asignado: Marina Costa", "Lead assigned: Marina Costa", "Lead atribuído: Marina Costa"]);
    expect(sent[0].html).toContain('<html lang="es"');
    expect(sent[1].html).toContain('<html lang="en"');
    expect(sent[2].html).toContain('<html lang="pt-BR"');
  });

  test("dispatchNotification: o convite (membro novo, sem uiLocale) sai em português", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, members } = await seed(t, [undefined]);
    await t.mutation(internal.email.dispatchNotification, {
      organizationId, recipientMemberId: members[0].memberId, eventType: "invite",
      templateData: { memberName: "Ana", orgName: "Clínica", email: "ana@exemplo.test", tempPassword: "Abc123xyz", loginUrl: "https://app.exemplo.test/entrar" },
    });
    expect(sent[0].subject).toBe("Você foi convidado para Clínica");
  });

  test("reset de senha: idioma da conta existente; sem conta ou sem escolha, português", async () => {
    const t = convexTest(schema, modules);
    const { members } = await seed(t, ["en", undefined]);
    await t.run(async (ctx) => {
      for (const [i, m] of members.entries()) {
        await ctx.db.insert("authAccounts", { userId: m.userId, provider: "password", providerAccountId: `pessoa${i}@clinica-exemplo.com.br`, secret: "x" });
      }
    });
    for (const email of ["pessoa0@clinica-exemplo.com.br", "Pessoa1@Clinica-Exemplo.com.br", "ninguem@clinica-exemplo.com.br"]) {
      await t.mutation(internal.authEmails.sendPasswordResetCode, { email, code: "48291537" });
    }
    expect(sent.map((s) => s.subject)).toEqual([
      buildPasswordResetTemplate({ code: "48291537", expiresMinutes: 15 }, "en").subject,
      buildPasswordResetTemplate({ code: "48291537", expiresMinutes: 15 }).subject,
      buildPasswordResetTemplate({ code: "48291537", expiresMinutes: 15 }).subject,
    ]);
    expect(sent[0].subject).toBe("Code to reset your password");
    expect(sent[1].subject).toBe("Código para redefinir sua senha");
  });

  test("adicionado a outra organização: vínculo novo sem uiLocale herda o de outro vínculo da pessoa", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const mkOrg = (slug: string) =>
        ctx.db.insert("organizations", { name: `Org ${slug}`, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now });
      const orgA = await mkOrg("a-herda");
      const orgB = await mkOrg("b-herda");
      const userId = await ctx.db.insert("users", { email: "ana@clinica-exemplo.com.br" });
      const base = { userId, name: "Ana", role: "agent" as const, type: "human" as const, status: "active" as const, email: "ana@clinica-exemplo.com.br", createdAt: now, updatedAt: now };
      await ctx.db.insert("teamMembers", { ...base, organizationId: orgA, uiLocale: "es" });
      const novo = await ctx.db.insert("teamMembers", { ...base, organizationId: orgB });
      // Outra pessoa, sem escolha: nunca herda de ninguém.
      const otherUser = await ctx.db.insert("users", { email: "bia@clinica-exemplo.com.br" });
      const outro = await ctx.db.insert("teamMembers", { ...base, userId: otherUser, name: "Bia", email: "bia@clinica-exemplo.com.br", organizationId: orgB });
      return { orgB, novo, outro };
    });
    await t.mutation(internal.authEmails.sendAddedToOrgEmail, { organizationId: ids.orgB, teamMemberId: ids.novo });
    await t.mutation(internal.authEmails.sendAddedToOrgEmail, { organizationId: ids.orgB, teamMemberId: ids.outro });
    expect(sent[0].subject).toBe("Te agregaron a la organización Org b-herda en HNBCRM");
    expect(sent[1].subject).toBe("Você foi adicionado(a) à organização Org b-herda no HNBCRM");
  });

  test("vínculo removido não empresta o idioma: vale o de um vínculo ativo, senão português", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const mkOrg = (slug: string) =>
        ctx.db.insert("organizations", { name: `Org ${slug}`, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now });
      const orgA = await mkOrg("a-saiu");
      const orgB = await mkOrg("b-saiu");
      const userId = await ctx.db.insert("users", { email: "caio@clinica-exemplo.com.br" });
      const base = { userId, name: "Caio", role: "agent" as const, type: "human" as const, status: "active" as const, email: "caio@clinica-exemplo.com.br", createdAt: now, updatedAt: now };
      await ctx.db.insert("teamMembers", { ...base, organizationId: orgA, uiLocale: "en", removedAt: now });
      const novo = await ctx.db.insert("teamMembers", { ...base, organizationId: orgB });
      return { orgB, novo };
    });
    await t.mutation(internal.authEmails.sendAddedToOrgEmail, { organizationId: ids.orgB, teamMemberId: ids.novo });
    expect(sent[0].subject).toBe("Você foi adicionado(a) à organização Org b-saiu no HNBCRM");
  });
});
