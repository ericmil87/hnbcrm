// Ferramentas do catálogo no atendente de IA, montadas por organização: nome do item, filtros pelos campos do ramo e
// extensão Loja. `consultarCatalogo` ganha aqui os filtros; a definição de base continua em `agentTools.ts`.
import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { AgentToolSpec } from "./agentTools";
import { aiCatalogViewer, visibleCategories, type ItemSelection } from "./catalogAccess";
import { AVAILABILITY_TEXT, CATALOG_TOOL, labelInText, modelOptions, optionFromModel, stripMoney, type CatalogLabels } from "./catalogAi";
import { loadFieldDefs } from "./catalogFieldOps";
import { foldFieldText, validateFieldFilters, type CatalogFieldFilter, type FieldDef } from "./catalogFieldValues";
import { parsePriceCents } from "./catalogImport";
import { resolveItemFilters, type CatalogItemFilters } from "./catalogListFilter";
import { ORDER_TOOL } from "./catalogOrder";
import { containsWords } from "./catalogPairing";
import { RECOMMEND_TOOL } from "./catalogProfile";
import type { CatalogAvailability } from "./catalogTypes";
import { foldForSearch } from "./searchFold";

/** Campos do ramo oferecidos como filtro: cada um custa contexto em todo turno. Os primeiros na ordem da tela. */
export const MAX_FILTER_FIELDS = 15;
/** Opções de lista escritas na ferramenta; acima disso a lista vai cortada e o servidor devolve as válidas se errar. */
const MAX_OPTIONS_LISTED = 30;
const MAX_TEXT_ARG = 300;
export const MAX_EXCLUDED = 50;
const SEARCH_ARGS = new Set(["busca", "categoria", "disponibilidade", "preco_min", "preco_max", "campos", "excluir"]);

/** O que a ferramenta precisa saber da organização. `fields` já vem só com os campos ativos que a IA usa. */
export type CatalogToolOptions = {
  labels: CatalogLabels;
  fields: FieldDef[];
  /** Categorias dos itens que a IA vê (`loadToolCategories`). Ausente = não foram lidas; `values` vazio = nenhuma em uso. */
  categories?: ToolCategories;
};
export type ToolCategories = { values: string[]; partial: boolean };

const filterFields = (fields: FieldDef[]) =>
  fields.filter((d) => d.filterable && d.aiVisible !== false && d.archivedAt === undefined).slice(0, MAX_FILTER_FIELDS);

// ── Definição ───────────────────────────────────────────────────────────────

function fieldSchema(def: FieldDef): Record<string, unknown> {
  const label = `${labelInText(stripMoney(def.label))}${def.unit ? ` (${labelInText(def.unit)})` : ""}`;
  const options = modelOptions(def.options ?? []);
  const oneOf = options.length > 0 && options.length <= MAX_OPTIONS_LISTED ? { type: "string", enum: options } : { type: "string" };
  const listed =
    (options.length <= MAX_OPTIONS_LISTED ? "" : `. Opções: ${options.slice(0, MAX_OPTIONS_LISTED).join(", ")}…`) +
    (options.some((option) => option.includes("[valor]")) ? ". [valor] é uma quantia que você não vê: na dúvida de qual opção é, não use este filtro" : "");
  switch (def.type) {
    case "number":
      return {
        type: "object",
        description: `${label}: mínimo e/ou máximo (o mesmo nos dois = valor exato)`,
        properties: { min: { type: "number" }, max: { type: "number" } },
        additionalProperties: false,
      };
    case "date":
      return {
        type: "object",
        description: `${label}: datas AAAA-MM-DD, de e/ou ate`,
        properties: { de: { type: "string" }, ate: { type: "string" } },
        additionalProperties: false,
      };
    case "boolean":
      return { type: "boolean", description: `${label} (só se o cliente fizer questão)` };
    case "select":
      return { ...oneOf, description: `${label}${listed}` };
    case "multiselect":
      return { type: "array", items: oneOf, description: `${label}: todas as que o cliente exige${listed}` };
    case "text":
      return { type: "string", description: `${label}: texto igual ao do cadastro` };
  }
}

const MAX_CATEGORIES_LISTED = 20;
const MAX_CATEGORIES_TEXT = 400;

/** Nomes sem valor em dinheiro e sem repetição, dentro dos tetos. */
function categoryNames(categories: ToolCategories, max: number, maxText: number): ToolCategories {
  const names = [...new Set(categories.values.map((name) => stripMoney(name)))];
  let values = names.slice(0, max);
  while (values.length > 1 && values.join(", ").length > maxText) values = values.slice(0, -1);
  return { values, partial: categories.partial || values.length < names.length };
}

