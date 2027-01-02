/// <reference types="vite/client" />
/**
 * Gate do F2: escrita do copiloto com attribution "via copiloto" e confirmação
 * two-phase server-side para destrutivo — deleteLead NUNCA apaga direto, só
 * grava pendingAction; a exclusão real exige a mutation de confirmação (disparo
 * humano). RBAC do usuário enforçado no executor.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import schema from "./schema";
import { mayMentionDate } from "./copilot";
import { checkDatedText } from "./lib/datedTextCheck";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  return convexTest(schema, modules);
}

async function seedCopilotOrg(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Copiloto",
      slug: "org-copiloto",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId,
      name: "Admin",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const agentRoleId = await ctx.db.insert("teamMembers", {
      organizationId,
      name: "Vendedor",
      role: "agent", // leads: edit_own — SEM "full" (não pode excluir)
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Vendas",
      color: "#6366f1",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId,
      boardId,
      name: "Novo",
      color: "#6366f1",
      order: 0,
      isClosedWon: false,
      isClosedLost: false,
      createdAt: now,
      updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId,
      title: "Lead a excluir",
      boardId,
      stageId,
      value: 1000,
      currency: "BRL",
      priority: "medium",
      temperature: "warm",
      tags: [],
      customFields: {},
      conversationStatus: "new",
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, adminId, agentRoleId, boardId, stageId, leadId };
  });
}

describe("copiloto: escrita com attribution + two-phase destrutivo", () => {
  test("createLead executa e audita como humano via copiloto", async () => {
    const t = setup();
    const seed = await seedCopilotOrg(t);

    const result = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "createLead",
      argsJson: JSON.stringify({ title: "Novo negócio", value: 500 }),
      organizationId: seed.organizationId,
      memberId: seed.adminId,
    });
    expect(result.status).toBe("criado");

    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityType === "lead")
    );
    const created = audits.find((a) => a.action === "create");
    expect(created).toBeDefined();
    // Accountability: ator HUMANO, instrumento copiloto.
    expect(created!.actorType).toBe("human");
    expect(created!.actorId).toEqual(seed.adminId);
    expect(created!.metadata?.via).toBe("copilot");
  });

  test("deleteLead NÃO exclui: gera pendingAction com preview", async () => {
    const t = setup();
    const seed = await seedCopilotOrg(t);

    const result = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "deleteLead",
      argsJson: JSON.stringify({ leadId: seed.leadId }),
      organizationId: seed.organizationId,
      memberId: seed.adminId,
    });
    expect(result.status).toBe("confirmacao_necessaria");
    expect(result.preview).toContain("Lead a excluir");

    const { lead, pending } = await t.run(async (ctx) => ({
      lead: await ctx.db.get(seed.leadId),
      pending: await ctx.db.query("pendingActions").collect(),
    }));
    expect(lead).not.toBeNull(); // o lead CONTINUA existindo
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      tool: "deleteLead",
      status: "pending",
      requestedBy: seed.adminId,
    });
  });

  test("RBAC: membro sem leads:full não consegue nem propor exclusão", async () => {
    const t = setup();
    const seed = await seedCopilotOrg(t);

    await expect(
      t.mutation(internal.copilot.internalRunCopilotWriteTool, {
        name: "deleteLead",
        argsJson: JSON.stringify({ leadId: seed.leadId }),
        organizationId: seed.organizationId,
        memberId: seed.agentRoleId, // role agent: leads edit_own, sem full
      })
    ).rejects.toThrow(/Permissão insuficiente/);
  });

  test("tool de escrita desconhecida ou de leitura no executor errado é recusada", async () => {
    const t = setup();
    const seed = await seedCopilotOrg(t);

    const unknown = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "internalGetBridgeCredentials", // denylist — jamais é tool
      argsJson: "{}",
      organizationId: seed.organizationId,
      memberId: seed.adminId,
    });
    expect(unknown.error).toMatch(/desconhecida/);

    const readInWrite = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "listLeads",
      argsJson: "{}",
      organizationId: seed.organizationId,
      memberId: seed.adminId,
    });
    expect(readInWrite.error).toMatch(/desconhecida/);
  });

  test("createBoard cria board + estágios (onboarding conversacional)", async () => {
    const t = setup();
    const seed = await seedCopilotOrg(t);

    const result = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "createBoard",
      argsJson: JSON.stringify({
        name: "Locação",
        stages: [
          { name: "Interessado" },
          { name: "Visita" },
          { name: "Fechado", isClosedWon: true },
          { name: "Perdido", isClosedLost: true },
        ],
      }),
      organizationId: seed.organizationId,
      memberId: seed.adminId,
    });
    expect(result.status).toBe("criado");
    expect(result.stageCount).toBe(4);

    const stages = await t.run(async (ctx) =>
      (
        await ctx.db.query("stages").collect()
      ).filter((s) => s.boardId === result.boardId)
    );
    expect(stages.map((s) => s.name)).toEqual(["Interessado", "Visita", "Fechado", "Perdido"]);
  });
});

describe("atalho da conferência de datas (createTask e createQuickReply)", () => {
  const NOW = Date.UTC(2026, 11, 28, 15);
  const check = (text: string) =>
    (["pt-BR", "es", "en"] as const).map((locale) => checkDatedText(text, { now: NOW, timezone: "America/Sao_Paulo", locale }));

  test.each([
    "Fechamos dia 31/12", "Voltamos em 02/01/2026", "2026-01-02", "Hoje não abrimos", "AMANHÃ fechamos", "Voltamos amanha\u0303", "Ontem mudou",
    "Anteontem", "Voltamos no primeiro de janeiro", "Primeiro de MARÇO", "Fechado no sábado", "terça que vem", "January 2, 2026", "2 de enero de 2026",
  ])("confere: %s", (text) => {
    expect(mayMentionDate(text)).toBe(true);
  });

  test.each(["Ligar para a Marta", "Mandar a proposta", "Oi! Como posso ajudar?", "Enviar contrato e pedir assinatura", "Call the customer", "Llamar al cliente"])(
    "pula, e a conferência também não acharia nada: %s",
    (text) => {
      expect(mayMentionDate(text)).toBe(false);
      for (const result of check(text)) expect(result).toEqual({ findings: [], lines: [] });
    }
  );

  // Paridade: uma frase (ou mais) por forma que `datedTextCheck.ts` reconhece. Forma nova lá ganha uma frase aqui.
  const PT = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const WEEKDAYS = [
    "domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado", "segunda-feira", "terça feira", "2ª feira", "dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb.",
    "lunes", "martes", "miércoles", "jueves", "viernes", "Sunday", "Monday", "Saturday",
  ];
  const RECOGNIZED = [
    // Só com letras: é aqui que o atalho pode errar.
    ...PT.map((m) => `Voltamos no primeiro de ${m}`),
    ...PT.map((m) => `VOLTAMOS NO PRIMEIRO DE ${m.toUpperCase()}`),
    "Voltamos no primeiro de janeiro do ano que vem", "Sábado, primeiro de maio", "Voltamos no primeiro de marc\u0327o", "Voltamos no **primeiro** de _janeiro_",
    "Hoje não abrimos", "Amanhã fechamos", "Amanha fechamos", "Voltamos amanha\u0303", "Ontem mudou", "Anteontem mudou", "Depois de amanhã voltamos", "DEPOIS DE AMANHÃ", "Fechado *hoje*",
    // Com algarismo.
    ...PT.flatMap((m) => [`Dia 2 de ${m}`, `Dia 2 de ${m} de 2027`, `Dia 2 ${m.slice(0, 3)} 2027`, `Dia 2/${m.slice(0, 3)}/2027`]),
    ...ES.map((m) => `Cerrado el 2 de ${m} de 2027`),
    ...EN.flatMap((m) => [`Closed on ${m} 2, 2027`, `Closed on 2 ${m.slice(0, 3)} 2027`]),
    ...WEEKDAYS.flatMap((d) => [`Aula ${d}, 25/06/2027`, `Aula 25/06/2027 (${d})`]),
    "1º de janeiro", "Fechado dia 31/12", "02/01/2027", "02-01-2027", "02.01.2027", "Dia 02/01/27", "2027-01-02", "31/12 de 2026", "De 24/12 a 02/01",
    "Aula no dia 31/02/2027",
  ];
  const seen = (text: string) => check(text).some((r) => r.findings.length > 0 || r.lines.length > 0);

  test("paridade: o que a conferência reconhece nunca é pulado pelo atalho", () => {
    // Uma frase que a conferência não reconhece não prova nada: sai da lista ou está escrita errado.
    expect(RECOGNIZED.filter((text) => !seen(text))).toEqual([]);
    expect(RECOGNIZED.filter((text) => !mayMentionDate(text))).toEqual([]);
  });

  test("dia da semana sozinho e dia sem mês não são data para a conferência: o atalho não perde nada", () => {
    for (const text of [...WEEKDAYS.map((d) => `Aula ${d} que vem`), "Voltamos dia 5", "Vence dia 1º", "Fechado em jan", "Fechado em enero"]) {
      expect(seen(text), text).toBe(false);
    }
  });

  test("texto sem data grava como antes; com data, o aviso continua", async () => {
    const t = setup();
    vi.setSystemTime(NOW);
    const seed = await seedCopilotOrg(t);
    const run = (name: string, args: Record<string, unknown>) =>
      t.mutation(internal.copilot.internalRunCopilotWriteTool, { name, argsJson: JSON.stringify(args), organizationId: seed.organizationId, memberId: seed.adminId });
    expect(await run("createTask", { title: "Ligar para a Marta" })).toEqual({ status: "criada", taskId: expect.any(String), type: "task" });
    expect(await run("createQuickReply", { shortcut: "oi", content: "Oi! Como posso ajudar?" })).toEqual({ status: "criada", quickReplyId: expect.any(String) });
    expect((await run("createQuickReply", { shortcut: "feriado", content: "Voltamos em 02/01/2026" })).avisosDeData).toHaveLength(1);
  });
});
