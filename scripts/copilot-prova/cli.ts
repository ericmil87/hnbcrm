/** `npm run prova:copiloto -- --max-usd <dólares> [...]` ou `-- comparar <antes.json> <depois.json>`. Ver README.md. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASOS } from "./casos.ts";
import { comparacaoEmTexto, compararProvas } from "./comparar.ts";
import { type ConfigProva, ErroDeUso, estimar, lerArgumentos, motivoParaRecusar, VAR_CONFIG, VAR_PID } from "./config.ts";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function sair(mensagem: string): never {
  console.error(`prova:copiloto: ${mensagem}`);
  process.exit(1);
}

if (process.argv[2] === "comparar") {
  const arquivos = process.argv.slice(3);
  if (arquivos.length !== 2) sair("Uso: npm run prova:copiloto -- comparar <antes/resultado.json> <depois/resultado.json>");
  const ler = (arquivo: string) => {
    try {
      return JSON.parse(fs.readFileSync(path.resolve(raiz, arquivo), "utf8"));
    } catch (e) {
      return sair(`não consegui ler ${arquivo}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  console.log(comparacaoEmTexto(compararProvas(ler(arquivos[0]), ler(arquivos[1]))));
  process.exit(0);
}

let cfg: ConfigProva;
try {
  cfg = lerArgumentos(process.argv.slice(2), raiz, new Date().toISOString().replace(/[:.]/g, "-"));
} catch (e) {
  if (e instanceof ErroDeUso) sair(e.message);
  throw e;
}

const est = estimar(cfg);
console.log(`${cfg.piloto ? "PILOTO. " : ""}Casos: ${cfg.casos.join(", ")} | repetições: ${cfg.runs} | teto: US$ ${cfg.maxUsd.toFixed(2)}`);
for (const a of est.porAlvo) console.log(`  ${a.rotulo}: ${a.turnos} turnos, cerca de US$ ${a.usd.toFixed(2)}`);
console.log(`Total: ${est.turnos} turnos, cerca de US$ ${est.usd.toFixed(2)} (estimativa, sem contar cache)`);

const recusa = motivoParaRecusar(cfg, process.env);
if (recusa) sair(recusa);
if (cfg.dryRun) {
  console.log(`Pendentes (não rodam): ${CASOS.filter((c) => !c.mensagens).map((c) => c.id).join(", ")}`);
  console.log(est.usd > cfg.maxUsd ? "Com este teto a rodada seria RECUSADA: a estimativa passa dele." : "Nada foi chamado (--dry-run).");
  process.exit(0);
}

fs.mkdirSync(cfg.saida, { recursive: true });
console.log(`Resultado em ${cfg.saida}`);
const filho = spawn(
  process.execPath,
  [path.join(raiz, "node_modules/vitest/vitest.mjs"), "run", "-c", "scripts/copilot-prova/vitest.config.mts", "scripts/copilot-prova/prova.run.ts"],
  {
    cwd: raiz,
    detached: true, // grupo próprio: matar o grupo leva junto os workers do vitest
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, [VAR_CONFIG]: JSON.stringify(cfg), [VAR_PID]: String(process.pid) },
  },
);

// Acompanha o progresso gravado pela rodada.
const progresso = path.join(cfg.saida, "progresso.log");
let lido = 0;
const mostrar = () => {
  if (!fs.existsSync(progresso)) return;
  const novo = fs.readFileSync(progresso).subarray(lido);
  lido += novo.length;
  process.stdout.write(novo);
};
const relogio = setInterval(mostrar, 1_000);

// Um worker órfão seguiria pagando chamadas até o teto. Se o CLI morrer sem poder avisar (kill -9), o próprio worker
// percebe pelo pid antes da próxima chamada (`prova.run.ts`).
const matarGrupo = (sinal: NodeJS.Signals) => {
  try {
    if (filho.pid) process.kill(-filho.pid, sinal);
  } catch {
    // grupo já encerrado
  }
};
for (const sinal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sinal, () => {
    matarGrupo("SIGTERM");
    setTimeout(() => matarGrupo("SIGKILL"), 2_000);
  });
}
process.on("exit", () => matarGrupo("SIGKILL"));
filho.on("close", (codigo) => {
  clearInterval(relogio);
  mostrar();
  if (cfg.piloto) console.log(`\nPiloto: leia ${path.join(cfg.saida, "textos.md")} antes de pagar a rodada cheia.`);
  const resumo = path.join(cfg.saida, "resumo.md");
  if (fs.existsSync(resumo)) console.log(`\n${fs.readFileSync(resumo, "utf8")}`);
  process.exit(codigo ?? 1);
});
