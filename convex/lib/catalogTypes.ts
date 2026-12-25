// Catálogo modular: validadores, tipos e limites compartilhados. Só `convex/values`: o `schema.ts` importa daqui
// (e reexporta o que já era importado dele); por isso este arquivo NUNCA importa `schema` nem `_generated`.
import { v, type Infer } from "convex/values";

// ── Limites ───────────────────────────────────────────────────────────────

export const MAX_SCHEDULED_PRICES = 5;
export const MAX_ATTACHMENTS = 5;
/** Campos do ramo por organização, contando os arquivados. */
export const MAX_FIELD_DEFS = 60;
export const MAX_FIELD_OPTIONS = 100;
export const MAX_ITEMS_PER_ORG = 10_000;
/** Sinalizações por item (abertas e resolvidas): cabe na transação que exclui o item. */
export const MAX_FLAGS_PER_ITEM = 50;
/** Fonte única dos limites de texto do módulo: ninguém repete o número. */
export const CATALOG_TEXT_LIMITS = {
  fieldLabel: 80,
  fieldUnit: 20,
  fieldOption: 80,
  fieldText: 500,
  availabilityNote: 200,
  flagNote: 500,
  priceLabel: 80,
  itemLabel: 40,
  link: 2000,
} as const;

// ── Item ──────────────────────────────────────────────────────────────────

/** Filtro por um campo do ramo (lista, busca, atendente e exportação). Regras em `catalogFieldValues.ts`. */
export const catalogFieldFilterValidator = v.object({
  key: v.string(),
  op: v.union(
    v.literal("eq"),
    v.literal("in"),
    v.literal("gte"),
    v.literal("lte"),
    v.literal("between"),
    v.literal("is_true"),
    v.literal("is_false"),
  ),
  // `is_true`/`is_false` sem valor; `between` = [mínimo, máximo]; `in` = lista; os demais, um valor.
  value: v.optional(v.union(v.string(), v.number(), v.boolean(), v.array(v.union(v.string(), v.number())))),
});
export type CatalogFieldFilter = Infer<typeof catalogFieldFilterValidator>;

/** Abas da lista (`visibleScopeRanges`): tudo o que vê, sem dono, os próprios, os de gestão. */
export const catalogViewValidator = v.union(v.literal("all"), v.literal("company"), v.literal("mine"), v.literal("management"));
export type CatalogViewArg = Infer<typeof catalogViewValidator>;

/** Quem enxerga o item. Ausente = `team`. `private` é da Entrega 2: o schema aceita, toda mutation recusa. */
export const catalogVisibilityValidator = v.union(v.literal("team"), v.literal("admins"), v.literal("private"));
export type CatalogVisibility = Infer<typeof catalogVisibilityValidator>;
/** Níveis que podem ser gravados hoje. A Entrega 2 acrescenta `private` aqui. */
export const WRITABLE_VISIBILITIES: readonly CatalogVisibility[] = ["team", "admins"];

/** Palavras de item da equipe que o atendente usa (`visible`) ou que está oculto (`hidden`). */
export const catalogWordScopeValidator = v.union(v.literal("visible"), v.literal("hidden"));
export type CatalogWordScope = Infer<typeof catalogWordScopeValidator>;
/** `management` = conta no total da organização, e as palavras dele não vão a lugar nenhum. */
export const catalogCountedAsValidator = v.union(v.literal("visible"), v.literal("hidden"), v.literal("management"));
export type CatalogCountedAs = Infer<typeof catalogCountedAsValidator>;

/** Categoria, marca ou etiqueta em uso e em quantos itens (`catalogFacets`). */
export const catalogFacetValueValidator = v.object({ value: v.string(), count: v.number() });
export type CatalogFacetValue = Infer<typeof catalogFacetValueValidator>;

/** `reserved`: não está à venda agora, mas o atendente diz "reservado" (e não "indisponível"). */
export const catalogAvailabilityValidator = v.union(
  v.literal("available"),
  v.literal("reserved"),
  v.literal("unavailable"),
  v.literal("on_request"),
);
export type CatalogAvailability = Infer<typeof catalogAvailabilityValidator>;

/** Pode entrar num pedido ou numa recomendação. */
export function isSellable(availability: CatalogAvailability): boolean {
  return availability === "available" || availability === "on_request";
}

export const catalogAttachmentValidator = v.object({
  fileId: v.id("files"),
  name: v.string(),
  mimeType: v.string(),
  size: v.number(),
});
export type CatalogAttachment = Infer<typeof catalogAttachmentValidator>;

