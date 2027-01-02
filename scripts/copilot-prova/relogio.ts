/**
 * Relógio da conversa: troca `Date` por um que marca o "agora" do caso e segue andando. Tudo o que roda dentro
 * (prompt, `createdAt`, `_creationTime`, `turnStartedAt`, validade da proposta, jobs) lê o mesmo relógio, sem que o
 * backend precise saber de nada. `performance.now` e `setTimeout` seguem reais.
 */
import type { MensagemDaDona } from "./casos";

/** Os instantes de cada mensagem; recusa data inválida e conversa que não anda para a frente. */
export function instantes(mensagens: MensagemDaDona[]): number[] {
  if (mensagens.length === 0) throw new Error("A conversa precisa de ao menos uma mensagem");
  const ts = mensagens.map((m) => Date.parse(m.agora));
  ts.forEach((t, i) => {
    if (Number.isNaN(t)) throw new Error(`Mensagem ${i + 1}: "agora" inválido: ${mensagens[i].agora}`);
    if (i > 0 && t <= ts[i - 1]) throw new Error(`Mensagem ${i + 1}: "agora" (${mensagens[i].agora}) precisa vir depois do da mensagem anterior (${mensagens[i - 1].agora})`);
  });
  return ts;
}

/** `avancarPara` nunca volta: se o turno anterior passou do instante pedido, segue 1 ms à frente. */
export async function comRelogio<R>(inicio: number, usar: (avancarPara: (instante: number) => void) => Promise<R>): Promise<R> {
  const Real = globalThis.Date;
  let base = inicio;
  let marco = performance.now();
  const agora = () => Math.floor(base + performance.now() - marco);
  // Proxy, e não subclasse: `instanceof` e `Date` já criados continuam valendo.
  globalThis.Date = new Proxy(Real, {
    construct: (D, args) => (args.length === 0 ? new D(agora()) : (Reflect.construct(D, args) as Date)),
    apply: () => new Real(agora()).toString(),
    get: (D, k) => (k === "now" ? agora : Reflect.get(D, k)),
  });
  try {
    return await usar((instante) => {
      base = Math.max(instante, agora() + 1);
      marco = performance.now();
    });
  } finally {
    globalThis.Date = Real;
  }
}
