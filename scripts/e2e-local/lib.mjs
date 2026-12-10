// Biblioteca do runner E2E local. Sem dependencias. Toda chamada ao Convex passa por scripts/e2e-local/cx.sh
// (que recusa qualquer alvo que nao seja o backend local). Ver README.md.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "../..");
export const CX = path.join(here, "cx.sh");
export const BACKEND_LOG = path.join(ROOT, "temp/e2e-local/backend.log");

/** Erros que o `convex-test` NAO mostra: so o runtime real valida `returns`, args e a regra de 1 paginacao. */
export const RUNTIME_ONLY_PATTERNS = [
  /ReturnsValidationError/i,
  /ArgumentValidationError/i,
  /Validator error/i,
  /multiple paginated queries/i,
  /paginat\w* .*once per/i,
  /Too many (reads|writes|bytes)/i,
  /Function execution took too long/i,
  /exceeded .*limit/i,
];

const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");

export function cx(args, opts = {}) {
  const r = spawnSync(CX, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000 });
  return { code: r.status ?? 1, stdout: strip(r.stdout ?? ""), stderr: strip(r.stderr ?? "") };
}

function parseOut(stdout) {
  const text = stdout.trim();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    const i = text.search(/^[{\["0-9-tfn]/m);
    return i >= 0 ? JSON.parse(text.slice(i)) : text;
  }
}

export const identityOf = (person) => JSON.stringify({ subject: `${person.userId}|s1`, issuer: "https://e2e.local" });

// Fuso fixo da org de teste: America/Sao_Paulo = UTC-3 (sem horario de verao desde 2019).
const TZ_OFFSET_H = 3;
export const localDateOf = (ms) => new Date(ms - TZ_OFFSET_H * 3600_000).toISOString().slice(0, 10);
/** UTC ms de `hour`:`min` locais, `days` dias depois de hoje (local). */
export function localAt(days, hour, min = 0, baseMs = Date.now()) {
  const d = new Date(baseMs - TZ_OFFSET_H * 3600_000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, hour + TZ_OFFSET_H, min);
}

export class Ctx {
  constructor(id) {
    this.id = id;
    this.runtimeErrors = []; // { fn, message } - achados que so o runtime real mostra
    this.notes = [];
    this.calls = 0;
  }
  note(msg) {
    this.notes.push(msg);
  }
  /** Chama query/mutation/action. `as` = pessoa {userId}. Devolve {ok, value, error}. Nunca lanca. */
  try(fn, args = {}, { as, internal = false } = {}) {
    const argv = ["run", fn, JSON.stringify(args)];
    if (as) argv.push("--identity", identityOf(as));
    this.calls++;
    const r = cx(argv);
    const err = r.code === 0 ? null : (r.stderr || r.stdout).trim();
    if (err) {
      for (const re of RUNTIME_ONLY_PATTERNS) {
        if (re.test(err)) {
          this.runtimeErrors.push({ fn, message: err.split("\n").slice(0, 6).join(" | ").slice(0, 600) });
          break;
        }
      }
      return { ok: false, error: err, value: undefined };
    }
    let value;
    try {
      value = parseOut(r.stdout);
    } catch (e) {
      return { ok: false, error: `saida nao-JSON: ${r.stdout.slice(0, 200)}`, value: undefined };
    }
    return { ok: true, value, error: null };
  }
  /** Varias chamadas EM PARALELO de verdade (processos simultaneos). `calls` = [{fn,args,as}]. Devolve [{ok,value,error}] na ordem. */
  async parallel(calls, timeoutMs = 120_000) {
    const one = ({ fn, args = {}, as }) =>
      new Promise((resolve) => {
        const argv = ["run", fn, JSON.stringify(args)];
        if (as) argv.push("--identity", identityOf(as));
        this.calls++;
        const child = spawn(CX, argv, { cwd: ROOT });
        let out = "", err = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("close", (code) => {
          clearTimeout(timer);
          out = strip(out); err = strip(err);
          if (code !== 0) {
            const e = (err || out).trim();
            if (RUNTIME_ONLY_PATTERNS.some((re) => re.test(e))) this.runtimeErrors.push({ fn, message: e.split("\n").slice(0, 6).join(" | ").slice(0, 600) });
            return resolve({ ok: false, error: e, value: undefined });
          }
          try { resolve({ ok: true, value: parseOut(out), error: null }); } catch { resolve({ ok: false, error: `saida nao-JSON: ${out.slice(0, 200)}`, value: undefined }); }
        });
      });
    return await Promise.all(calls.map(one));
  }
  /** Como `try`, mas lanca se falhar. */
  call(fn, args = {}, opts = {}) {
    const r = this.try(fn, args, opts);
    if (!r.ok) throw new Error(`${fn} falhou: ${r.error.split("\n").slice(0, 4).join(" | ").slice(0, 500)}`);
    return r.value;
  }
  /** Espera que a chamada seja RECUSADA (erro); `re` opcional casa com a mensagem. */
  refused(fn, args, opts, re) {
    const r = this.try(fn, args, opts);
    if (r.ok) throw new Error(`${fn} deveria ser recusada, mas passou: ${JSON.stringify(r.value).slice(0, 200)}`);
    if (re && !re.test(r.error)) throw new Error(`${fn} recusada com outra mensagem: ${r.error.slice(0, 300)}`);
    return r.error;
  }
  /** Org nova com membros, recursos e servico (internal e2eLocalSeed:seedOrg). */
  seed(name = `Clinica E2E ${this.id}`) {
    return this.call("e2eLocalSeed:seedOrg", { name });
  }
  /** Mundo da 2a leva (convex/e2eLocalWorld.ts): canal simulado + carteira + clientes Ana/Bia (+ IA). */
  world(opts = {}) {
    return this.call("e2eLocalWorld:seedWorld", { name: `Mundo E2E ${this.id} ${Math.random().toString(36).slice(2, 6)}`, ...opts });
  }
  tweak(args) {
    return this.call("e2eLocalWorld:tweak", args);
  }
  /** Avisos/lembretes/mensagens de agenda da org (conversas de Ana e Bia por padrao). */
  comms(w, convs = [w.ana.conversationId, w.bia.conversationId]) {
    return this.call("e2eLocalWorld:inspectComms", { organizationId: w.organizationId, conversationIds: convs });
  }
  /** Liga o aviso ao cliente pela "tela" (updateSettings como admin: grava o aceite). */
  enableNotices(w) {
    return this.call("schedulingConfig:updateSettings", { organizationId: w.organizationId, patch: { customerNotices: { enabled: true } } }, { as: w.admin });
  }
  /** Funcoes agendadas em `failed` (qualquer uma = alguma funcao lancou). */
  failedScheduled() {
    return this.call("e2eLocalSeed:schedulerStats", {}).filter((r) => r.state === "failed");
  }
  pendingScheduled(prefix = "") {
    return this.call("e2eLocalSeed:schedulerStats", {}).filter((r) => (r.state === "pending" || r.state === "inProgress") && r.name.startsWith(prefix)).reduce((n, r) => n + r.count, 0);
  }
  setEnv(name, value) {
    const r = cx(value === null ? ["env", "remove", name] : ["env", "set", name, value]);
    if (r.code !== 0 && value !== null) throw new Error(`env set ${name} falhou: ${r.stderr.slice(0, 200)}`);
  }
  expect(cond, msg) {
    if (!cond) throw new Error(`esperado: ${msg}`);
  }
  eq(actual, expected, msg) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`${msg}: esperado ${JSON.stringify(expected)}, veio ${JSON.stringify(actual)}`);
    }
  }
  sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
  /** Repete `fn` ate devolver verdadeiro (ou estourar). */
  waitFor(fn, { timeoutMs = 60_000, everyMs = 1500, what = "condicao" } = {}) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`tempo esgotado esperando ${what}`);
      this.sleep(everyMs);
    }
  }
}

/** Tamanho atual do log do backend (para ler so o trecho novo depois). */
export const logMark = () => (existsSync(BACKEND_LOG) ? statSync(BACKEND_LOG).size : 0);
export function logSince(mark) {
  if (!existsSync(BACKEND_LOG)) return "";
  return strip(readFileSync(BACKEND_LOG).subarray(mark).toString("utf8"));
}
/** Linhas do log do backend que indicam falha de funcao (nao e erro de regra de negocio devolvido ao cliente). */
export function suspiciousLog(text) {
  return text
    .split("\n")
    .filter((l) => /\bERROR\b|panic|Uncaught|sched-outcome-job|multiple paginated|ReturnsValidation/i.test(l))
    .map((l) => l.trim().slice(0, 400));
}
