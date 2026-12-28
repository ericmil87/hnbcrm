/** Entrada do vitest para a rodada PAGA. Só roda pelo `cli.ts` (`npm run prova:copiloto`). */
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { type ConfigProva, VAR_CONFIG, VAR_PID } from "./config";
import { executarProva } from "./executar";

/** Sinal 0 só pergunta se o processo existe. Sem pid válido, trata como morto. */
function estaVivo(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("prova do Copiloto com modelo real", async () => {
  const bruto = process.env[VAR_CONFIG];
  if (!bruto) throw new Error("Rode por `npm run prova:copiloto -- --max-usd <dólares>`; este arquivo não roda sozinho.");
  const cfg = JSON.parse(bruto) as ConfigProva;
  // O reporter pode engolir o console; o CLI acompanha este arquivo.
  const progresso = path.join(cfg.saida, "progresso.log");
  fs.mkdirSync(cfg.saida, { recursive: true });
  fs.writeFileSync(progresso, "");
  const pid = Number(process.env[VAR_PID]);
  await executarProva(cfg, process.env, {
    avisar: (l) => fs.appendFileSync(progresso, `${l}\n`),
    vivo: () => estaVivo(pid),
  });
});