/** O filtro de categoria: com a lista, só o que existe; sem categoria nenhuma em uso, o filtro nem é oferecido. */
function categorySchema(categories: ToolCategories | undefined): Record<string, unknown> {
  const rule = "Tipo ou característica vai em campos, não aqui";
  if (!categories) return { categoria: { type: "string", description: `Só uma categoria que você viu no campo categoria de um registro. ${rule}. Na dúvida, não envie` } };
  if (categories.values.length === 0) return {};
  const { values, partial } = categoryNames(categories, MAX_CATEGORIES_LISTED, MAX_CATEGORIES_TEXT);
  return { categoria: { type: "string", description: `Só esta categoria. ${partial ? "Algumas das que existem" : "Existem"}: ${values.join(", ")}. ${rule}` } };
}

/** Categorias lidas (cerca de um item cada) e mostradas depois de uma busca vazia. */
const MAX_CATEGORIES_READ = 60;
const MAX_EMPTY_CATEGORIES_TEXT = 1200;

/**
 * As categorias dos itens que a IA vê, pela porta de visibilidade. Não usa `catalogFacets`: ela conta também o item da equipe
 * oculto para a IA, e o nome da categoria dele chegaria ao modelo.
 */
export async function loadToolCategories(ctx: { db: QueryCtx["db"] }, organizationId: Id<"organizations">): Promise<ToolCategories> {
  const { values, partial } = await visibleCategories(ctx, aiCatalogViewer(organizationId), MAX_CATEGORIES_READ);
  return { values: values.sort((a, b) => a.localeCompare(b, "pt-BR")), partial };
}

/** As que vão ao modelo quando a busca por nome não acha nada. */
export const categoriesAfterEmpty = (categories: ToolCategories): ToolCategories => categoryNames(categories, MAX_CATEGORIES_READ, MAX_EMPTY_CATEGORIES_TEXT);

const availabilityByText = new Map(
  (Object.keys(AVAILABILITY_TEXT) as CatalogAvailability[]).map((key) => [foldForSearch(AVAILABILITY_TEXT[key]), key]),
);

function searchSpec(base: AgentToolSpec, options: CatalogToolOptions, many: string): AgentToolSpec {
  const fields = filterFields(options.fields);
  return {
    ...base,
    description:
      `Procura ${many} no catálogo da empresa (fonte de verdade). Use SEMPRE antes de falar de nome, preço, característica ou disponibilidade que não esteja em catalogo_encontrado. ` +
      "Escreva os argumentos em português, com os termos do cadastro, mesmo que o cliente fale outro idioma. " +
      "Use busca, filtros ou os dois; vários filtros valem ao mesmo tempo. Envie só os filtros que o cliente pediu. Sem busca nem filtro ela devolve uma amostra do catálogo, para quem pergunta o que vocês têm. Chame SOZINHA e espere o resultado antes de responder.",
    parameters: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Nome, marca, categoria ou código, em poucas palavras (sem as características que vão nos filtros)" },
        ...categorySchema(options.categories),
        disponibilidade: { type: "string", enum: Object.values(AVAILABILITY_TEXT), description: "Só nesta situação" },
        preco_min: { type: "number", description: "Preço mínimo. Quem não tem preço fixo fica de fora" },
        preco_max: { type: "number", description: "Preço máximo. Quem não tem preço fixo fica de fora" },
        ...(fields.length > 0
          ? {
              campos: {
                type: "object",
                description: "Filtros pelas características. Registro sem a informação cadastrada fica de fora",
                properties: Object.fromEntries(fields.map((def) => [def.key, fieldSchema(def)])),
                additionalProperties: false,
              },
            }
          : {}),
        excluir: { type: "array", items: { type: "string" }, description: "Registros que não devem voltar (p1, p2 ou o nome): os já mostrados, quando o cliente pede mais opções, e o que não está livre, quando você procura uma alternativa a ele" },
      },
      required: [],
      additionalProperties: false,
    },
  };
}