/**
 * Preço com vigência: vale em `startsAt <= agora < endsAt` (ms); sem `endsAt`, vale até ser retirado.
 * A faixa troca só o VALOR (`priceCents`): a forma (`priceMode`) continua a do item, e item sob consulta não tem faixa.
 */
export const catalogScheduledPriceValidator = v.object({
  priceCents: v.number(),
  startsAt: v.number(),
  endsAt: v.optional(v.number()),
  label: v.optional(v.string()),
});
export type CatalogScheduledPrice = Infer<typeof catalogScheduledPriceValidator>;

// ── Campos do ramo ────────────────────────────────────────────────────────

/** Os mesmos seis tipos de `fieldDefinitions` (lead e contato), declarados aqui para não acoplar os dois módulos. */
export const catalogFieldTypeValidator = v.union(
  v.literal("text"),
  v.literal("number"),
  v.literal("boolean"),
  v.literal("date"),
  v.literal("select"),
  v.literal("multiselect"),
);
export type CatalogFieldType = Infer<typeof catalogFieldTypeValidator>;

/**
 * Valor guardado em `catalogItems.fields[key]`, por tipo do campo: text/select = string; number = number;
 * boolean = boolean; multiselect = lista de strings; date = string "AAAA-MM-DD" (dia do calendário, sem fuso;
 * a ordem alfabética é a cronológica). Campo sem valor = chave ausente (nunca `null` nem "").
 */
export const catalogFieldValueValidator = v.union(v.string(), v.number(), v.boolean(), v.array(v.string()));
export type CatalogFieldValue = Infer<typeof catalogFieldValueValidator>;
export const catalogFieldsValidator = v.record(v.string(), catalogFieldValueValidator);
export type CatalogFields = Infer<typeof catalogFieldsValidator>;

/** O que o cliente manda ao gravar os campos: mescla com o que o item tem; `null`, "" ou `[]` remove a chave. */
export const catalogFieldsInputValidator = v.record(
  v.string(),
  v.union(v.string(), v.number(), v.boolean(), v.array(v.string()), v.null()),
);

/** Chave de campo: letra minúscula, depois letras, números e `_` (o Convex recusa chave iniciada em `$` ou `_`). */
export const CATALOG_FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;

// ── Sinalizações ──────────────────────────────────────────────────────────

export const catalogFlagReasonValidator = v.union(
  v.literal("price"),
  v.literal("availability"),
  v.literal("photo"),
  v.literal("info"),
  v.literal("other"),
);
export type CatalogFlagReason = Infer<typeof catalogFlagReasonValidator>;
export const catalogFlagStatusValidator = v.union(v.literal("open"), v.literal("resolved"));
export type CatalogFlagStatus = Infer<typeof catalogFlagStatusValidator>;
/** "Corrigi" ou "está certo". */
export const catalogFlagResolutionValidator = v.union(v.literal("fixed"), v.literal("correct"));
export type CatalogFlagResolution = Infer<typeof catalogFlagResolutionValidator>;

// ── Configurações da organização (`organizations.settings.catalog`) ───────

export const catalogTemplateValidator = v.union(
  v.literal("imobiliaria"),
  v.literal("clinica"),
  v.literal("hospedagem"),
  v.literal("servicos"),
  v.literal("loja"),
  v.literal("outro"),
);
export type CatalogTemplate = Infer<typeof catalogTemplateValidator>;

export const catalogLabelsValidator = v.object({ singular: v.string(), plural: v.string() });

/**
 * Tudo opcional; leia sempre por `catalogSettingsOf` (lib/catalogSettings.ts). `released` ausente = NÃO liberado, e
 * só função de plataforma/ops grava, igual a `blocked` (que vence `released`). Os dois só decidem quem pode LIGAR o módulo
 * (`lib/catalogRelease.ts`): organização com `modules.catalog` ligado e sem este objeto existe e continua ligada.
 */
export const orgCatalogSettingsValidator = v.object({
  released: v.optional(v.boolean()),
  blocked: v.optional(v.boolean()),
  labels: v.optional(catalogLabelsValidator),
  template: v.optional(catalogTemplateValidator),
  memberItems: v.optional(
    v.object({
      enabled: v.optional(v.boolean()),
      allowAdmins: v.optional(v.boolean()),
      allowTeam: v.optional(v.boolean()),
      defaultVisibility: v.optional(v.union(v.literal("team"), v.literal("admins"))),
      teamUpdatesAvailability: v.optional(v.boolean()),
    }),
  ),
  extensions: v.optional(v.object({ shop: v.optional(v.boolean()) })),
  aiSharesQuantity: v.optional(v.boolean()),
});
export type OrgCatalogSettings = Infer<typeof orgCatalogSettingsValidator>;
