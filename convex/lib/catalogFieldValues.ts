// Campos do ramo: validação e coerção do valor, texto de exibição e filtros. Puro.
import {
  CATALOG_TEXT_LIMITS,
  MAX_FIELD_DEFS,
  MAX_FIELD_OPTIONS,
  type CatalogFields,
  type CatalogFieldType,
  type CatalogFieldValue,
  catalogFieldFilterValidator,
  type CatalogFieldFilter,
} from "./catalogTypes";
import { parseBooleanValue, parseDateValue, parseNumberValue } from "./importMapping";
import { foldForSearch } from "./searchFold";

/** O que este módulo precisa de um `catalogFieldDefs`. */
export type FieldDef = {
  key: string;
  label: string;
  type: CatalogFieldType;
  options?: string[];
  unit?: string;
  filterable?: boolean;
  aiVisible?: boolean;
  required?: boolean;
  order: number;
  archivedAt?: number;
};

export type FieldError = { key: string; message: string };
/** Entrada crua de um valor. `null`, "" e `[]` removem a chave. */
export type FieldInput = Record<string, unknown>;

export const MAX_FIELD_NUMBER = 1e12;
export const MAX_FIELD_FILTERS = 20;
const MAX_ERROR_ECHO = 40;
const MAX_LISTED_OPTIONS = 8;

/** Comparação sem caixa, acento e espaço repetido. */
export const foldFieldText = (text: string) => foldForSearch(text).replace(/\s+/g, " ").trim();

const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);
const quote = (raw: unknown) => {
  const text = String(raw);
  return `'${text.length > MAX_ERROR_ECHO ? `${text.slice(0, MAX_ERROR_ECHO)}…` : text}'`;
};
const byOrder = <T extends FieldDef>(defs: T[]) => [...defs].sort((a, b) => a.order - b.order);

function listOptions(options: string[]): string {
  if (options.length > MAX_LISTED_OPTIONS) return `${options.slice(0, MAX_LISTED_OPTIONS).join(", ")}…`;
  if (options.length < 2) return options.join("");
  return `${options.slice(0, -1).join(", ")} ou ${options[options.length - 1]}`;
}

function isBlank(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw === "string") return raw.trim() === "";
  return Array.isArray(raw) && raw.every(isBlank);
}

type Coerced = { value: CatalogFieldValue } | { error: string } | { empty: true };

function parseFieldNumber(def: FieldDef, raw: unknown): number | null {
  let parsed: number | null = null;
  if (typeof raw === "number") parsed = raw;
  else if (typeof raw === "string") {
    // Aceita a unidade do campo de volta ("85 m²", "R$ 1.250,50"), para a planilha exportada reimportar.
    let text = raw.trim();
    const unit = def.unit?.toLowerCase();
    if (unit && text.toLowerCase().startsWith(unit)) text = text.slice(unit.length);
    else if (unit && text.toLowerCase().endsWith(unit)) text = text.slice(0, -unit.length);
    text = text.replace(/\s/g, "");
    if (/^-?(\d+|\d{1,3}([.,]\d{3})+)([.,]\d+)?$/.test(text)) parsed = parseNumberValue(text);
  }
  if (parsed === null || !Number.isFinite(parsed) || Math.abs(parsed) > MAX_FIELD_NUMBER) return null;
  return Math.round(parsed * 1e4) / 1e4;
}

/** "AAAA-MM-DD" ou "DD/MM/AAAA" → "AAAA-MM-DD"; `null` se não é um dia do calendário. */
function parseFieldDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const br = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!iso && !br) return null;
  const [year, month, day] = iso ? [iso[1], iso[2], iso[3]] : [br![3], br![2], br![1]];
  if (parseDateValue(`${day}/${month}/${year}`) === null) return null;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** `legacy` = valores já gravados no item: opção removida da lista continua aceita só para quem já a tinha. */
