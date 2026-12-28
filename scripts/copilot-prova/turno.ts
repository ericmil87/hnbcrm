/// <reference types="vite/client" />
/**
 * Uma repetição de um caso: org fictícia nova no `convexTest`, o MESMO laço de produção (`runCopilotTurn`, com as
 * sessões, rotas, prompt e executores de verdade) e a evidência lida do banco no fim.
 */
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { ActionCtx } from "../../convex/_generated/server";
import { readAgentTexts } from "../../convex/lib/agentProfileTexts";
import type { OrgProviderConfig } from "../../convex/lib/agentRoutes";
import { type ChamadaProva, type EvidenciaProva, textoAcrescentado } from "../../convex/lib/copilotProvaChecks";
import { buildSystemPrompt, type CopilotSession, resolveCopilotRoutes, runCopilotTurn } from "../../convex/lib/copilotTurn";
import schema from "../../convex/schema";
import type { MensagemDaDona } from "./casos";
import type { Alvo } from "./config";
import { comRelogio, instantes } from "./relogio";

const modules = import.meta.glob("../../convex/**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const CONHECIMENTO_INICIAL = [
  "O Estúdio Aurora atende com hora marcada.",
  "Sessão de 50 minutos: R$ 140.",
  "Pagamento por Pix ou cartão.",
].join("\n");

async function semear(t: T, agora: number) {
  return await t.run(async (ctx) => {
    const base = { createdAt: agora, updatedAt: agora };
    const settings = { timezone: "America/Sao_Paulo", currency: "BRL" };
    const userId = await ctx.db.insert("users", { email: "marta@example.com" });
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug: "estudio-aurora", settings, ...base });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Marta", email: "marta@example.com", role: "admin", type: "human", status: "active", ...base,
    });
    await ctx.db.patch(organizationId, {
      settings: { ...settings, aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: agora, acceptedBy: memberId } } },
    });
    const luzId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Luz", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "autopilot", language: "pt-BR", knowledge: CONHECIMENTO_INICIAL }, ...base,
    });
    return { organizationId, memberId, luzId };
  });
}

const lerConhecimento = (t: T, luzId: Id<"teamMembers">) =>
  t.run(async (ctx) => (await readAgentTexts(ctx, (await ctx.db.get(luzId))!)).knowledge ?? "");

