import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { SPLIT_BATCH, answerSplitBatch } from "./splitBatch";

export type FakeAnswers = (name: string, args: Record<string, unknown>) => unknown;

/**
 * Cliente do Convex de mentira para montar contêineres inteiros dentro de `<ConvexProvider>`, sem rede e
 * sem trocar `useQuery`. `answers` responde pelo nome da função ("team:getTeamSnapshot"); um `Error`
 * devolvido vira falha da leitura; `undefined` = carregando para sempre. `reads` = leituras pontuais;
 * `watches` = assinaturas abertas agora. `writes` = mutations chamadas; `onWrite`
 * responde a elas (um `Error` devolvido vira recusa; sem ele, todas dão `null`). `push` troca a resposta de uma
 * função e avisa quem a assina, como quando outra aba grava (chame dentro de `act`).
 */
export function fakeConvexClient(answers: FakeAnswers, onWrite: FakeAnswers = () => null) {
  const writes: { name: string; args: Record<string, unknown> }[] = [];
  const reads: { name: string; args: Record<string, unknown> }[] = [];
  const watches = new Map<string, number>();
  const cache = new Map<string, unknown>();
  const pushed = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const answer = (name: string, args: Record<string, unknown>) => {
    const key = `${name}:${JSON.stringify(args)}`;
    // O mesmo objeto a cada leitura: `useQuery` compara por identidade.
    if (!cache.has(key)) cache.set(key, pushed.has(name) ? pushed.get(name) : answers(name, args));
    return cache.get(key);
  };
  const client = {
    watchQuery(query: FunctionReference<"query">, args: Record<string, unknown> = {}) {
      const name = getFunctionName(query);
      return {
        onUpdate(listener: () => void) {
          watches.set(name, (watches.get(name) ?? 0) + 1);
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
            watches.set(name, (watches.get(name) ?? 1) - 1);
          };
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
      const one = (n: string, a: Record<string, unknown>) => {
        reads.push({ name: n, args: a });
        return answers(n, a);
      };
      // O lote de Relatórios vira as leituras de cada recorte: os testes contam recortes.
      const value = name === SPLIT_BATCH ? answerSplitBatch(args, one) : one(name, args);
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
    push(name: string, value: unknown) {
      pushed.set(name, value);
      for (const key of [...cache.keys()]) if (key.startsWith(`${name}:`)) cache.delete(key);
      for (const listener of [...listeners]) listener();
    },
    /** Nomes com assinatura aberta agora. */
    watching: () => [...watches].filter(([, n]) => n > 0).map(([name]) => name),
  };
}
