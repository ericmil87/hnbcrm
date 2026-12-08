#!/usr/bin/env node
// Runner dos cenarios E2E da Agenda v2 contra o backend Convex LOCAL.
//   node scripts/e2e-local/run.mjs [--only A,B] [--list] [--include-skipped]
// Cada cenario e um arquivo em scripts/e2e-local/scenarios/*.mjs (ver README.md). Exit 1 se algum FAIL.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Ctx, logMark, logSince, suspiciousLog, cx } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const only = (() => {
  const i = argv.indexOf("--only");
  return i >= 0 ? new Set(argv[i + 1].split(",").map((s) => s.trim().toUpperCase())) : null;
})();

const dir = path.join(here, "scenarios");
const files = readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort();
const scenarios = [];
for (const f of files) scenarios.push((await import(pathToFileURL(path.join(dir, f)).href)).default);

if (flag("--list")) {
  for (const s of scenarios) console.log(`${s.id}  ${s.title}${s.skip ? `  [skip: ${s.skip}]` : ""}`);
  process.exit(0);
}

// Sanidade: o backend local responde e a funcao de seed foi empurrada.
const ping = cx(["run", "e2eLocalSeed:schedulerStats", "{}"]);
if (ping.code !== 0) {
  console.error("Backend local indisponivel ou funcoes nao empurradas. Rode scripts/e2e-local/up.sh.\n" + ping.stderr.slice(0, 600));
  process.exit(2);
}

const results = [];
for (const s of scenarios) {
  if (only && !only.has(s.id)) continue;
  if (s.skip && !(only && only.has(s.id)) && !flag("--include-skipped")) {
    results.push({ id: s.id, title: s.title, status: "SKIP", detail: s.skip, runtime: [], logs: [] });
    console.log(`SKIP  ${s.id}  ${s.title}\n      motivo: ${s.skip}`);
    continue;
  }
  const t = new Ctx(s.id);
  const mark = logMark();
  const started = Date.now();
  let status = "PASS";
  let detail = "";
  try {
    await s.run(t);
  } catch (e) {
    status = "FAIL";
    detail = String(e?.message ?? e);
  }
  const logs = suspiciousLog(logSince(mark));
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  results.push({ id: s.id, title: s.title, status, detail, runtime: t.runtimeErrors, logs, calls: t.calls, secs });
  console.log(`${status}  ${s.id}  ${s.title}  (${t.calls} chamadas, ${secs}s)`);
  if (detail) console.log(`      ${detail}`);
  for (const n of t.notes) console.log(`      nota: ${n}`);
  for (const r of t.runtimeErrors) console.log(`      ERRO DE RUNTIME em ${r.fn}: ${r.message}`);
  for (const l of logs.slice(0, 8)) console.log(`      log do backend: ${l}`);
}

const count = (st) => results.filter((r) => r.status === st).length;
const runtimeTotal = results.reduce((n, r) => n + r.runtime.length, 0);
console.log("\n=== Resumo ===");
console.log(`PASS ${count("PASS")}  FAIL ${count("FAIL")}  SKIP ${count("SKIP")}  | erros de runtime (so o backend real mostra): ${runtimeTotal}`);
process.exit(count("FAIL") > 0 ? 1 : 0);
