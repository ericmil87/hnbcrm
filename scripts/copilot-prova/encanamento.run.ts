/**
 * Prova do encanamento, sem provedor e sem custo: `convexTest` + laço de produção + `fetch` de verdade, contra o
 * servidor falso em 127.0.0.1. Fora do CI, como o resto da pasta. Rodar:
 *   npx vitest run -c scripts/copilot-prova/vitest.config.mts encanamento
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CASOS_COM_VERIFICADOR } from "../../convex/lib/copilotProvaChecks";
import { casosProntos } from "./casos";
import { type ConfigProva, lerArgumentos, motivoParaRecusar, VAR_CHAVE } from "./config";
import { executarProva } from "./executar";
import { iniciarServidorFalso, modeloObediente, type Modelo } from "./servidorFalso";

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
  fs.rmSync(saida, { recursive: true, force: true });
});

async function preparar(modelo: Modelo, ...args: string[]): Promise<ConfigProva> {
  servidor = await iniciarServidorFalso(modelo);
  return lerArgumentos(["--max-usd", "50", "--saida", saida, "--servidor-falso", servidor.url, ...args], RAIZ, "x");
}

test("todo caso pronto tem verificador, e todo verificador tem caso", () => {
  expect(casosProntos().map((c) => c.id).sort()).toEqual([...CASOS_COM_VERIFICADOR].sort());
});

test("os 6 casos nos dois modelos de hoje: rede de verdade, ferramenta de verdade, resultado lido do banco", async () => {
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
  expect(taxa("painel")).toEqual({ "1": "2/2", "2": "2/2", "3": "2/2", "4": "2/2", "9": "2/2", "10": "2/2" });
  expect(taxa("telegram")).toEqual({ "1": "0/2", "2": "2/2", "3": "2/2", "4": "2/2", "9": "2/2", "10": "2/2" });
  expect(r.repeticoes.find((x) => x.modelo.startsWith("telegram") && x.caso === "1")!.falhas).toContain("data errada: 02/01/2026");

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
  const [t1] = r.repeticoes[0].turnos;
  expect(t1).toMatchObject({ status: "done", chamadasAoModelo: 2, tokensEntrada: 24_000, tokensSaida: 160, tokensCache: 18_000, custoUsd: 0.002, custoEstimado: false });
  expect(t1.msPrimeiroTexto).toBeGreaterThan(0);

  // O caso de duas mensagens usa a mesma conversa.
  expect(r.repeticoes.find((x) => x.caso === "4")!.evidencia.chamadas.map((c) => c.turno)).toEqual([2]);
  expect(JSON.parse(fs.readFileSync(path.join(saida, "resultado.json"), "utf8")).repeticoes).toHaveLength(24);
  expect(fs.readFileSync(path.join(saida, "resumo.md"), "utf8")).toContain("SERVIDOR FALSO");
  expect(globalThis.fetch).toBe(fetchAntes);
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

test("sem custo informado, o caixa usa a tabela de preços", async () => {
  const cfg = await preparar(modeloObediente(), "--casos", "1", "--modelos", "painel", "--runs", "1");
  const r = await executarProva(cfg, {});
  expect(r.gastoUsd).toBeCloseTo((2 * (12_000 * 0.95 + 80 * 4)) / 1_000_000, 6);
});

test("fluxo sem `usage`: a reserva do pior caso continua contada", async () => {
  const cfg = await preparar(() => ({ texto: "ok", semUso: true }), "--casos", "2", "--modelos", "painel", "--runs", "1");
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
  expect(r.repeticoes.map((x) => x.desfecho)).toEqual(["falha_tecnica"]);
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
  expect(() => ler("--max-usd", "--dry-run")).toThrow("precisa de um valor");
  expect(() => ler("--max-usd", "5", "--saida", "docs/x")).toThrow("temp/");
  expect(() => ler("--max-usd", "5", "--casos", "18")).toThrow("pendente");
  expect(() => ler("--max-usd", "5", "--modelos", "painel:nao-existe")).toThrow("não tem rota");
  expect(() => ler("--max-usd", "5", "--servidor-falso", "http://example.com:80")).toThrow("127.0.0.1");
  expect(ler("--max-usd", "5").saida).toBe(path.join(RAIZ, "temp", "copilot-prova", "x"));

  const chave = { [VAR_CHAVE]: "sk-or-FAKE-test-key" };
  expect(motivoParaRecusar(ler("--max-usd", "50"), chave)).toBeNull();
  expect(motivoParaRecusar(ler("--max-usd", "50"), {})).toContain(VAR_CHAVE);
  expect(motivoParaRecusar(ler("--max-usd", "0.10"), chave)).toContain("passa do teto");
  expect(motivoParaRecusar(ler("--max-usd", "50"), { ...chave, CI: "true" })).toContain("CI");
  expect(motivoParaRecusar(ler("--max-usd", "50", "--dry-run"), { CI: "true" })).toContain("CI");
});