function matchOption(def: FieldDef, raw: string, legacy: string[]): string | undefined {
  const wanted = foldFieldText(raw);
  const same = (option: string) => foldFieldText(option) === wanted;
  return def.options?.find(same) ?? legacy.find(same);
}

const notAnOption = (def: FieldDef, raw: unknown) =>
  `${def.label}: ${quote(raw)} não é uma opção (use ${listOptions(def.options ?? [])})`;

function coerceFieldValue(def: FieldDef, raw: unknown, current?: CatalogFieldValue): Coerced {
  if (isBlank(raw)) return { empty: true };
  const error = (what: string): Coerced => ({ error: `${def.label}: ${what}` });

  switch (def.type) {
    case "text": {
      if (typeof raw !== "string") return error("informe um texto");
      const text = raw.trim();
      if (text.length > CATALOG_TEXT_LIMITS.fieldText) {
        return error(`use no máximo ${CATALOG_TEXT_LIMITS.fieldText} caracteres`);
      }
      return { value: text };
    }
    case "number": {
      const parsed = parseFieldNumber(def, raw);
      return parsed === null ? error("informe um número") : { value: parsed };
    }
    case "boolean": {
      if (typeof raw === "boolean") return { value: raw };
      const parsed = typeof raw === "string" || typeof raw === "number" ? parseBooleanValue(String(raw)) : null;
      return parsed === null ? error("informe sim ou não") : { value: parsed };
    }
    case "date": {
      const parsed = parseFieldDate(raw);
      return parsed === null ? error("informe uma data válida (DD/MM/AAAA)") : { value: parsed };
    }
    case "select": {
      if (typeof raw !== "string") return { error: notAnOption(def, raw) };
      const matched = matchOption(def, raw, typeof current === "string" ? [current] : []);
      return matched === undefined ? { error: notAnOption(def, raw) } : { value: matched };
    }
    case "multiselect": {
      if (typeof raw !== "string" && !Array.isArray(raw)) return { error: notAnOption(def, raw) };
      const parts: unknown[] = typeof raw === "string" ? raw.split(/[;,]/) : raw;
      if (parts.length > MAX_FIELD_OPTIONS) return error(`escolha no máximo ${MAX_FIELD_OPTIONS} opções`);
      const matched: string[] = [];
      for (const part of parts) {
        if (isBlank(part)) continue;
        const option =
          typeof part === "string" ? matchOption(def, part, Array.isArray(current) ? current : []) : undefined;
        if (option === undefined) return { error: notAnOption(def, part) };
        if (!matched.includes(option)) matched.push(option);
      }
      return matched.length ? { value: matched } : { empty: true };
    }
  }
}

export type FieldValidation = { ok: true; fields: CatalogFields } | { ok: false; errors: FieldError[] };

/**
 * Porta única de validação de valor. `fields` devolvido = `existing` com `input` aplicado por cima (valor vazio remove).
 * Valores já gravados de campo arquivado ou desconhecido são preservados; ESCREVER neles é erro. `enforceRequired`
 * cobra os obrigatórios no resultado (tela de cadastro completo). Sem ele (importação, escrita parcial), o obrigatório
 * que já faltava passa, mas o que o item tem não pode ser apagado.
 */