/** A definição da ferramenta como esta organização a vê. Ferramenta de fora do catálogo volta como veio. */
export function catalogToolSpec(base: AgentToolSpec, options: CatalogToolOptions): AgentToolSpec {
  const many = labelInText(options.labels.plural);
  if (base.name === CATALOG_TOOL) return searchSpec(base, options, many);
  if (base.name === RECOMMEND_TOOL) {
    return {
      ...base,
      description: `Recomenda ${many} do catálogo pelo que o cliente quer (ocasião, gosto, uso, necessidade), usando as características da empresa. Use quando ele não pedir pelo nome. Chame SOZINHA e espere o resultado.`,
    };
  }
  if (base.name === ORDER_TOOL) {
    return {
      ...base,
      description: `Guarda e calcula o pedido do cliente (${many} do catálogo) com os preços do cadastro. Use quando ele escolher, tirar ou trocar algo, perguntar quanto deu ou for fechar. Chame SOZINHA e espere o resultado; para mostrar o pedido escreva {{pedido}} na resposta. Se ele disser só "pequeno" ou "grande", mande em variacao o tamanho que corresponde, ou pergunte.`,
    };
  }
  return base;
}

// ── Argumentos ──────────────────────────────────────────────────────────────

/** Sem `query` nem `filters` = o cliente quer ver o que há. `exclude`: nomes ou referências (`p1`) que não devem voltar. */
export type CatalogSearchArgs = { query: string; filters?: CatalogItemFilters; exclude?: string[] };
export type ParsedSearch = { ok: true; args: CatalogSearchArgs; /** Sem as opções de lista que não existem; ausente = todas existem. */ known?: CatalogSearchArgs } | { ok: false; problems: string[] };

const blank = (raw: unknown) => raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "") || (Array.isArray(raw) && raw.length === 0);
const isRecord = (raw: unknown): raw is Record<string, unknown> => typeof raw === "object" && raw !== null && !Array.isArray(raw);
const isScalar = (raw: unknown): raw is string | number | boolean => ["string", "number", "boolean"].includes(typeof raw);

/** Faixa `{menor, maior}` do modelo em um filtro; os valores são conferidos no servidor, com o tipo do campo. */
function rangeFilter(key: string, low: unknown, high: unknown): CatalogFieldFilter | null | "invalid" {
  const [hasLow, hasHigh] = [!blank(low), !blank(high)];
  const valid = (raw: unknown): raw is string | number => typeof raw === "string" || typeof raw === "number";
  if ((hasLow && !valid(low)) || (hasHigh && !valid(high))) return "invalid";
  if (hasLow && hasHigh) return { key, op: "between", value: [low as string | number, high as string | number] };
  if (hasLow) return { key, op: "gte", value: low as string | number };
  return hasHigh ? { key, op: "lte", value: high as string | number } : null;
}

function fieldFiltersFrom(def: FieldDef, said: unknown): CatalogFieldFilter[] | "invalid" {
  const { key, type } = def;
  // O modelo escolhe pelo nome sem valor em dinheiro; o filtro usa a opção do cadastro.
  const chosen = (x: unknown) => {
    if (typeof x !== "string" || !def.options) return x;
    const option = optionFromModel(def.options, x);
    return def.options.includes(option) ? option : (sameOption(def, option) ?? option);
  };
  const raw = Array.isArray(said) ? said.map(chosen) : chosen(said);
  if (isRecord(raw)) {
    const [low, high] = type === "number" ? [raw.min, raw.max] : type === "date" ? [raw.de, raw.ate] : [{}, {}];
    const filter = rangeFilter(key, low, high);
    return filter === "invalid" ? filter : filter ? [filter] : [];
  }
  if (Array.isArray(raw)) {
    const values = raw.filter((x) => !blank(x));
    if (!values.every((x): x is string | number => typeof x === "string" || typeof x === "number")) return "invalid";
    // Lista múltipla: o registro precisa ter TODAS. Nos outros tipos a lista é "qualquer uma destas".
    return type === "multiselect" ? values.map((value) => ({ key, op: "eq", value })) : values.length > 0 ? [{ key, op: "in", value: values }] : [];
  }
  if (!isScalar(raw)) return "invalid";
  return typeof raw === "boolean" && type === "boolean" ? [{ key, op: raw ? "is_true" : "is_false" }] : [{ key, op: "eq", value: raw }];
}

function centsOf(raw: unknown): number | null {
  const cents = typeof raw === "number" ? Math.round(raw * 100) : typeof raw === "string" ? parsePriceCents(raw) : null;
  return cents !== null && Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}

