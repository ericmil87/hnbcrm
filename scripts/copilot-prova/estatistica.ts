/**
 * Quanto de uma diferença entre duas rodadas pode ser acaso. Puro e sem import: o teste roda no CI
 * (`convex/lib/copilotProvaChecks.test.ts`).
 */

export type Par = { antes: number; nAntes: number; depois: number; nDepois: number };

/** Abaixo disto a diferença não é tratada como acaso. */
export const P_LIMITE = 0.05;

/** ln(n!) por soma: as amostras são de dezenas. */
function lnFatorial(n: number): number {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}
const lnCombinacao = (n: number, k: number) => lnFatorial(n) - lnFatorial(k) - lnFatorial(n - k);

/** Com o total de acertos fixo, a chance de cada número de acertos caber ao "antes" se nada tivesse mudado. */
function distribuicao({ antes, nAntes, depois, nDepois }: Par): Map<number, number> {
  const acertos = antes + depois;
  const out = new Map<number, number>();
  for (let k = Math.max(0, acertos - nDepois); k <= Math.min(nAntes, acertos); k++) {
    out.set(k, Math.exp(lnCombinacao(nAntes, k) + lnCombinacao(nDepois, acertos - k) - lnCombinacao(nAntes + nDepois, acertos)));
  }
  return out;
}

/**
 * Teste exato bicaudal, somando várias conversas sem misturar as taxas de cada uma: a chance de uma diferença total tão
 * improvável quanto esta aparecer sem mudança nenhuma. Com um par só, é o teste exato de Fisher. Cada par precisa ser
 * uma conversa diferente; casos lidos na mesma conversa não são amostras independentes.
 */
export function comparaConversas(pares: Par[]): number {
  let total = new Map([[0, 1]]);
  let visto = 0;
  for (const par of pares) {
    if (par.nAntes === 0 || par.nDepois === 0) continue;
    visto += par.antes;
    const soma = new Map<number, number>();
    for (const [a, pa] of total) for (const [b, pb] of distribuicao(par)) soma.set(a + b, (soma.get(a + b) ?? 0) + pa * pb);
    total = soma;
  }
  const observado = total.get(visto)!;
  let p = 0;
  for (const q of total.values()) if (q <= observado * (1 + 1e-7)) p += q;
  return Math.min(1, p);
}

export const pDeFisher = (antes: number, nAntes: number, depois: number, nDepois: number) => comparaConversas([{ antes, nAntes, depois, nDepois }]);
