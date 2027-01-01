/** De que código, de que instruções e em que ordem saiu um número: sem isto, duas rodadas não se comparam. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { PedidoAoModelo } from "./gasto";

export type Codigo = { commit: string | null; /** Havia mudança sem commit: o commit sozinho não descreve o que rodou. */ sujo: boolean | null; arquivosMudados: string[] };

export function lerCodigo(raiz: string): Codigo {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: raiz, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    const commit = git("rev-parse", "HEAD").trim();
    const arquivosMudados = git("status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3));
    return { commit, sujo: arquivosMudados.length > 0, arquivosMudados };
  } catch {
    return { commit: null, sujo: null, arquivosMudados: [] };
  }
}

/** O que foi enviado ao modelo além da conversa. Mais de um por alvo = as instruções mudaram durante a rodada. */
export type Instrucoes = {
  alvo: string; hashPrompt: string; hashFerramentas: string;
  caracteresPrompt: number; caracteresFerramentas: number; temperatura: number | null; maxTokens: number | null;
};

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
/** O bloco de data e hora fecha o prompt e muda a cada caso: fica fora do hash. */
const INICIO_DA_DATA = "DATA E HORA ATUAIS:";

export function lerInstrucoes(alvo: string, pedido: PedidoAoModelo): Instrucoes & { prompt: string; ferramentas: string } {
  const sistema = String(pedido.messages.find((m) => m.role === "system")?.content ?? "");
  const corte = sistema.lastIndexOf(INICIO_DA_DATA);
  const prompt = (corte < 0 ? sistema : sistema.slice(0, corte)).trim();
  const ferramentas = JSON.stringify(pedido.tools ?? [], null, 2);
  return {
    alvo, hashPrompt: hash(prompt), hashFerramentas: hash(ferramentas), caracteresPrompt: prompt.length, caracteresFerramentas: JSON.stringify(pedido.tools ?? []).length,
    temperatura: pedido.temperature ?? null, maxTokens: pedido.max_tokens ?? null, prompt, ferramentas,
  };
}

/** Ordem repetível: a mesma semente embaralha igual em qualquer máquina (mulberry32 + Fisher-Yates). */
export function embaralhar<X>(xs: readonly X[], semente: number): X[] {
  let a = semente >>> 0;
  const sorteio = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(sorteio() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
