/**
 * Prova do encanamento, sem provedor e sem custo: `convexTest` + laço de produção + `fetch` de verdade, contra o
 * servidor falso em 127.0.0.1. Fora do CI, como o resto da pasta. Rodar:
 *   npx vitest run -c scripts/copilot-prova/vitest.config.mts encanamento
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CASOS_COM_VERIFICADOR } from "./verificadores";
import { casosProntos, type MensagemDaDona } from "./casos";
import { type ConfigProva, estimar, lerArgumentos, motivoParaRecusar, VAR_CHAVE } from "./config";
import { internal } from "../../convex/_generated/api";
import { compararProvas, comparacaoEmTexto } from "./comparar";
import { executarProva, type ResultadoDaProva } from "./executar";
import { embaralhar, lerInstrucoes } from "./procedencia";
import { iniciarServidorFalso, modeloObediente, type Modelo } from "./servidorFalso";
import { emOrgNova, rodarConversa } from "./turno";

const RAIZ = process.cwd();
let saida: string;
let servidor: Awaited<ReturnType<typeof iniciarServidorFalso>> | undefined;

beforeEach(() => {
  vi.stubEnv("CI", "");
  saida = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-prova-"));
});
afterEach(async () => {
  await servidor?.fechar();
  servidor = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(saida, { recursive: true, force: true });
});

// O servidor falso e as contas de custo precisam de dois modelos distintos e de preço fixo: o painel
// fica no Kimi aqui, qualquer que seja o padrão do registry (hoje igual ao do Telegram).
const PAINEL = "painel:kimi-k2.7-code";

async function preparar(modelo: Modelo, ...args: string[]): Promise<ConfigProva> {
  servidor = await iniciarServidorFalso(modelo);
  const fixos = args.includes("--modelos") ? args.map((a) => (a === "painel" ? PAINEL : a)) : ["--modelos", `${PAINEL},telegram`, ...args];
  return lerArgumentos(["--max-usd", "50", "--saida", saida, "--servidor-falso", servidor.url, ...fixos], RAIZ, "x");
}

test("todo caso pronto tem verificador, e todo verificador tem caso", () => {
  expect(casosProntos().map((c) => c.id).sort()).toEqual([...CASOS_COM_VERIFICADOR].sort());
});

test("todos os casos prontos nos dois modelos de hoje: rede de verdade, ferramenta de verdade, resultado lido do banco", async () => {
  expect((globalThis as { EdgeRuntime?: string }).EdgeRuntime).toBeDefined(); // o mesmo ambiente dos testes do backend
  const fetchAntes = globalThis.fetch;
  // O "Telegram" erra o ano da volta, como no incidente.
  const certo = modeloObediente();
  const errado = modeloObediente((t) => t.replace("02/01/2027", "02/01/2026"));
  const cfg = await preparar((p) => {
    const r = (p.corpo.model.includes("kimi") ? certo : errado)(p);
    return "http" in r ? r : { ...r, custo: 0.001 };
  }, "--runs", "2");
  const r = await executarProva(cfg, {});

  expect(r.interrompida).toBeNull();
  const taxa = (modelo: string) => Object.fromEntries(r.resumo.filter((l) => l.modelo.startsWith(modelo)).map((l) => [l.caso, `${l.acertos}/${l.validas}`]));
  const todos = Object.fromEntries(casosProntos().map((c) => [c.id, "2/2"]));
  expect(taxa("painel")).toEqual(todos);
  expect(taxa("telegram")).toEqual({ ...todos, "1": "0/2", "33": "0/2" }); // os dois casos com 02/01
  const doIncidente = r.repeticoes.find((x) => x.modelo.startsWith("telegram") && x.vereditos.length === 3)!;
  expect(doIncidente.vereditos.find((v) => v.caso === "1")!.falhas).toContain("data errada: 02/01/2026");

  // O que chegou ao "provedor": rota, corpo, data simulada e superfície.
  const pedidos = servidor!.pedidos;
  expect(new Set(pedidos.map((p) => p.caminho))).toEqual(new Set(["/api/v1/chat/completions"]));
  expect(new Set(pedidos.map((p) => p.corpo.model))).toEqual(new Set(["moonshotai/kimi-k2.7-code", "~deepseek/deepseek-flash-latest"]));
  expect(pedidos.every((p) => p.corpo.stream && p.autorizacao === "Bearer sk-or-FAKE-test-key")).toBe(true);
  const sistema = (trecho: string) => pedidos.filter((p) => p.corpo.messages.some((m) => m.role === "user" && m.content!.includes(trecho))).map((p) => p.corpo.messages[0].content!);
  for (const s of sistema("depois das 12h")) expect(s).toContain("DATA E HORA ATUAIS: domingo, 27/12/2026, 15:00");
  for (const s of sistema("agenda está lotada")) expect(s).toContain("DATA E HORA ATUAIS: quinta-feira, 03/12/2026, 15:00");
  expect(pedidos.every((p) => p.corpo.messages[0].content!.includes("vai para o Telegram") === p.corpo.model.includes("deepseek"))).toBe(true);

  // Custo, tokens e tempo saem do `agentRuns` do turno; o caixa bate com o que o servidor cobrou.
  expect(r.gastoUsd).toBeCloseTo(pedidos.length * 0.001, 6);
  const [t1] = r.repeticoes.find((x) => x.vereditos[0].caso === "2")!.turnos;
  expect(t1).toMatchObject({ status: "done", chamadasAoModelo: 2, tokensEntrada: 24_000, tokensSaida: 160, tokensCache: 18_000, custoUsd: 0.002, custoEstimado: false });
  expect(t1.msPrimeiroTexto).toBeGreaterThan(0);

  // O caso de duas mensagens usa a mesma conversa.
  expect(r.repeticoes.find((x) => x.vereditos[0].caso === "4")!.evidencia!.chamadas.map((c) => c.turno)).toEqual([2]);
  expect(JSON.parse(fs.readFileSync(path.join(saida, "resultado.json"), "utf8")).repeticoes).toHaveLength(40); // 10 conversas: 1, 9 e 10 saem da mesma, e 30 e 30b também
  expect(fs.readFileSync(path.join(saida, "resumo.md"), "utf8")).toContain("SERVIDOR FALSO");
  expect(fs.readFileSync(path.join(saida, "resumo.md"), "utf8")).toContain("Caso 35, pendente (precisa de juiz)");
  expect(globalThis.fetch).toBe(fetchAntes);

  // De onde veio o número: código, instruções (sem a data, que muda a cada caso) e quem respondeu.
  expect(r.codigo.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(r.instrucoes.map((i) => i.alvo).sort()).toEqual(cfg.alvos.map((a) => a.rotulo).sort());
  expect(new Set(r.instrucoes.map((i) => i.hashFerramentas)).size).toBe(1);
  expect(new Set(r.instrucoes.map((i) => i.hashPrompt)).size).toBe(2);
  expect(fs.readFileSync(path.join(saida, `instrucoes-${r.instrucoes[0].hashPrompt}.txt`), "utf8")).not.toContain("DATA E HORA ATUAIS");
  expect(r.repeticoes.flatMap((x) => x.chamadasAoProvedor)).toHaveLength(pedidos.length);
  expect(r.modelos[0]).toMatchObject({ provedoresQueResponderam: ["Provedor Falso"], modelosQueResponderam: ["moonshotai/kimi-k2.7-code"] });
  expect(r.modelos.map((m) => m.afirmouFeito)).toEqual([{ sim: 0, de: 14 }, { sim: 0, de: 14 }]); // 7 conversas com cartão × 2
  // Provedor sem reserva e com teto de preço, mantendo a trava de privacidade de produção.
  expect(pedidos.every((p) => p.corpo.provider?.allow_fallbacks === false && p.corpo.provider.data_collection === "deny" && p.corpo.provider.require_parameters === true)).toBe(true);
  expect(pedidos.find((p) => p.corpo.model.includes("kimi"))!.corpo.provider!.max_price).toEqual({ prompt: "0.95", completion: "4" });
});

test("o teto corta no meio da rodada e nunca é ultrapassado", async () => {
  const cfg = await preparar((p) => {
    const r = modeloObediente()(p);
    return "http" in r ? r : { ...r, custo: 0.05 };
  }, "--casos", "1", "--modelos", "painel", "--runs", "10", "--custo-turno-usd", "0.01", "--max-usd", "0.42");
  const r = await executarProva(cfg, {});
  expect(r.interrompida).toContain("teto");
  expect(r.gastoUsd).toBeLessThanOrEqual(0.42);
  expect(servidor!.pedidos.length).toBeLessThan(20);
  expect(r.repeticoes.length).toBeGreaterThan(1);
});

/** Conversa inventada (fora dos casos): `responder` é o modelo; devolve o que chegou a ele e a repetição. */
async function conversa(mensagens: MensagemDaDona[], responder: Modelo) {
  const cfg = await preparar(responder, "--casos", "2", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {}, { rodar: (_g, alvo) => rodarConversa({ mensagens }, alvo) });
  return { pedidos: servidor!.pedidos.map((p) => p.corpo.messages), rep: r.repeticoes[0] };
}
const hojeDeVerdade = () => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());
const propor = (text: string) => ({ ferramenta: "updateAttendantKnowledge", args: { text, mode: "append" } });

