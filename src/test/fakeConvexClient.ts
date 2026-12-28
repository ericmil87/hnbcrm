import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";

export type FakeAnswers = (name: string, args: Record<string, unknown>) => unknown;

/**
 * Cliente do Convex de mentira para montar contêineres inteiros dentro de `<ConvexProvider>`, sem rede e
 * sem trocar `useQuery`. `answers` responde pelo nome da função ("team:getTeamSnapshot"); um `Error`
 * devolvido vira falha da leitura; `undefined` = carregando para sempre. `reads` = leituras pontuais;
 * `watches` = assinaturas abertas agora. `writes` = mutations chamadas; `onWrite`
 * responde a elas (um `Error` devolvido vira recusa; sem ele, todas dão `null`).
 */
export function fakeConvexClient(answers: FakeAnswers, onWrite: FakeAnswers = () => null) {
  const writes: { name: string; args: Record<string, unknown> }[] = [];
  const reads: { name: string; args: Record<string, unknown> }[] = [];
  const watches = new Map<string, number>();
  const cache = new Map<string, unknown>();
  const answer = (name: string, args: Record<string, unknown>) => {
    const key = `${name}:${JSON.stringify(args)}`;
    // O mesmo objeto a cada leitura: `useQuery` compara por identidade.
    if (!cache.has(key)) cache.set(key, answers(name, args));
    return cache.get(key);
  };
  const client = {
    watchQuery(query: FunctionReference<"query">, args: Record<string, unknown> = {}) {
      const name = getFunctionName(query);
      return {
        onUpdate() {
          watches.set(name, (watches.get(name) ?? 0) + 1);
          return () => watches.set(name, (watches.get(name) ?? 1) - 1);
        },
        localQueryResult() {
          const value = answer(name, args);
          if (value instanceof Error) throw value;
          return value;
        },
        journal: () => undefined,
      };
    },
    query(query: FunctionReference<"query">, args: Record<string, unknown> = {}) {
      const name = getFunctionName(query);
      reads.push({ name, args });
      const value = answers(name, args);
      if (value === undefined) return new Promise(() => {});
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    },
    mutation(mutation: FunctionReference<"mutation">, args: Record<string, unknown> = {}) {
      const name = getFunctionName(mutation);
      writes.push({ name, args });
      const value = onWrite(name, args);
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    },
    action: () => Promise.resolve(null),
  };
  return {
    client: client as unknown as ConvexReactClient,
    reads,
    writes,
    /** Nomes com assinatura aberta agora. */
    watching: () => [...watches].filter(([, n]) => n > 0).map(([name]) => name),
  };
}