export function validateFieldValues(
  defs: FieldDef[],
  input: FieldInput,
  opts: { existing?: CatalogFields; enforceRequired?: boolean } = {},
): FieldValidation {
  const entries = Object.entries(input);
  if (entries.length > MAX_FIELD_DEFS) {
    return { ok: false, errors: [{ key: "", message: `Envie no máximo ${MAX_FIELD_DEFS} campos` }] };
  }
  const byKey = new Map(defs.map((def) => [def.key, def]));
  const result = new Map<string, CatalogFieldValue>(Object.entries(opts.existing ?? {}));
  const errors: FieldError[] = [];

  for (const [key, raw] of entries) {
    const def = byKey.get(key);
    if (!def) {
      errors.push({ key, message: `Campo desconhecido: ${quote(key)}` });
      continue;
    }
    if (def.archivedAt !== undefined) {
      errors.push({ key, message: `${def.label}: este campo foi arquivado` });
      continue;
    }
    const current = opts.existing && has(opts.existing, key) ? opts.existing[key] : undefined;
    const coerced = coerceFieldValue(def, raw, current);
    if ("error" in coerced) errors.push({ key, message: coerced.error });
    else if ("empty" in coerced) result.delete(key);
    else result.set(key, coerced.value);
  }

  for (const def of byOrder(defs)) {
    if (!def.required || def.archivedAt !== undefined || result.has(def.key)) continue;
    if (!opts.enforceRequired && !has(opts.existing ?? {}, def.key)) continue;
    if (errors.some((e) => e.key === def.key)) continue;
    errors.push({ key: def.key, message: `${def.label}: preenchimento obrigatório` });
  }

  return errors.length ? { ok: false, errors } : { ok: true, fields: Object.fromEntries(result) };
}

// ── Exibição ──────────────────────────────────────────────────────────────

