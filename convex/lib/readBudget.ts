/**
 * Orçamento de leitura por BYTES, para as consultas de Equipe, Relatórios e Painel.
 *
 * O Convex interrompe a função com ERRO ("Read too much data") acima de 16 MiB lidos; não corta. O `convex` 1.31.2 não
 * tem `ctx.meta.getTransactionMetrics()` nem `getConvexSize` (existem em versões mais novas), então o tamanho é ESTIMADO
 * aqui, documento a documento (`estimateBytes`), e a leitura para sozinha ao chegar no alvo: quem chama devolve o que
 * coube e acende o `truncated` que a tela já mostra.
 *
 * Uso: um `newReadBudget()` por execução, passado a todos os carregadores. `subBudget` dá a uma leitura (ou a um grupo
 * delas) uma parte fixa do alvo; o gasto sobe para o orçamento da execução. `takeWithinBudget` lê um documento por vez
 * (`for await`) e para no teto de quantidade ou de bytes; `getWithinBudget` lê por id, em blocos.
 *
 * Margem: a leitura que estoura para depois de UM documento (até 1 MiB) ou, por id, de um bloco de `GET_CHUNK`; o
 * servidor pode ainda adiantar a busca de alguns documentos de cada faixa. Por isso o alvo é metade do limite.
 */
const MIB = 1024 * 1024;
/** Alvo por execução: metade do limite do Convex. */
export const READ_TARGET_BYTES = 8 * MIB;
export const mib = (n: number) => Math.round(n * MIB);
const GET_CHUNK = 25;

export type ReadBudget = {
  limit: number;
  /** Bytes estimados dos documentos lidos. */
  used: number;
  docs: number;
  /** Faixas de índice e leituras por id (o Convex aceita 4.096 por execução). */
  ranges: number;
  parent: ReadBudget | null;
};

let watcher: ((budget: ReadBudget) => void) | null = null;
/** Só para teste: recebe cada orçamento de execução criado. `null` desliga. */
export function watchReadBudgets(fn: ((budget: ReadBudget) => void) | null): void {
  watcher = fn;
}

export function newReadBudget(limit: number = READ_TARGET_BYTES): ReadBudget {
  const budget: ReadBudget = { limit, used: 0, docs: 0, ranges: 0, parent: null };
  watcher?.(budget);
  return budget;
}

/** Uma parte do orçamento: para ao gastar `bytes` ou quando o de cima acabar. */
export function subBudget(parent: ReadBudget, bytes: number): ReadBudget {
  return { limit: Math.max(0, bytes), used: 0, docs: 0, ranges: 0, parent };
}

export function remainingBytes(budget: ReadBudget): number {
  const own = budget.limit - budget.used;
  return Math.max(0, budget.parent ? Math.min(own, remainingBytes(budget.parent)) : own);
}

function add(budget: ReadBudget, bytes: number, docs: number, ranges: number): void {
  for (let b: ReadBudget | null = budget; b; b = b.parent) {
    b.used += bytes;
    b.docs += docs;
    b.ranges += ranges;
  }
}
const over = (budget: ReadBudget): boolean => budget.used > budget.limit || (budget.parent !== null && over(budget.parent));

function utf8Length(text: string): number {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) bytes += code > 0x7ff ? 2 : 1;
  }
  return bytes;
}

/**
 * Tamanho aproximado de um valor do Convex, em bytes: texto em UTF-8 mais 2, número 9, e cada campo o nome mais o valor.
 * Erra para mais em documento de muitos campos pequenos; é uma estimativa, não a conta do servidor.
 */
export function estimateBytes(value: unknown): number {
  if (value === null || value === undefined) return 1;
  switch (typeof value) {
    case "string":
      return utf8Length(value) + 2;
    case "number":
    case "bigint":
      return 9;
    case "boolean":
      return 1;
    case "object": {
      if (value instanceof ArrayBuffer) return value.byteLength + 2;
      if (Array.isArray(value)) {
        let bytes = 2;
        for (const item of value) bytes += estimateBytes(item);
        return bytes;
      }
      let bytes = 2;
      for (const key in value as Record<string, unknown>) {
        const field = (value as Record<string, unknown>)[key];
        if (field !== undefined) bytes += utf8Length(key) + 1 + estimateBytes(field);
      }
      return bytes;
    }
    default:
      return 1;
  }
}

/** Soma documentos lidos fora daqui (leitura pequena, de tamanho já limitado por quem chama). */
export function chargeDocs(budget: ReadBudget, docs: Iterable<unknown>, ranges = 1): void {
  let bytes = 0;
  let count = 0;
  for (const doc of docs) {
    bytes += estimateBytes(doc);
    count++;
  }
  add(budget, bytes, count, ranges);
}

/**
 * Até `cap` documentos da consulta, na ordem dela, parando quando o orçamento acaba. `truncated` = existe pelo menos
 * um documento além do que voltou (como `take(cap + 1)`), por quantidade ou por bytes. O documento que estoura é lido,
 * entra na soma e fica fora.
 */
export async function takeWithinBudget<T>(budget: ReadBudget, query: AsyncIterable<T>, cap: number): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  let truncated = false;
  add(budget, 0, 0, 1);
  for await (const doc of query) {
    add(budget, estimateBytes(doc), 1, 0);
    if (rows.length >= cap || over(budget)) {
      truncated = true;
      break;
    }
    rows.push(doc);
  }
  return { rows, truncated };
}

type GetDb = { get: (id: any) => Promise<any> };

/**
 * Documentos por id, na ordem pedida e sem repetir, em blocos. `done` = quantos ids (únicos) foram lidos;
 * `truncated` = o orçamento acabou antes do último.
 */
export async function getWithinBudget(
  budget: ReadBudget,
  db: GetDb,
  ids: readonly (string | null | undefined)[],
): Promise<{ docs: Map<string, any>; done: number; truncated: boolean }> {
  const unique = [...new Set(ids.filter((id): id is string => id != null))];
  const docs = new Map<string, any>();
  let done = 0;
  while (done < unique.length) {
    if (remainingBytes(budget) <= 0) return { docs, done, truncated: true };
    const chunk = unique.slice(done, done + GET_CHUNK);
    const found = await Promise.all(chunk.map((id) => db.get(id)));
    found.forEach((doc, i) => {
      if (doc) docs.set(chunk[i], doc);
    });
    chargeDocs(budget, found.filter(Boolean), chunk.length);
    done += chunk.length;
  }
  return { docs, done, truncated: false };
}
