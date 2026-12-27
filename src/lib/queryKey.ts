import { getFunctionName, type FunctionReference } from "convex/server";

/** JSON com as chaves em ordem e sem `undefined`: argumentos iguais dão o mesmo texto. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Chave de cache de uma leitura: consulta + argumentos. */
export function queryKey(query: FunctionReference<"query">, args: unknown): string {
  return `${getFunctionName(query)}:${stableStringify(args)}`;
}