function formatNumber(value: number, money: boolean): string {
  let [int, dec = ""] = Math.abs(value).toFixed(4).split(".");
  dec = dec.replace(/0+$/, "");
  if (money && dec) dec = dec.padEnd(2, "0");
  int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${value < 0 ? "-" : ""}${int}${dec ? `,${dec}` : ""}`;
}

/** Texto para a IA, a planilha e a tela. Valor de outro tipo (dado antigo) sai como texto. */
export function formatFieldValue(def: Pick<FieldDef, "type" | "unit">, value: CatalogFieldValue): string {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") {
    const money = def.unit === "R$";
    const text = formatNumber(value, money);
    if (!def.unit) return text;
    return money ? `${def.unit} ${text}` : `${text} ${def.unit}`;
  }
  const date = def.type === "date" ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  return date ? `${date[3]}/${date[2]}/${date[1]}` : value;
}

/**
 * `{ rótulo: texto }` só dos campos que a IA usa (`aiVisible` ausente = sim) e não arquivados, na ordem da tela.
 * Atenção: rótulo tem acento, e o Convex recusa chave não ASCII em argumento ou retorno de função. Monte e use na
 * mesma função (ou serialize em JSON antes de atravessar).
 */
export function fieldsForModel(defs: FieldDef[], fields: CatalogFields | undefined): Record<string, string> {
  if (!fields) return {};
  return Object.fromEntries(
    byOrder(defs)
      .filter((def) => def.archivedAt === undefined && def.aiVisible !== false && has(fields, def.key))
      .map((def) => [def.label, formatFieldValue(def, fields[def.key])]),
  );
}

// ── Filtros ───────────────────────────────────────────────────────────────

export { catalogFieldFilterValidator };
export type { CatalogFieldFilter };

const OPS_BY_TYPE: Record<CatalogFieldType, CatalogFieldFilter["op"][]> = {
  text: ["eq", "in"],
  number: ["eq", "in", "gte", "lte", "between"],
  boolean: ["eq", "is_true", "is_false"],
  date: ["eq", "gte", "lte", "between"],
  select: ["eq", "in"],
  multiselect: ["eq", "in"],
};

type ParsedFilter = { def: FieldDef; op: CatalogFieldFilter["op"]; values: (string | number | boolean)[] };
/** `aiOnly`: filtro vindo do modelo não pode usar campo que a IA não vê (senão descobre o valor filtrando). */
type FilterOpts = { aiOnly?: boolean };

function parseFilters(defs: FieldDef[], filters: CatalogFieldFilter[], opts: FilterOpts) {
  const errors: FieldError[] = [];
  const parsed: ParsedFilter[] = [];
  if (filters.length > MAX_FIELD_FILTERS) {
    errors.push({ key: "", message: `Use no máximo ${MAX_FIELD_FILTERS} filtros` });
    return { errors, parsed };
  }
  const byKey = new Map(defs.map((def) => [def.key, def]));

  for (const { key, op, value } of filters) {
    const def = byKey.get(key);
    const fail = (message: string) => errors.push({ key, message });
    if (!def || def.archivedAt !== undefined || (opts.aiOnly && def.aiVisible === false)) {
      fail(`Campo desconhecido: ${quote(key)}`);
      continue;
    }
    if (!def.filterable) {
      fail(`${def.label}: este campo não aceita filtro`);
      continue;
    }
    if (!OPS_BY_TYPE[def.type].includes(op)) {
      fail(`${def.label}: filtro '${op}' não vale para este tipo de campo`);
      continue;
    }
    if (op === "is_true" || op === "is_false") {
      parsed.push({ def, op, values: [] });
      continue;
    }
    const list = op === "in" || op === "between";
    const raws: unknown[] = Array.isArray(value) ? value : [value];
    if (list !== Array.isArray(value) || raws.length === 0 || raws.length > MAX_FIELD_OPTIONS) {
      fail(`${def.label}: valor de filtro inválido`);
      continue;
    }
    if (op === "between" && raws.length !== 2) {
      fail(`${def.label}: informe o mínimo e o máximo`);
      continue;
    }
    // Multiselect compara opção a opção: cada valor do filtro é UMA opção.
    const single: FieldDef = def.type === "multiselect" ? { ...def, type: "select" } : def;
    const values: (string | number | boolean)[] = [];
    let problem: string | undefined;
    for (const raw of raws) {
      const coerced = coerceFieldValue(single, raw);
      if ("value" in coerced && !Array.isArray(coerced.value)) values.push(coerced.value);
      else problem = "error" in coerced ? coerced.error : `${def.label}: valor de filtro vazio`;
    }
    if (problem) {
      fail(problem);
      continue;
    }
    if (op === "between" && values[0] > values[1]) {
      fail(`${def.label}: o mínimo é maior que o máximo`);
      continue;
    }
    parsed.push({ def, op, values });
  }
  return { errors, parsed };
}

export function validateFieldFilters(
  defs: FieldDef[],
  filters: CatalogFieldFilter[],
  opts: FilterOpts = {},
): { ok: true } | { ok: false; errors: FieldError[] } {
  const { errors } = parseFilters(defs, filters, opts);
  return errors.length ? { ok: false, errors } : { ok: true };
}

function matchesOne(filter: ParsedFilter, stored: CatalogFieldValue): boolean {
  const { def, op, values } = filter;
  if (op === "is_true") return stored === true;
  if (op === "is_false") return stored === false;
  const fold = (x: string | number | boolean) => (typeof x === "string" ? foldFieldText(x) : x);
  const wanted = values.map(fold);
  if (op === "eq" || op === "in") {
    const actual = Array.isArray(stored) ? stored : [stored];
    return actual.some((x) => wanted.includes(fold(x)));
  }
  // Faixa: número, ou data "AAAA-MM-DD" (a ordem alfabética é a cronológica).
  if (typeof stored !== (def.type === "number" ? "number" : "string") || Array.isArray(stored)) return false;
  if (op === "gte") return stored >= values[0];
  if (op === "lte") return stored <= values[0];
  return stored >= values[0] && stored <= values[1];
}

/**
 * Todos os filtros precisam casar (E). Item sem o valor não casa com nenhum, nem com `lte` nem com `is_false`.
 * Filtro inválido não casa com nada: confira antes com `validateFieldFilters` para devolver o erro.
 */
export function matchesFieldFilters(
  defs: FieldDef[],
  fields: CatalogFields | undefined,
  filters: CatalogFieldFilter[],
  opts: FilterOpts = {},
): boolean {
  const { errors, parsed } = parseFilters(defs, filters, opts);
  if (errors.length) return false;
  return parsed.every((filter) => {
    const key = filter.def.key;
    return fields !== undefined && has(fields, key) && matchesOne(filter, fields[key]);
  });
}