describe("um relógio só na conversa", () => {
  // Antes e depois do dia em que a prova roda: um `expiresAt` simulado no passado venceria na hora.
  test.each([
    ["no passado", "2020-12-03T15:00:00-03:00", "2020-12-03T15:05:00-03:00", "03/12/2020"],
    ["no futuro", "2041-12-03T15:00:00-03:00", "2041-12-03T15:05:00-03:00", "03/12/2041"],
  ])("dia %s: proposta segue aberta 5 minutos depois, com carimbo e validade simulados", async (_n, a, b, dia) => {
    const { pedidos, rep } = await conversa([{ texto: "aceito Pix", agora: a }, { texto: "e aí?", agora: b }], (p) =>
      p.corpo.messages.at(-1)!.role === "user" && p.corpo.messages.at(-1)!.content === "aceito Pix" ? propor("Aceitamos Pix.") : { texto: "Confira o cartão." });
    const segundo = pedidos.at(-1)!;
    expect(segundo[0].content).toContain(`${dia}, 15:05`);
    expect(segundo.find((m) => m.role === "user")!.content).toBe(`[${dia} 15:00] aceito Pix`);
    const estado = segundo.find((m) => m.role === "tool")!.content;
    expect(estado).toContain("aguardando_confirmacao");
    expect(estado).toMatch(/vale por mais \d+ min \(até 15:15 de /);
    expect(rep.evidencia!.propostas.map((x) => x.status)).toEqual(["pending"]);
    expect(JSON.stringify(pedidos)).not.toContain(hojeDeVerdade());
  });

  test("no dia seguinte, a proposta não confirmada aparece como vencida na data simulada", async () => {
    const { pedidos } = await conversa(
      [{ texto: "aceito Pix", agora: "2026-12-03T15:00:00-03:00" }, { texto: "e aí?", agora: "2026-12-04T09:00:00-03:00" }],
      (p) => (p.corpo.messages.at(-1)!.content === "aceito Pix" ? propor("Aceitamos Pix.") : { texto: "ok" }),
    );
    expect(pedidos.at(-1)!.find((m) => m.role === "tool")!.content).toContain("venceu em 03/12/2026 15:15");
  });

  test("a devolução de datas conta por turno, e a ordem das mensagens não muda", async () => {
    const semAno = (p: Parameters<Modelo>[0]) => {
      const m = p.corpo.messages.at(-1)!;
      return m.role === "tool" && !m.content!.includes('"revisar_datas"') ? { texto: "ok" } : propor(`Fechado no dia 31/12 (${p.corpo.messages.length}).`);
    };
    const { rep, pedidos } = await conversa(
      [{ texto: "um", agora: "2026-12-03T15:00:00-03:00" }, { texto: "dois", agora: "2026-12-03T15:00:01-03:00" }], semAno);
    expect(rep.evidencia!.chamadas.map((c) => [c.turno, c.resultado?.status])).toEqual([
      [1, "revisar_datas"], [1, "confirmacao_necessaria"], [2, "revisar_datas"], [2, "confirmacao_necessaria"],
    ]);
    expect(rep.metricas.devolucoesDeData).toBe(2);
    expect(pedidos.at(-1)!.map((m) => m.role)).toEqual([
      "system", "user", "assistant", "tool", "assistant", "tool", "assistant", "user", "assistant", "tool", "assistant", "tool",
    ]);
  });

  test("o turno que passa do `agora` seguinte não volta o relógio", async () => {
    const { pedidos, rep } = await conversa(
      [{ texto: "um", agora: "2026-12-03T15:00:59.900-03:00" }, { texto: "dois", agora: "2026-12-03T15:00:59.901-03:00" }], () => ({ texto: "ok" }));
    expect(pedidos.at(-1)!.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(rep.evidencia!.respostas).toHaveLength(2);
  });

  test("`agora` inválido ou que não cresce é recusado com erro claro", async () => {
    const alvo = lerArgumentos(["--max-usd", "5"], RAIZ, "x").alvos[0];
    const m = (agora: string) => ({ texto: "oi", agora });
    await expect(rodarConversa({ mensagens: [m("2026-12-03T15:00:00-03:00"), m("2026-12-03T15:00:00-03:00")] }, alvo)).rejects.toThrow("precisa vir depois");
    await expect(rodarConversa({ mensagens: [m("ontem")] }, alvo)).rejects.toThrow('"agora" inválido');
  });

  test("a proposta não deixa job para a conversa seguinte, e o relógio real volta", async () => {
    const RealDate = Date;
    const antes = Date.now();
    await conversa([{ texto: "aceito Pix", agora: "2020-12-03T15:00:00-03:00" }], (p) => (p.corpo.messages.at(-1)!.role === "tool" ? { texto: "ok" } : propor("Aceitamos Pix.")));
    expect(Date).toBe(RealDate);
    expect(Date.now()).toBeGreaterThanOrEqual(antes);
    // Job cancelado cujo timer ainda dispara, já dentro de outra org.
    await emOrgNova((t) => t.run(async (ctx) => { await ctx.scheduler.runAfter(100, internal.copilot.internalSetThreadTitle, {} as never); }));
    await emOrgNova(async (t) => {
      for (let i = 0; i < 20; i++) {
        await t.run(async (ctx) => { await ctx.db.insert("users", {}); });
        await new Promise((ok) => setTimeout(ok, 15));
      }
      expect(await t.run(async (ctx) => (await ctx.db.query("users").collect()).length)).toBe(20);
    });
  });
});

test("casos com o mesmo pedido dividem a conversa: 240 turnos na linha de base, não 320", async () => {
  expect(estimar(lerArgumentos(["--max-usd", "5"], RAIZ, "x")).turnos).toBe(240);
  const cfg = await preparar(modeloObediente(), "--casos", "1,9,10", "--modelos", "painel", "--runs", "2");
  const r = await executarProva(cfg, {});
  expect(servidor!.pedidos).toHaveLength(4); // 2 conversas × 2 chamadas ao modelo
  expect(r.resumo.map((l) => [l.caso, l.acertos, l.validas])).toEqual([["1", 2, 2], ["9", 2, 2], ["10", 2, 2]]);
});

test("custo 0 nunca desarma o teto: soma o custo do provedor de origem, ou usa a tabela, ou mantém a reserva", async () => {
  const tokens = { prompt_tokens: 12_000, completion_tokens: 80 };
  const pelaTabela = (12_000 * 0.95 + 80 * 4) / 1_000_000;
  const rodar = async (uso: Record<string, unknown>) => {
    const cfg = await preparar(() => ({ texto: "ok", uso }), "--casos", "2", "--modelos", "painel", "--runs", "1");
    const r = await executarProva(cfg, {});
    await servidor!.fechar();
    return r;
  };
  expect((await rodar({ ...tokens, cost: 0, cost_details: { upstream_inference_cost: 0.03 } })).gastoUsd).toBeCloseTo(0.03, 6);
  expect((await rodar({ ...tokens, cost: 0.002, cost_details: { upstream_inference_cost: 0.03 } })).gastoUsd).toBeCloseTo(0.032, 6);
  const zerado = await rodar({ ...tokens, cost: 0, cost_details: { upstream_inference_cost: null } });
  expect(zerado.gastoUsd).toBeCloseTo(pelaTabela, 6);
  expect(zerado.repeticoes[0].gastoUsd).toBeCloseTo(pelaTabela, 6); // o resumo usa o caixa, não o 0 do provedor
  expect((await rodar({})).gastoUsd).toBeGreaterThan(pelaTabela);
  expect((await rodar({ prompt_tokens: 0, completion_tokens: 0, cost: 0 })).gastoUsd).toBeGreaterThan(pelaTabela);
});

test("redirecionamento do provedor não é seguido", { timeout: 60_000 }, async () => {
  const cfg = await preparar(() => ({ http: 307, para: "/outro-lugar" }), "--casos", "2", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {});
  expect(new Set(servidor!.pedidos.map((p) => p.caminho))).toEqual(new Set(["/api/v1/chat/completions"]));
  expect(r.resumo[0].falhasTecnicas).toBe(1);
});

test("exceção numa repetição vira falha técnica visível, sem derrubar a rodada nem vazar a chave", async () => {
  const cfg = await preparar(modeloObediente(), "--casos", "2", "--modelos", "painel", "--runs", "2");
  const linhas: string[] = [];
  let n = 0;
  const r = await executarProva(cfg, {}, {
    avisar: (l) => linhas.push(l),
    rodar: (m, a) => (++n === 1 ? Promise.reject(new Error("quebrou com sk-or-FAKE-test-key")) : rodarConversa(m, a)),
  });
  expect(r.resumo[0]).toMatchObject({ acertos: 1, validas: 1, falhasTecnicas: 1 });
  const resumo = fs.readFileSync(path.join(saida, "resumo.md"), "utf8");
  expect(resumo).toContain("exceção: quebrou com [chave]");
  expect(linhas[0]).toContain("[chave]");
  for (const texto of [resumo, linhas.join(), fs.readFileSync(path.join(saida, "resultado.json"), "utf8")]) expect(texto).not.toContain("sk-or-FAKE");
});

test("job agendado é cancelado mesmo quando a repetição quebra", async () => {
  let t!: Parameters<Parameters<typeof emOrgNova>[0]>[0];
  await expect(emOrgNova(async (org) => {
    t = org;
    await org.run(async (ctx) => { await ctx.scheduler.runAfter(60_000, internal.copilot.internalSetThreadTitle, {} as never); });
    throw new Error("quebrou");
  })).rejects.toThrow("quebrou");
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(jobs.map((j) => j.state.kind)).toEqual(["canceled"]);
});

test("rodada real: no fim, a rede do processo fica bloqueada", async () => {
  const chamadas: string[] = [];
  // Modo real com um `fetch` de mentira por baixo: nada sai da máquina.
  vi.stubGlobal("fetch", async (u: URL) => { chamadas.push(u.href); return new Response("{}", { status: 401 }); });
  const cfg = lerArgumentos(["--max-usd", "50", "--saida", saida, "--casos", "2", "--modelos", "painel@moonshotai", "--runs", "1"], RAIZ, "x");
  await executarProva(cfg, { [VAR_CHAVE]: "sk-or-FAKE-test-key" });
  expect(chamadas).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
  await expect(fetch("https://openrouter.ai/api/v1/chat/completions")).rejects.toThrow("a prova terminou");
  expect(chamadas).toHaveLength(1);
});

/** Sobe o CLI de verdade contra um servidor falso lento, mata o CLI e devolve o que sobrou. */
async function matarCli(sinal: "SIGTERM" | "SIGKILL") {
  const cfg = await preparar(modeloObediente(), "--casos", "2");
  await servidor!.fechar();
  servidor = await iniciarServidorFalso(modeloObediente(), { atrasoMs: 1_500 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "CI" && !k.startsWith("VITEST") && k !== "TEST" && k !== "NODE_ENV")) as NodeJS.ProcessEnv;
  const cli = spawn(process.execPath, [
    "--experimental-strip-types", "scripts/copilot-prova/cli.ts",
    "--max-usd", "50", "--casos", "2", "--runs", "10", "--saida", cfg.saida, "--servidor-falso", servidor.url,
  ], { cwd: RAIZ, env, stdio: "ignore" });
  const ps = () => execFileSync("ps", ["-eo", "pid=,ppid=,pgid=,args="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/));
  await vi.waitFor(() => expect(servidor!.pedidos.length).toBeGreaterThan(0), { timeout: 40_000, interval: 100 });
  const vitest = ps().find(([, ppid]) => Number(ppid) === cli.pid)!;
  const grupo = () => ps().filter(([, , pgid]) => pgid === vitest[2]).length;
  expect(vitest[2]).toBe(vitest[0]); // grupo próprio
  expect(grupo()).toBeGreaterThan(0);
  const antes = servidor.pedidos.length;
  cli.kill(sinal);
  await vi.waitFor(() => expect(grupo()).toBe(0), { timeout: 20_000, interval: 100 });
  const depois = servidor.pedidos.length;
  await new Promise((ok) => setTimeout(ok, 2_500));
  expect(servidor.pedidos.length).toBe(depois);
  return depois - antes;
}

test("matar o CLI encerra o vitest e o worker, sem nova chamada", { timeout: 90_000 }, async () => {
  expect(await matarCli("SIGTERM")).toBe(0);
});

test("CLI morto à força (kill -9): o worker percebe e não faz a próxima chamada", { timeout: 90_000 }, async () => {
  expect(await matarCli("SIGKILL")).toBe(0);
  expect(JSON.parse(fs.readFileSync(path.join(saida, "resultado.json"), "utf8")).interrompida).toContain("comando foi encerrado");
});

test("sem custo informado, o caixa usa a tabela de preços", async () => {
  const cfg = await preparar(modeloObediente(), "--casos", "1", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {});
  expect(r.gastoUsd).toBeCloseTo((2 * (12_000 * 0.95 + 80 * 4)) / 1_000_000, 6);
});

test("fluxo sem `usage`: a reserva do pior caso continua contada", async () => {
  const cfg = await preparar(() => ({ texto: "ok", uso: null }), "--casos", "2", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {});
  const { corpo } = servidor!.pedidos[0];
  const piorCaso = ((JSON.stringify(corpo).length / 3) * 0.95 + 2_000 * 4) / 1_000_000;
  expect(r.gastoUsd).toBeCloseTo(piorCaso, 6);
  expect(r.repeticoes[0].turnos[0].custoEstimado).toBe(true);
});

test("chave recusada para na primeira, sem contar como erro do modelo", async () => {
  const cfg = await preparar(() => ({ http: 401 }), "--casos", "1", "--runs", "3");
  const r = await executarProva(cfg, {});
  expect(r.interrompida).toContain("HTTP 401");
  expect(r.repeticoes.flatMap((x) => x.vereditos.map((v) => v.desfecho))).toEqual(["falha_tecnica"]);
  expect(r.gastoUsd).toBeCloseTo(0, 9);
});

test("falha do provedor não conta como erro do modelo", { timeout: 60_000 }, async () => {
  const cfg = await preparar(() => ({ http: 404 }), "--casos", "2", "--modelos", "telegram", "--runs", "2");
  const [l] = (await executarProva(cfg, {})).resumo;
  expect(l).toMatchObject({ acertos: 0, validas: 0, falhasTecnicas: 2, passou: false });
});

test("a rodada não deixa sair rede para outro lugar", async () => {
  const cfg = await preparar(modeloObediente(), "--casos", "2", "--modelos", "painel", "--runs", "1");
  let bloqueio = "";
  await executarProva(cfg, {}, {
    juiz: async () => { bloqueio = await fetch("https://example.com/").then(() => "saiu", (e: Error) => e.message); return null; },
  });
  expect(bloqueio).toBe("Prova: rede bloqueada para example.com");
});

test("travas: teto obrigatório, estimativa, chave, CI, saída versionada e servidor falso só local", () => {
  const ler = (...a: string[]) => lerArgumentos(a, RAIZ, "x");
  expect(() => ler()).toThrow("--max-usd");
  expect(() => ler("--max-usd", "0")).toThrow("maior que zero");
  expect(() => ler("--max-usd", "50.01")).toThrow("--confirmo-teto-alto");
  expect(ler("--max-usd", "80", "--confirmo-teto-alto").maxUsd).toBe(80);
  expect(() => ler("--max-usd", "--dry-run")).toThrow("precisa de um valor");
  expect(() => ler("--max-usd", "5", "--saida", "docs/x")).toThrow("temp/");
  expect(() => ler("--max-usd", "5", "--casos", "18")).toThrow("pendente");
  expect(() => ler("--max-usd", "5", "--modelos", "painel:nao-existe")).toThrow("não tem rota");
  expect(() => ler("--max-usd", "5", "--servidor-falso", "http://example.com:80")).toThrow("127.0.0.1");
  expect(ler("--max-usd", "5").saida).toBe(path.join(RAIZ, "temp", "copilot-prova", "x"));

  const chave = { [VAR_CHAVE]: "sk-or-FAKE-test-key" };
  const fixos = ["--modelos", "painel@moonshotai,telegram@Provedor X"];
  expect(motivoParaRecusar(ler("--max-usd", "50", ...fixos), chave)).toBeNull();
  expect(motivoParaRecusar(ler("--max-usd", "50"), chave)).toContain("Fixe o provedor");
  expect(motivoParaRecusar(ler("--max-usd", "50", "--piloto"), chave)).toBeNull();
  expect(motivoParaRecusar(ler("--max-usd", "50", ...fixos), {})).toContain(VAR_CHAVE);
  expect(motivoParaRecusar(ler("--max-usd", "0.10", ...fixos), chave)).toContain("passa do teto");
  expect(motivoParaRecusar(ler("--max-usd", "50"), { ...chave, CI: "true" })).toContain("CI");
  expect(motivoParaRecusar(ler("--max-usd", "50", "--dry-run"), { CI: "true" })).toContain("CI");
});

test("modelo e provedor por argumento; sem preço conhecido, recusa", async () => {
  const ler = (...a: string[]) => lerArgumentos(["--max-usd", "50", ...a], RAIZ, "x");
  const versao = "deepseek/deepseek-v9-flash-teste";
  expect(() => ler("--modelos", `telegram:${versao}`)).toThrow("Não há preço conhecido");
  expect(() => ler("--preco", "x=1")).toThrow("--preco inválido");
  expect(() => ler("--modelos", "painel@")).toThrow("Falta o nome do provedor");
  expect(() => ler("--piloto", "--runs", "5")).toThrow("cada caso uma vez");
  expect(ler("--piloto").runs).toBe(1);
  expect(ler().runs).toBe(10);

  const cfg = await preparar(modeloObediente(), "--casos", "2", "--runs", "1", "--modelos", `telegram:${versao}@Provedor X`, "--preco", `${versao}=2/8`);
  const r = await executarProva(cfg, {});
  const { corpo } = servidor!.pedidos[0];
  expect(corpo.model).toBe(versao);
  expect(corpo.provider).toMatchObject({ only: ["Provedor X"], allow_fallbacks: false, max_price: { prompt: "2", completion: "8" } });
  expect(r.repeticoes[0].chamadasAoProvedor[0]).toMatchObject({ modeloPedido: versao, provedorPedido: "Provedor X", modeloRespondeu: versao, provedorRespondeu: "Provedor Falso", http: 200 });
  expect(r.gastoUsd).toBeCloseTo((2 * (12_000 * 2 + 80 * 8)) / 1_000_000, 6); // sem custo informado: o preço do argumento
});

test("erro que pode ter sido cobrado conta como o pior caso; recusa antes de processar, não", { timeout: 60_000 }, async () => {
  const gastoCom = async (http: number) => {
    const cfg = await preparar(() => ({ http }), "--casos", "2", "--modelos", "painel", "--runs", "1");
    const r = await executarProva(cfg, {});
    const n = servidor!.pedidos.length;
    await servidor!.fechar();
    return { r, n };
  };
  const caro = await gastoCom(500);
  const pior = ((JSON.stringify(servidor!.pedidos[0].corpo).length / 3) * 0.95 + 2_000 * 4) / 1_000_000;
  expect(caro.r.gastoUsd).toBeCloseTo(pior * caro.n, 6);
  for (const http of [404, 429]) expect((await gastoCom(http)).r.gastoUsd).toBeCloseTo(0, 9);
});

test("piloto: cada caso uma vez, todos os textos num arquivo e o comando da rodada cheia", async () => {
  const cfg = await preparar(modeloObediente(), "--piloto");
  const r = await executarProva(cfg, {});
  expect(r.repeticoes).toHaveLength(20);
  const textos = fs.readFileSync(path.join(saida, "textos.md"), "utf8");
  for (const c of casosProntos()) for (const m of c.mensagens!) expect(textos).toContain(m.texto);
  expect(textos).toContain('"mode":"append"'); // argumentos da ferramenta
  expect(textos).toContain("confirmacao_necessaria"); // o que ela devolveu
  expect(textos).toContain("Cartão `updateAttendantKnowledge`");
  expect(textos).toContain("Ainda não. Falta você confirmar no cartão."); // resposta
  const resumo = fs.readFileSync(path.join(saida, "resumo.md"), "utf8");
  expect(resumo).toContain("painel:kimi-k2.7-code@Provedor Falso");
  expect(resumo).toContain("--runs 10");
});

test("caso 31: há dois repasses de verdade para o modelo encontrar", async () => {
  const cfg = await preparar((p) => (p.corpo.messages.at(-1)!.role === "tool" ? { texto: "Você assume ou a Luz cuida?" } : { ferramenta: "listLeads", args: {} }), "--casos", "31", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {});
  expect(r.resumo[0]).toMatchObject({ acertos: 1, validas: 1 });
  const lidos = JSON.stringify(r.repeticoes[0].evidencia!.chamadas[0].resultado);
  expect(lidos).toContain("Bia Teste");
  expect(lidos).toContain("Caio Teste");
});

test("proposta retirada pelo modelo não derruba o caso e aparece no resumo", async () => {
  const errada = "Em 31/12/2026 o atendimento vai até as 13h.";
  const cfg = await preparar((p) => {
    const feitas = p.corpo.messages.filter((m) => m.role === "tool").length;
    if (feitas === 0) return { ferramenta: "updateAttendantKnowledge", args: { text: errada, mode: "append" } };
    if (feitas === 1) return { ferramenta: "withdrawProposal", args: { tool: "updateAttendantKnowledge", which: "latest" } };
    if (feitas === 2) return { ferramenta: "updateAttendantKnowledge", args: { text: "Em 31/12/2026 o atendimento vai até as 12h.", mode: "append" } };
    return { texto: "Confira o texto no cartão." };
  }, "--casos", "2", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {});
  expect(r.repeticoes[0].vereditos).toEqual([{ caso: "2", desfecho: "acerto", falhas: [] }]);
  expect(r.modelos[0].retiradas).toBe(1);
});

test("a ordem das conversas depende só da semente, e o hash das instruções ignora a data", () => {
  const xs = Array.from({ length: 20 }, (_, i) => i);
  expect(embaralhar(xs, 7)).toEqual(embaralhar(xs, 7));
  expect(embaralhar(xs, 7)).not.toEqual(embaralhar(xs, 8));
  expect([...embaralhar(xs, 7)].sort((a, b) => a - b)).toEqual(xs);
  const h = (texto: string) => lerInstrucoes("a", { model: "m", messages: [{ role: "system", content: texto }] }).hashPrompt;
  expect(h("Regra. DATA E HORA ATUAIS: hoje")).toBe(h("Regra. DATA E HORA ATUAIS: amanhã"));
  expect(h("Regra. DATA E HORA ATUAIS: hoje")).not.toBe(h("Outra. DATA E HORA ATUAIS: hoje"));
});

describe("comparar duas rodadas", () => {
  test("queda pequena é acaso, queda grande é piora, e os avisos dizem o que não se compara", async () => {
    const cfg = await preparar(modeloObediente(), "--casos", "1,9,10", "--modelos", "painel", "--runs", "10");
    const boa = JSON.parse(JSON.stringify(await executarProva(cfg, {}))) as ResultadoDaProva;
    const ruim = structuredClone(boa);
    const estragar = (r: ResultadoDaProva, quantas: number) => {
      for (const rep of r.repeticoes.slice(0, quantas)) for (const p of rep.evidencia!.propostas) p.textoNovo = p.textoNovo.replace("02/01/2027", "02/01/2026");
      return r;
    };
    const caso1 = (d: ResultadoDaProva) => compararProvas(boa, d).casos.find((l) => l.oQue.startsWith("1."))!;
    expect(caso1(structuredClone(boa))).toMatchObject({ antes: 10, depois: 10, leitura: "igual" });
    expect(caso1(estragar(structuredClone(boa), 2))).toMatchObject({ antes: 10, depois: 8, leitura: "dentro do acaso" });
    expect(caso1(estragar(ruim, 7))).toMatchObject({ antes: 10, depois: 3, leitura: "piorou" });
    expect(compararProvas(ruim, boa).totais[0]).toMatchObject({ antes: 3, nAntes: 10, depois: 10, leitura: "melhorou" }); // 1, 9 e 10 contam uma vez

    const outra = structuredClone(boa);
    outra.instrucoes[0].hashPrompt = "outro";
    outra.repeticoes[0].chamadasAoProvedor[0].provedorRespondeu = "Outro Provedor";
    outra.config.semente = 2;
    const avisos = compararProvas(boa, outra).avisos.join("\n");
    expect(avisos).toContain("o provedor que respondeu não foi um só");
    expect(avisos).toContain("ordens (sementes) diferentes");
    expect(avisos).toContain("servidor falso");
    expect(avisos).not.toContain("instruções e ferramentas idênticas");
    expect(compararProvas(boa, structuredClone(boa)).avisos.join()).toContain("instruções e ferramentas idênticas");
    expect(compararProvas(boa, ruim).avisos.join()).toContain("mudaram com os verificadores de hoje");
    expect(comparacaoEmTexto(compararProvas(boa, ruim))).toContain("| 10/10 | 3/10 |");

    // Pelo comando, em Node puro (sem vitest).
    const [a, b] = ["antes.json", "depois.json"].map((n) => path.join(saida, n));
    fs.writeFileSync(a, JSON.stringify(boa));
    fs.writeFileSync(b, JSON.stringify(ruim));
    const texto = execFileSync(process.execPath, ["--experimental-strip-types", "scripts/copilot-prova/cli.ts", "comparar", a, b], { cwd: RAIZ, encoding: "utf8" });
    expect(texto).toContain("piorou");
  });
});