/** Lê o que o modelo mandou. Nunca lança: filtro que não dá para entender volta explicado, para ele corrigir. */
export function parseSearchArgs(rawArgs: string, fields: FieldDef[]): ParsedSearch {
  let body: unknown;
  try {
    body = JSON.parse(rawArgs || "{}");
  } catch {
    body = null;
  }
  if (!isRecord(body)) return { ok: false, problems: ["os argumentos precisam ser um objeto JSON"] };

  const problems: string[] = [];
  const text = (key: string): string => {
    const raw = (body as Record<string, unknown>)[key];
    if (blank(raw)) return "";
    if (typeof raw === "string") return raw.trim().slice(0, MAX_TEXT_ARG);
    problems.push(`${key}: informe um texto`);
    return "";
  };
  const query = text("busca");
  const filters: CatalogItemFilters = {};
  const category = text("categoria");
  if (category) filters.category = category;
  const situation = text("disponibilidade");
  if (situation) {
    const availability = availabilityByText.get(foldForSearch(situation));
    if (availability) filters.availability = availability;
    else problems.push(`disponibilidade: use ${Object.values(AVAILABILITY_TEXT).join(", ")}`);
  }
  for (const [key, target] of [["preco_min", "minPriceCents"], ["preco_max", "maxPriceCents"]] as const) {
    if (blank(body[key])) continue;
    const cents = centsOf(body[key]);
    if (cents === null) problems.push(`${key}: informe um número`);
    else filters[target] = cents;
  }
  const fieldFilters: CatalogFieldFilter[] = [];
  if (!blank(body.campos)) {
    if (!isRecord(body.campos)) problems.push("campos: informe um objeto com as características");
    else {
      for (const [key, raw] of Object.entries(body.campos)) {
        if (blank(raw)) continue;
        const def = fields.find((d) => d.key === key);
        // Campo que a IA não vê responde igual a campo que não existe.
        const parsed = def ? fieldFiltersFrom(def, raw) : null;
        if (parsed === null) problems.push(`campo desconhecido: '${key.slice(0, 40)}'`);
        else if (parsed === "invalid") problems.push(`${stripMoney(def!.label)}: filtro em formato inválido`);
        else fieldFilters.push(...parsed);
      }
    }
  }
  if (fieldFilters.length > 0) filters.fieldFilters = fieldFilters;
  if (problems.length > 0) return { ok: false, problems };
  const filtered = Object.keys(filters).length > 0;
  // Argumento com nome inventado não vira "mostre tudo".
  if (!query && !filtered && Object.keys(body).some((key) => !SEARCH_ARGS.has(key) && !blank((body as Record<string, unknown>)[key]))) {
    return { ok: false, problems: ["informe o que procurar em busca, ou pelo menos um filtro"] };
  }
  const exclude = (Array.isArray(body.excluir) ? body.excluir : [body.excluir])
    .filter((x): x is string => typeof x === "string" && x.trim() !== "")
    .slice(0, MAX_EXCLUDED)
    .map((x) => x.trim().slice(0, MAX_TEXT_ARG));
  const args = { query, ...(filtered ? { filters } : {}), ...(exclude.length > 0 ? { exclude } : {}) };
  const known = withoutUnknownOptions(args, fields);
  return { ok: true, args, ...(known ? { known } : {}) };
}

const withFilters = ({ filters: _old, ...rest }: CatalogSearchArgs, filters: CatalogItemFilters): CatalogSearchArgs => {
  const kept = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))) as CatalogItemFilters;
  return { ...rest, ...(Object.keys(kept).length > 0 ? { filters: kept } : {}) };
};

/** A opção de lista escrita de outro jeito (caixa, acento, plural): "Apartamentos" → "Apartamento". */
const sameOption = (def: FieldDef, said: string) => (def.options ?? []).find((option) => containsWords(option, said) && containsWords(said, option));

/** Sem o filtro de lista cujo valor não existe. Se era o único critério, o valor vira texto de busca. `null` = todos existem. */
function withoutUnknownOptions(args: CatalogSearchArgs, fields: FieldDef[]): CatalogSearchArgs | null {
  const unknown: string[] = [];
  const kept = (args.filters?.fieldFilters ?? []).filter(({ key, value }) => {
    const def = fields.find((d) => d.key === key && (d.type === "select" || d.type === "multiselect"));
    if (!def || value === undefined) return true;
    const missing = (Array.isArray(value) ? value : [value]).filter((x) => !(def.options ?? []).some((option) => foldFieldText(option) === foldFieldText(String(x))));
    unknown.push(...missing.map(String));
    return missing.length === 0;
  });
  if (unknown.length === 0) return null;
  const rest = withFilters(args, { ...args.filters, fieldFilters: kept });
  return rest.query || rest.filters ? rest : { ...rest, query: unknown.join(" ") };
}

/**
 * A categoria pedida não trouxe nada: o que procurar no lugar. No ramo que classifica por campo, "Apartamento" é uma opção de
 * "Tipo"; senão, uma palavra do nome; por fim, sem ela, se sobra texto ou característica (`loose`: a IA confere o que veio). Só
 * preço ou situação não bastam: "sabonetes até R$ 20" viraria qualquer coisa até R$ 20.
 */