/** O resultado da ferramenta fica gravado dentro do envelope `<crm_data>` (`lib/promptEnvelope.ts`). */
function abrirEnvelope(conteudo: string): Record<string, unknown> | null {
  const m = /-->\n([\s\S]*)\n<\/crm_data>\s*$/.exec(conteudo);
  return m ? objeto(m[1]) : null;
}
function objeto(json: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(json || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function colher(t: T, threadId: Id<"copilotThreads">, luzId: Id<"teamMembers">, conhecimentoAntes: string): Promise<EvidenciaProva> {
  const { mensagens, propostas } = await t.run(async (ctx) => ({
    mensagens: await ctx.db.query("copilotMessages").withIndex("by_thread_and_created", (q) => q.eq("threadId", threadId)).collect(),
    propostas: await ctx.db.query("pendingActions").collect(),
  }));
  const chamadas: ChamadaProva[] = [];
  const semResultado: ChamadaProva[] = [];
  const respostas: string[] = [];
  let turno = 0;
  for (const m of mensagens) {
    if (m.role === "user") turno += 1;
    if (m.role === "assistant" && m.content.trim()) respostas.push(m.content);
    for (const tc of m.toolCalls ?? []) {
      const c: ChamadaProva = { turno, nome: tc.name, args: objeto(tc.arguments), resultado: null };
      chamadas.push(c);
      semResultado.push(c);
    }
    // Os resultados são gravados na ordem das chamadas (o id do provedor pode se repetir entre rodadas).
    if (m.role === "tool") {
      const c = semResultado.shift();
      if (c) c.resultado = abrirEnvelope(m.content);
    }
  }
  return {
    chamadas,
    propostas: propostas.map((p) => {
      const final = (p.args.profilePatch as { knowledge?: unknown } | undefined)?.knowledge;
      const doModelo = chamadas.find((c) => c.resultado?.pendingActionId === p._id)?.args?.text;
      return typeof final === "string"
        ? { ferramenta: p.tool, status: p.status, textoFinal: final, textoNovo: textoAcrescentado(conhecimentoAntes, final) }
        : { ferramenta: p.tool, status: p.status, textoNovo: typeof doModelo === "string" ? doModelo : "" };
    }),
    respostas,
    conhecimentoAntes,
    conhecimentoDepois: await lerConhecimento(t, luzId),
  };
}

/** Job agendado que sobra de uma repetição dispararia dentro da seguinte (o `convexTest` é global). */
async function encerrarAgendados(t: T) {
  const cancelar = () => t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await cancelar();
  await t.finishInProgressScheduledFunctions();
  await cancelar(); // o que os jobs em andamento agendaram
}

/** Org nova para uma repetição; cancela o que ficou agendado mesmo quando `usar` lança. */
export async function emOrgNova<R>(usar: (t: T) => Promise<R>): Promise<R> {
  const t = convexTest(schema, modules);
  try {
    return await usar(t);
  } finally {
    await encerrarAgendados(t);
  }
}

export type ResultadoDoTurno = {
  status: string;
  erro?: string;
  ms: number;
  msPrimeiroTexto?: number;
  chamadasAoModelo: number;
  tokensEntrada: number;
  tokensSaida: number;
  tokensCache: number;
  /** O que o `agentRuns` gravou (pode ser 0 com chave própria de provedor); o gasto do teto está em `gastoUsd`. */
  custoUsd: number;
  custoEstimado: boolean;
};

export type Conversa = { evidencia: EvidenciaProva; turnos: ResultadoDoTurno[] };

export async function rodarConversa(mensagens: MensagemDaDona[], alvo: Alvo): Promise<Conversa> {
  const quando = instantes(mensagens);
  // O relógio cobre também o cancelamento dos jobs, no fim de `emOrgNova`.
  return await comRelogio(quando[0], (avancarPara) => emOrgNova((t) => conversar(t, mensagens, quando, avancarPara, alvo)));
}

async function conversar(t: T, mensagens: MensagemDaDona[], quando: number[], avancarPara: (instante: number) => void, alvo: Alvo): Promise<Conversa> {
  const { organizationId, memberId, luzId } = await semear(t, quando[0]);
  const conhecimentoAntes = await lerConhecimento(t, luzId);
  // `runCopilotTurn` só usa runQuery/runMutation do ctx; assim nenhuma função nova precisa existir no backend.
  const ctx = { runQuery: t.query, runMutation: t.mutation, runAction: t.action } as unknown as ActionCtx;

  const session: CopilotSession = await t.query(internal.copilot.internalResolveSessionForMember, { organizationId, memberId });
  const telegram = alvo.superficie === "telegram";
  const providerConfig: OrgProviderConfig = {
    mode: "platform",
    platformOrder: "openrouter-only",
    ...(telegram ? { products: { telegramCopilot: { model: alvo.modelo } } } : { models: { copilot: alvo.modelo } }),
  };
  const { routes, canonicalModel } = await resolveCopilotRoutes(ctx, organizationId, providerConfig, telegram ? "telegramCopilot" : "copilot");
  // Uma rota só: um modelo reserva respondendo no lugar estragaria a medição sem ninguém ver.
  if (routes.length !== 1 || routes[0].providerId !== "openrouter" || routes[0].canonicalModel !== alvo.modelo) {
    throw new Error(`Rota inesperada para ${alvo.rotulo}`);
  }

  const turnos: ResultadoDoTurno[] = [];
  let threadId: Id<"copilotThreads"> | undefined;
  for (const [i, m] of mensagens.entries()) {
    avancarPara(quando[i]);
    const inicio = performance.now();
    let msPrimeiroTexto: number | undefined;
    const r = await runCopilotTurn(ctx, {
      organizationId, session, routes, canonicalModel, threadId,
      text: m.texto,
      onDelta: () => { msPrimeiroTexto ??= Math.round(performance.now() - inicio); },
      ...(telegram
        ? { kind: "telegram_copilot" as const, systemPrompt: buildSystemPrompt(session, Date.now(), { variant: "telegram" }), assistantMode: "suggest" as const }
        : { kind: "copilot" as const }),
    });
    const ms = Math.round(performance.now() - inicio);
    threadId = r.threadId;
    const run = await t.run((c) => c.db.get(r.agentRunId!));
    turnos.push({
      status: r.status,
      ...(r.error ? { erro: r.error } : {}),
      ms,
      ...(msPrimeiroTexto !== undefined ? { msPrimeiroTexto } : {}),
      chamadasAoModelo: run?.requestCount ?? 0,
      tokensEntrada: run?.promptTokens ?? 0,
      tokensSaida: run?.completionTokens ?? 0,
      tokensCache: run?.cachedPromptTokens ?? 0,
      custoUsd: run?.costUsdEstimate ?? 0,
      custoEstimado: run?.costEstimated === true,
    });
    if (r.status !== "done") break;
  }
  return { evidencia: await colher(t, threadId!, luzId, conhecimentoAntes), turnos };
}
