// Importação do catálogo na tela: arquivo → itens válidos → lotes. Puro.
import { t } from "@lingui/core/macro";
import { tServer } from "@/i18n/serverText";
import { formatCount } from "./format";
import { itemLabel, type ItemLabels } from "./catalogItemLabel";
import { autoCodeBase, isNumberedAutoCode, CatalogValidationError, derivedCode, normalizeProduct } from "../../convex/lib/catalog";
import { rowToProduct, suggestCatalogMapping, type CatalogImportInput, type CatalogMapping, type EmptyCells, type ImportFieldDef } from "../../convex/lib/catalogImport";
import { emptyDiff, mergeDiffs, UPDATE_FIELDS, type ImportDiff, type UpdateField } from "../../convex/lib/catalogImportDiff";
import { parseCsv } from "../../convex/lib/csv";

export const IMPORT_BATCH = 100;
export const IMPORT_MAX_ROWS = 10_000;

export type ImportItem = { line: number; input: CatalogImportInput };
export type ImportLineError = { line: number; name: string; message: string };

/** Como importar: o que fazer com o que já existe e com a célula vazia (escolhas da tela). */
export interface ImportOptions {
  /** `update` (padrão) atualiza o produto de mesmo código; `skip` só cria os novos. */
  duplicates: "update" | "skip";
  /** `keep` (padrão) mantém o valor do sistema; `clear` apaga quando a planilha deixa a célula vazia. */
  emptyCells: EmptyCells;
  /** Produto novo: `create` como a planilha diz, `hidden` escondido do atendimento até revisar, `skip` não cria. */
  creation: "create" | "hidden" | "skip";
  /** Campos que a importação pode mudar nos produtos que já existem. */
  updateFields: UpdateField[];
  /** Avisa e pede confirmação quando um preço muda mais que isto (em %); 0 desliga. */
  priceAlertPercent: number;
}

export const DEFAULT_PRICE_ALERT_PERCENT = 30;

export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  duplicates: "update",
  emptyCells: "keep",
  creation: "hidden",
  updateFields: [...UPDATE_FIELDS],
  priceAlertPercent: DEFAULT_PRICE_ALERT_PERCENT,
};

/** O que vai ao servidor (a leitura da célula vazia já foi resolvida na própria planilha). */
export function serverOptions(options: ImportOptions) {
  const all = options.updateFields.length === UPDATE_FIELDS.length;
  return {
    duplicates: options.duplicates,
    creation: options.creation,
    ...(all ? {} : { updateFields: options.updateFields }),
    ...(options.priceAlertPercent > 0 ? { priceAlertPercent: options.priceAlertPercent } : {}),
  };
}

export type ImportPlan =
  | { ok: false; message: string }
  | {
      ok: true;
      mapping: CatalogMapping;
      total: number;
      items: ImportItem[];
      errors: ImportLineError[];
      /** Códigos de todas as linhas do arquivo, inclusive as com erro: uma linha com erro não pode "sumir" do catálogo. */
      fileCodes: ReadonlySet<string>;
    };

/**
 * Valida o arquivo inteiro antes de enviar. Códigos repetidos são vistos aqui
 * porque o servidor só enxerga um lote por vez. `fieldDefs` = campos do ramo da
 * organização (o valor de cada um é validado pelo servidor, na conferência).
 */
export function planImport(
  csvText: string,
  options: Pick<ImportOptions, "emptyCells"> = DEFAULT_IMPORT_OPTIONS,
  fieldDefs: readonly ImportFieldDef[] = [],
): ImportPlan {
  const csv = parseCsv(csvText);
  if (csv.rows.length === 0) return { ok: false, message: t`O arquivo não tem linhas de dados` };
  if (csv.rows.length > IMPORT_MAX_ROWS) {
    const max = formatCount(IMPORT_MAX_ROWS);
    return { ok: false, message: t`Arquivo com mais de ${max} linhas: divida em partes` };
  }
  const mapping = suggestCatalogMapping(csv.headers, fieldDefs);
  if (!mapping.fields.name || !mapping.fields.price) {
    return { ok: false, message: t`Não encontrei as colunas de nome e preço (use “nome” e “preco”)` };
  }
  const items: ImportItem[] = [];
  const errors: ImportLineError[] = [];
  const codes = new Map<string, number>();
  const fileCodes = new Set<string>();
  /** O servidor lê o sufixo numérico antigo como linha sem código: o item dela também não está "fora da planilha". */
  const addFileCode = (code: string) => {
    fileCodes.add(code);
    if (isNumberedAutoCode(code)) fileCodes.add(autoCodeBase(code));
  };
  /** Código da linha mesmo com erro: o da coluna de código ou o derivado de nome e marca. */
  const bestEffortCode = (row: Record<string, string>, name: string): string | null => {
    const raw = mapping.fields.code ? (row[mapping.fields.code] ?? "").replace(/\s+/g, " ").trim() : "";
    if (raw) return raw;
    if (!name) return null;
    const brand = mapping.fields.brand ? (row[mapping.fields.brand] ?? "").trim() : "";
    return derivedCode(name, brand || undefined);
  };
  csv.rows.forEach((row, index) => {
    // +2: a linha 1 é o cabeçalho. Com quebra de linha dentro de um campo, é o número do registro.
    const line = index + 2;
    const name = (row[mapping.fields.name!] ?? "").trim();
    const parsed = rowToProduct(row, mapping, options.emptyCells);
    if (!parsed.ok) {
      errors.push({ line, name, message: tServer(parsed.error) });
      const known = bestEffortCode(row, name);
      if (known) addFileCode(known);
      return;
    }
    let code: string;
    try {
      // Preço 0 quem decide é o servidor: passa no item que já está a 0.
      code = normalizeProduct(parsed.input, parsed.input).code;
    } catch (e) {
      if (!(e instanceof CatalogValidationError)) throw e;
      errors.push({ line, name, message: tServer(e.message) });
      const known = bestEffortCode(row, name);
      if (known) addFileCode(known);
      return;
    }
    addFileCode(code);
    const first = codes.get(code);
    if (first !== undefined) {
      errors.push({
        line,
        name,
        message: code.startsWith("auto:")
          ? t`Mesmo nome e marca da linha ${first}; informe um código`
          : t`Código repetido (linha ${first})`,
      });
      return;
    }
    codes.set(code, line);
    items.push({ line, input: parsed.input });
  });
  return { ok: true, mapping, total: csv.rows.length, items, errors, fileCodes };
}