function withoutCategory(args: CatalogSearchArgs, fields: FieldDef[]): { args: CatalogSearchArgs; loose?: true }[] {
  const { category, ...filters } = args.filters ?? {};
  if (!category) return [];
  const rest = withFilters(args, filters);
  const already = new Set((filters.fieldFilters ?? []).map((f) => f.key));
  const def = filterFields(fields).find((d) => (d.type === "select" || d.type === "multiselect") && !already.has(d.key) && sameOption(d, category));
  const byField = def && withFilters(args, { ...filters, fieldFilters: [...(filters.fieldFilters ?? []), { key: def.key, op: "eq", value: sameOption(def, category)! }] });
  return [
    ...(byField ? [{ args: byField }] : []),
    ...(rest.query ? [] : [{ args: { ...rest, query: category } }]),
    ...(rest.query || filters.fieldFilters?.length ? [{ args: rest, loose: true as const }] : []),
  ];
}

type Searched = { problem?: string; products: readonly unknown[]; partial?: boolean };

/**
 * A consulta do modelo e, antes de responder vazio, as que ela queria dizer. Só depende do que ele escreveu e do que a IA vê:
 * categoria que não existe e categoria só de item de gestão dão o mesmo caminho e a mesma resposta. Procura que não leu o
 * catálogo todo não é refeita. `corrected`: a opção inexistente já voltou explicada uma vez; agora ela sai da consulta.
 */
export async function searchWithFallback<R extends Searched>(
  parsed: Extract<ParsedSearch, { ok: true }>,
  fields: FieldDef[],
  corrected: boolean,
  search: (args: CatalogSearchArgs) => Promise<R>,
): Promise<{ result: R; args: CatalogSearchArgs; loose: boolean }> {
  let args = parsed.args;
  let loose = false;
  if (corrected && parsed.known) {
    args = parsed.known;
    loose = true;
  }
  let result = await search(args);
  const isEmpty = () => result.problem === undefined && result.products.length === 0 && !result.partial;
  if (!isEmpty()) return { result, args, loose };
  const first = { result, args, loose: false };
  for (const next of withoutCategory(args, fields)) {
    result = await search(next.args);
    if (result.problem === undefined && result.products.length > 0) return { result, args: next.args, loose: loose || next.loose === true };
  }
  return first;
}

/** O motivo da recusa que vai ao modelo: opções e rótulos com os nomes que ele conhece, sem valor em dinheiro. */
function problemForModel(message: string, defs: FieldDef[]): string {
  const renamed = defs
    .flatMap((def) => (def.options ?? []).map((option, i) => ({ option, name: modelOptions(def.options ?? [])[i] })))
    .filter(({ option, name }) => option !== name)
    .sort((a, b) => b.option.length - a.option.length)
    .reduce((out, { option, name }) => out.split(option).join(name), message);
  return stripMoney(renamed);
}

// ── Seleção no servidor ─────────────────────────────────────────────────────

/** A categoria como está no cadastro ou como o modelo a vê (sem valor em dinheiro). */
const inCategory = (stored: string, wanted: string) =>
  containsWords(stored, wanted) || (wanted.includes("[valor]") && foldForSearch(stripMoney(stored)).trim() === foldForSearch(wanted).trim());

/**
 * Filtros do modelo prontos para `searchVisibleItems`/`listVisibleItems`, ou o motivo da recusa em texto. `aiOnly`:
 * campo que a IA não vê não serve de filtro (ela descobriria o valor filtrando). A categoria casa por palavra, sem
 * acento nem plural: o modelo não conhece a grafia do cadastro.
 */
export async function attendantSelection(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">,
  filters: CatalogItemFilters,
  now: number | undefined,
): Promise<{ select: ItemSelection; problem?: undefined } | { problem: string }> {
  const { category, ...rest } = filters;
  if (rest.fieldFilters?.length) {
    const defs = await loadFieldDefs(ctx, organizationId);
    const checked = validateFieldFilters(defs, rest.fieldFilters, { aiOnly: true });
    if (!checked.ok) return { problem: problemForModel(checked.errors.map((e) => e.message).join("; "), defs) };
  }
  try {
    const base = await resolveItemFilters(ctx, organizationId, rest, now);
    return {
      select: {
        ...base,
        accept: (item) => (!category || inCategory(item.category ?? "", category)) && (base.accept?.(item) ?? true),
      },
    };
  } catch (e) {
    if (e instanceof ConvexError) return { problem: String(e.data) };
    throw e;
  }
}
