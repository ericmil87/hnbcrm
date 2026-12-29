/**
 * Contador de leituras para testes convex-test (que NÃO aplica os limites de
 * transação do Convex). Um proxy em `ctx.db` soma os documentos devolvidos
 * (`get`/`first`/`unique`/`take`/`collect`/`paginate`) e as chamadas
 * (`db.get` + cada consulta terminal ≈ faixas de índice lidas).
 *
 * Tetos reais por transação (docs Convex, limits): 32.000 documentos varridos,
 * 16 MiB lidos, 4.096 faixas de índice. (16.000 é o teto de documentos
 * ESCRITOS, não lidos.)
 *
 * Uso: `const stats = newReadStats(); await handler(countingCtx(ctx, stats), args);`
 */
export const CONVEX_LIMIT_DOCS_SCANNED = 32_000;
export const CONVEX_LIMIT_INDEX_RANGES = 4_096;

export interface ReadStats {
  docs: number;
  calls: number;
  docsByTable: Record<string, number>;
}

export function newReadStats(): ReadStats {
  return { docs: 0, calls: 0, docsByTable: {} };
}

export function countingCtx<C extends { db: any }>(ctx: C, stats: ReadStats): C {
  const add = (table: string, n: number) => {
    stats.calls++;
    stats.docs += n;
    stats.docsByTable[table] = (stats.docsByTable[table] ?? 0) + n;
  };
  const CHAIN = new Set(["withIndex", "withSearchIndex", "order", "filter", "fullTableScan"]);
  const wrapQuery = (q: any, table: string): any =>
    new Proxy(q, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== "function") return value;
        // `for await`: conta só o que foi consumido.
        if (prop === Symbol.asyncIterator) {
          return async function* () {
            stats.calls++;
            for await (const doc of target) {
              stats.docs++;
              stats.docsByTable[table] = (stats.docsByTable[table] ?? 0) + 1;
              yield doc;
            }
          };
        }
        if (CHAIN.has(prop as string)) return (...a: any[]) => wrapQuery(value.apply(target, a), table);
        if (prop === "first" || prop === "unique") {
          return async (...a: any[]) => {
            const r = await value.apply(target, a);
            add(table, r ? 1 : 0);
            return r;
          };
        }
        if (prop === "take" || prop === "collect") {
          return async (...a: any[]) => {
            const r = await value.apply(target, a);
            add(table, r.length);
            return r;
          };
        }
        if (prop === "paginate") {
          return async (...a: any[]) => {
            const r = await value.apply(target, a);
            add(table, r.page.length);
            return r;
          };
        }
        return value.bind(target);
      },
    });
  const db = new Proxy(ctx.db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "get") {
        return async (...a: any[]) => {
          const r = await value.apply(target, a);
          add("get", r ? 1 : 0);
          return r;
        };
      }
      if (prop === "query") return (table: string) => wrapQuery(value.call(target, table), table);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...ctx, db } as C;
}
