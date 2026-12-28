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
 * (`for await`) e para no teto de quantidade ou de bytes; `getWithinBudget` lê por id, em blocos. `fixedShare` é a parte
 * que NÃO olha o de cima: o corte dela não depende do que mais a execução leu (a foto e a lista do mesmo número cortam
 * no mesmo documento); quem usa garante que a soma das partes fixas cabe no alvo.
 *
 * Mutations e ops (`lib/leadAssign.ts`, `opsTeamBackfill.ts`) usam o MESMO orçamento como verba de transação:
 * `readBudget({ docs, bytes })`, `budget.add(doc)` a cada documento lido e `budget.spent` antes do próximo. Uma estimativa
 * de tamanho só, a daqui.
 *
 * Margem: a leitura que estoura para depois de UM documento (até 1 MiB) ou, por id, de um bloco de `GET_CHUNK`; o
 * servidor pode ainda adiantar a busca de alguns documentos de cada faixa. Por isso o alvo é metade do limite.
 */
const MIB = 1024 * 1024;
/** Alvo por execução: metade do limite do Convex. */
export const READ_TARGET_BYTES = 8 * MIB;
export const mib = (n: number) => Math.round(n * MIB);
/**
 * A parte de uma leitura de até `cap` documentos do tamanho SUPOSTO `kib` (mais o documento a mais que prova o corte e
 * uma folga de 2%): conta com documento do tamanho suposto lê o mesmo que lia só com o teto de quantidade; o corte por
 * bytes só morde quando o documento é maior.
 */
export const sharedBytes = (cap: number, kib: number) => Math.ceil((cap + 1) * kib * 1024 * 1.02);
const GET_CHUNK = 25;

export type ReadBudget = {
  limit: number;
  /** Bytes estimados dos documentos lidos. */
  used: number;
  docs: number;
  /** Faixas de índice e leituras por id (o Convex aceita 4.096 por execução). */
  ranges: number;
  parent: ReadBudget | null;
  /** `false` na parte fixa (`fixedShare`): soma no de cima, mas só o teto dela a faz parar. */
  bound: boolean;
  /** Teto de documentos; só na verba de transação (`readBudget`). */
  maxDocs: number;
  /** Soma uma leitura feita por quem chama (a que não achou nada conta como leitura, com 0 byte). Pode ir solto: `rows.forEach(budget.add)`. */
  add: (doc: unknown) => void;
  /** Chegou no teto de bytes ou de documentos (o seu ou o de cima): não leia o próximo. */
  readonly spent: boolean;
};

function create(limit: number, maxDocs: number, parent: ReadBudget | null, bound = true): ReadBudget {
  const above = (): ReadBudget | null => (bound ? parent : null);
  const budget: ReadBudget = {
    limit,
    used: 0,
    docs: 0,
    ranges: 0,
    parent,
    bound,
    maxDocs,
    add: (doc) => add(budget, doc === null || doc === undefined ? 0 : estimateBytes(doc), 1, 0),
    get spent() {
      return budget.docs >= budget.maxDocs || budget.used >= budget.limit || (above()?.spent ?? false);
    },
  };
  return budget;
}

let watcher: ((budget: ReadBudget) => void) | null = null;
/** Só para teste: recebe cada orçamento de execução criado. `null` desliga. */
export function watchReadBudgets(fn: ((budget: ReadBudget) => void) | null): void {
  watcher = fn;
}

export function newReadBudget(limit: number = READ_TARGET_BYTES): ReadBudget {
  const budget = create(limit, Infinity, null);
  watcher?.(budget);
  return budget;
}

/** Verba de leitura de UMA transação (mutation ou op): para em `docs` documentos ou `bytes` estimados. */
export function readBudget(limits: { docs: number; bytes: number }): ReadBudget {
  return create(limits.bytes, limits.docs, null);
}

/** Uma parte do orçamento: para ao gastar `bytes` ou quando o de cima acabar. */
export function subBudget(parent: ReadBudget, bytes: number): ReadBudget {
  return create(Math.max(0, bytes), Infinity, parent);
}

/**
 * Parte FIXA: para ao gastar `bytes`, e só por isso; o gasto continua somando no de cima. Use quando duas consultas
 * têm de cortar no mesmo ponto lendo conjuntos diferentes de partes.
 */
export function fixedShare(parent: ReadBudget, bytes: number): ReadBudget {
  return create(Math.max(0, bytes), Infinity, parent, false);
}

const boundParent = (budget: ReadBudget): ReadBudget | null => (budget.bound ? budget.parent : null);

export function remainingBytes(budget: ReadBudget): number {
  const own = budget.limit - budget.used;
  const above = boundParent(budget);
  return Math.max(0, above ? Math.min(own, remainingBytes(above)) : own);
}

function add(budget: ReadBudget, bytes: number, docs: number, ranges: number): void {
  for (let b: ReadBudget | null = budget; b; b = b.parent) {
    b.used += bytes;
    b.docs += docs;
    b.ranges += ranges;
  }
}
const over = (budget: ReadBudget): boolean => {
  const above = boundParent(budget);
  return budget.used > budget.limit || (above !== null && over(above));
};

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