export function batches<T>(list: T[], size: number = IMPORT_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export const EMPTY_DIFF: ImportDiff = emptyDiff();

export type ImportTotals = {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  notCreated: number;
  errors: ImportLineError[];
  diff: ImportDiff;
};

export type ImportBatchResult = {
  created: number;
  updated: number;
  unchanged: number;
  skipped?: number;
  notCreated?: number;
  errors: { index: number; name: string; message: string }[];
  diff?: ImportDiff;
};

// Textos exatos do servidor que a tela explica melhor (o teste confere com as constantes de `convex/`).
/* eslint-disable lingui/no-unlocalized-strings -- server texts used as match keys, never shown as written here */
const SERVER_ITEM_EDIT_DENIED = "Você não tem permissão para alterar este item";
const SERVER_AUTO_CODE_AMBIGUOUS = "Há mais de um item com este nome e marca; informe o código";
/* eslint-enable lingui/no-unlocalized-strings */

/** Erro de uma linha, como o servidor devolveu → o que a pessoa lê. */
export function importLineMessage(message: string): string {
  if (message === SERVER_ITEM_EDIT_DENIED) return t`Este cadastro é de outra pessoa ou da empresa: sua planilha só altera o que está em seu nome.`;
  if (message === SERVER_AUTO_CODE_AMBIGUOUS) return t`Há mais de um cadastro com este nome e marca: preencha a coluna Código nesta linha.`;
  const whole = tServer(message);
  // Vários campos do ramo inválidos chegam juntos, separados por "; ".
  return whole !== message ? whole : message.split("; ").map(tServer).join("; ");
}

/** Envia lote a lote (prévia ou gravação) e traduz o índice do erro para a linha do arquivo. */
export async function runImport(
  items: ImportItem[],
  send: (products: CatalogImportInput[]) => Promise<ImportBatchResult>,
  onProgress?: (done: number) => void,
): Promise<ImportTotals> {
  const totals: ImportTotals = { created: 0, updated: 0, unchanged: 0, skipped: 0, notCreated: 0, errors: [], diff: EMPTY_DIFF };
  let done = 0;
  for (const batch of batches(items)) {
    const result = await send(batch.map((i) => i.input));
    totals.created += result.created;
    totals.updated += result.updated;
    totals.unchanged += result.unchanged;
    totals.skipped += result.skipped ?? 0;
    totals.notCreated += result.notCreated ?? 0;
    if (result.diff) totals.diff = mergeDiffs(totals.diff, result.diff);
    for (const e of result.errors) {
      totals.errors.push({ line: batch[e.index]?.line ?? 0, name: e.name, message: importLineMessage(e.message) });
    }
    done += batch.length;
    onProgress?.(done);
  }
  return totals;
}

// ── Colunas que a importação reconhece ───────────────────────────────────

/** Texto com o que a planilha pode trazer; quem só importa os próprios não recebe a coluna de responsável. */
export function recognizedColumnsHint(canEditAll: boolean, fieldLabels: readonly string[] = []): string {
  const columns = [
    t`código`, t`código externo`, t`marca`, t`categoria`, t`descrição`, t`produto ou serviço`, t`preço original`, t`disponibilidade`,
    t`quantidade`, t`visível`, t`quem vê`, ...(canEditAll ? [t`responsável`] : []), t`imagens`, t`variações`, t`apelidos`,
    t`etiquetas`, t`colunas “Atributo: …”`,
  ];
  const list = columns.join(", ");
  if (fieldLabels.length === 0) return list;
  const fields = fieldLabels.join(", ");
  return t`${list} e os campos do ramo (${fields})`;
}

/** Cabeçalhos do arquivo que viraram dado, na ordem em que o mapeamento os encontrou. */
export function mappedHeaders(mapping: CatalogMapping, canEditAll: boolean): string[] {
  const fields = Object.entries(mapping.fields)
    .filter(([field]) => canEditAll || field !== "owner")
    .map(([, header]) => header);
  return [...fields, ...mapping.customFields.map((c) => c.header), ...mapping.attributes.map((a) => a.header)];
}

// ── Estado de uma rodada de importação ───────────────────────────────────

export interface RunLike {
  status: "running" | "completed" | "undoing" | "undone";
  undoReverted?: number;
  undoSkipped?: number;
  undoPartial?: boolean;
}

export interface RunView {
  label: string;
  /** O que aconteceu e quem pode concluir (só no desfazer parcial). */
  note?: string;
  /** Botão a oferecer; `null` = repetir não teria efeito para quem está olhando. */
  action: "undo" | "finish" | null;
}

/**
 * `canFinish` = quem olha alcança qualquer item (gestão que edita todos); `tried` = já pediu o desfazer nesta janela
 * e continuou parcial.
 */
export function describeRun(run: RunLike, { canFinish, tried }: { canFinish: boolean; tried: boolean }): RunView {
  const back = formatCount(run.undoReverted ?? 0);
  const kept = formatCount(run.undoSkipped ?? 0);
  if (run.status === "undone") {
    return { label: run.undoSkipped ? t`Desfeita (${back} voltaram; ${kept} com edição posterior ficaram)` : t`Desfeita (${back} voltaram)`, action: null };
  }
  if (run.status === "running") return { label: t`Interrompida`, action: "undo" };
  if (run.status === "undoing") return { label: t`Desfazendo…`, action: "undo" };
  if (!run.undoPartial) return { label: t`Concluída`, action: "undo" };
  const label = t`Desfeita em parte (${back} voltaram)`;
  if (!canFinish) {
    return { label, action: null, note: t`O restante não pôde ser desfeito: há cadastros que você não pode alterar ou que foram apagados. Alguém da gestão com edição total pode concluir.` };
  }
  if (tried) return { label, action: null, note: t`Ainda há cadastros sem voltar. Confira cada um pela ficha.` };
  return { label, action: "finish", note: t`O restante não pôde ser desfeito por quem tentou. Você pode concluir.` };
}

// ── Produtos que estão no catálogo e não estão na planilha ────────────────

export type MissingAction = "none" | "hide" | "unavailable";

export interface MissingCandidate {
  _id: string;
  code: string;
  name: string;
  visible: boolean;
  availability: "available" | "reserved" | "unavailable" | "on_request";
}

/** Quem passa pela ação: está fora da planilha e ainda não está no estado de destino. Nunca exclui. */
export function missingProducts<T extends MissingCandidate>(rows: readonly T[], fileCodes: ReadonlySet<string>, action: MissingAction): T[] {
  if (action === "none") return [];
  // Linha sem código produz o código derivado sem sufixo; o do item pode ter um (`auto:…~k3x9pa`).
  const inFile = (code: string) => fileCodes.has(code) || fileCodes.has(autoCodeBase(code));
  return rows.filter((row) => !inFile(row.code) && (action === "hide" ? row.visible : row.availability !== "unavailable"));
}

/** Aviso quando a planilha parece parcial: a ação mexeria na maior parte do catálogo. */
export function missingWarning(existing: number, affected: number, ownOnly = false, labels?: ItemLabels): string | null {
  if (affected === 0 || existing === 0) return null;
  if (affected / existing < 0.5) return null;
  const changed = formatCount(affected);
  const total = formatCount(existing);
  const items = itemLabel(existing, labels);
  if (ownOnly) return t`Isto muda ${changed} de ${total} ${items} em seu nome. Confira se a planilha está completa e não só com uma parte.`;
  return t`Isto muda ${changed} de ${total} ${items} do catálogo. Confira se a planilha é o catálogo inteiro e não só uma parte.`;
}

// ── Espera de uma tarefa (a cópia de segurança antes de gravar) ──────────

export interface JobState {
  status: "queued" | "running" | "completed" | "failed" | "expired";
  error?: string;
}

/** Consulta até a tarefa sair de "na fila/rodando". Falha ou tempo esgotado viram erro com texto para a pessoa. */
export async function waitForJob<T extends JobState>(
  poll: () => Promise<T | undefined>,
  {
    intervalMs = 1500,
    timeoutMs = 90_000,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  }: { intervalMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = Math.ceil(timeoutMs / intervalMs);
  for (let i = 0; i <= attempts; i++) {
    const job = await poll();
    if (job && job.status === "completed") return job;
    if (job && (job.status === "failed" || job.status === "expired")) {
      throw new Error(tServer(job.error?.trim()) || t`Não foi possível guardar a cópia.`);
    }
    await sleep(intervalMs);
  }
  throw new Error(t`A cópia está demorando. Nada foi importado; tente de novo.`);
}
