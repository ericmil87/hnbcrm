// OpenAPI do Catálogo: rotas /api/v1/catalog/*, mescladas em `openapiSpec.ts`. Montado como OBJETO (sem escape de aspas);
// `openapiSpec.test.ts` confere que cada operação daqui tem a entrada correspondente em `ROUTE_PERMISSIONS` e vice-versa.

type Json = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const resp = (name: "BadRequest" | "Unauthorized" | "Forbidden" | "InternalError") => ({ $ref: `#/components/responses/${name}` });
const ok = (description: string, schema: Json) => ({ description, content: { "application/json": { schema } } });
const str = (description: string, extra: Json = {}) => ({ type: "string", description, ...extra });
const int = (description: string, extra: Json = {}) => ({ type: "integer", description, ...extra });
const bool = (description: string, extra: Json = {}) => ({ type: "boolean", description, ...extra });
const orNull = (schema: Json) => ({ ...schema, type: [schema.type, "null"] });
const texts = (description: string, maxItems: number) => ({ type: "array", items: { type: "string" }, maxItems, description });
const q = (name: string, description: string, schema: Json = { type: "string" }) => ({ name, in: "query", required: false, description, schema });
const body = (properties: Json, required: string[] = []) => ({
  required: true,
  content: { "application/json": { schema: { type: "object", ...(required.length ? { required } : {}), properties, additionalProperties: false } } },
});
const errors = { "400": resp("BadRequest"), "401": resp("Unauthorized"), "403": resp("Forbidden"), "500": resp("InternalError") };
const NOT_FOUND = {
  "404": {
    description: "O mesmo corpo para item inexistente, de outra organização ou que a chave não pode ver",
    content: { "application/json": { schema: { type: "object", properties: { error: { type: "string", example: "Produto não encontrado" }, code: { type: "integer", example: 404 } } } } },
  },
};
const IDEMPOTENCY_409 = { "409": { description: "Idempotency-Key reutilizada com outro corpo (code idempotency_key_reused) ou ainda em andamento (code idempotency_in_progress)" } };
const IDEMPOTENCY_HEADER = {
  name: "Idempotency-Key", in: "header", required: false,
  schema: { type: "string", minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" },
  description: "Opcional. Mesma chave + mesmo corpo em 24 h devolve a primeira resposta (replayed: true) sem gravar de novo.",
};

const AVAILABILITY = { type: "string", enum: ["available", "unavailable", "reserved", "on_request"] };
const VISIBILITY = { type: "string", enum: ["team", "admins"] };
const ITEM_TYPE = { type: "string", enum: ["product", "service"] };
const PRICE_MODE = { type: "string", enum: ["fixed", "from", "on_quote"] };
const FIELD_VALUES = {
  type: "object",
  additionalProperties: true,
  description: "Campos do ramo por chave (GET /catalog/fields). Número, sim/não, data AAAA-MM-DD, texto ou lista de opções, conforme o tipo; null apaga.",
};
const ATTRIBUTE = { type: "object", required: ["name", "value"], properties: { name: { type: "string" }, value: { type: "string" } } };
const VARIANT = { type: "object", required: ["name"], properties: { name: { type: "string" }, code: { type: "string" }, priceCents: { type: "integer" }, quantity: { type: "integer" }, availability: { type: "string", enum: ["available", "unavailable", "reserved", "on_request"] } } };

/** Identificação do item no corpo: exatamente um dos três. */
const REF_BODY = {
  id: str("Id do item"),
  code: str("Código do item"),
  externalCode: str("Código do item no sistema externo"),
};
const REF_RULE = "Identifique o item por exatamente um de id, code ou externalCode.";

const WRITABLE: Json = {
  name: str("Nome", { maxLength: 200 }),
  description: str("Descrição", { maxLength: 4000 }),
  brand: str("Marca", { maxLength: 80 }),
  category: str("Categoria", { maxLength: 80 }),
  aliases: texts("Outros nomes pelos quais o cliente chama o item", 20),
  tags: texts("Etiquetas", 20),
  itemType: { ...ITEM_TYPE, description: "Padrão product" },
  priceMode: { ...PRICE_MODE, description: "fixed (padrão); from = a partir de; on_quote = sob consulta, sem valor" },
  priceCents: int("Preço em centavos na moeda da organização; dispensado em on_quote", { minimum: 0 }),
  compareAtPriceCents: orNull(int("Preço de, em centavos; maior que priceCents. null apaga", { minimum: 0 })),
  availability: { ...AVAILABILITY, description: "Situação. Com quantity 0, available vira unavailable" },
  quantity: orNull(int("Quantidade; null tira o controle de quantidade", { minimum: 0, maximum: 999999 })),
  visible: bool("false = arquivado: o atendente de IA e o envio não usam"),
  fields: FIELD_VALUES,
  attributes: { type: "array", items: ATTRIBUTE, maxItems: 30 },
  variants: { type: "array", items: VARIANT, maxItems: 100 },
  visibility: { ...VISIBILITY, description: "team = toda a equipe; admins = só o responsável e a gestão" },
};
const SINGLE_ONLY: Json = {
  availabilityNote: str("Observação da disponibilidade (interna)"),
  link: str("Endereço https do item"),
  ownerMemberId: orNull(str("Responsável (GET /team-members); null = da empresa. Padrão: da empresa para catalog: edit_all; o membro da chave para edit_own")),
  imageUrls: texts("A lista INTEIRA de fotos, na ordem. Cada endereço novo é baixado (JPG, PNG ou WebP, até 5 MB) e guardado; o que o item já tem fica. Foto que falha vira photoWarnings e o item é salvo", 10),
};
const PHOTO_WARNINGS = {
  type: "array",
  description: "Fotos que não puderam ser guardadas; o item foi salvo sem elas",
  items: { type: "object", properties: { url: { type: "string" }, message: { type: "string" } } },
};
const SAVED = {
  type: "object",
  properties: { success: { type: "boolean" }, id: { type: "string" }, code: { type: "string" }, photoWarnings: PHOTO_WARNINGS },
};

export const CATALOG_ITEMS_TAG = {
  name: "Catálogo",
  description:
    "Produtos, serviços, imóveis, veículos ou o que a organização cadastra (módulo opcional). Com o módulo desligado toda rota responde 403, como se a chave não tivesse a categoria catalog. Preços em centavos.",
};

export const CATALOG_ITEMS_SCHEMAS: Record<string, Json> = {
  CatalogItemSummary: {
    type: "object",
    properties: {
      id: { type: "string" },
      code: { type: "string" },
      externalCode: { type: "string" },
      name: { type: "string" },
      brand: { type: "string" },
      category: { type: "string" },
      itemType: ITEM_TYPE,
      priceMode: PRICE_MODE,
      priceCents: int("Preço do cadastro"),
      compareAtPriceCents: int("Preço de"),
      currentPriceCents: int("Preço que vale agora (considera o preço agendado)"),
      availability: AVAILABILITY,
      quantity: int("Ausente = sem controle de quantidade"),
      availabilityNote: { type: "string" },
      availabilityUpdatedAt: { type: "number" },
      visible: bool("false = arquivado"),
      visibility: VISIBILITY,
      owner: { type: "object", description: "Ausente = item da empresa", properties: { id: { type: "string" }, name: { type: "string" } } },
      canEdit: bool("Esta chave pode alterar o item"),
      canSetAvailability: bool("Esta chave pode mudar a disponibilidade (por chave, só quem pode alterar o item)"),
      tags: { type: "array", items: { type: "string" } },
      fields: FIELD_VALUES,
      imageUrl: str("Primeira foto"),
      variantCount: { type: "integer" },
      createdAt: { type: "number" },
      updatedAt: { type: "number" },
    },
  },
  CatalogItem: {
    allOf: [
      ref("CatalogItemSummary"),
      {
        type: "object",
        properties: {
          aliases: { type: "array", items: { type: "string" } },
          description: { type: "string" },
          imageUrls: { type: "array", items: { type: "string" } },
          attributes: { type: "array", items: ATTRIBUTE },
          variants: { type: "array", items: VARIANT },
          link: { type: "string" },
          scheduledPrices: {
            type: "array",
            items: {
              type: "object",
              properties: { priceCents: { type: "integer" }, startsAt: { type: "number" }, endsAt: { type: "number" }, label: { type: "string" }, status: { type: "string", enum: ["ended", "active", "upcoming"] } },
            },
          },
          nextPriceChangeAt: { type: "number" },
          fieldDetails: {
            type: "array",
            description: "Os campos do ramo com nome, tipo e texto pronto, inclusive os sem valor",
            items: { type: "object", properties: { key: { type: "string" }, label: { type: "string" }, type: { type: "string" }, unit: { type: "string" }, value: {}, text: { type: "string" } } },
          },
          attachments: {
            type: "array",
            items: { type: "object", properties: { fileId: { type: "string" }, name: { type: "string" }, mimeType: { type: "string" }, size: { type: "integer" }, url: { type: ["string", "null"] } } },
          },
          openFlags: int("Sinalizações em aberto"),
        },
      },
    ],
  },
};

const path = (method: "get" | "post", permission: string, op: Json): Json => ({
  [method]: { tags: ["Catálogo"], ...op, description: `${String(op.description)} Requer permissão ${permission} na chave de API.` },
});

export const CATALOG_ITEMS_PATHS: Record<string, Json> = {
  "/api/v1/catalog/items": path("get", "catalog: view", {
    summary: "Listar e buscar itens",
    operationId: "listCatalogItems",
    description:
      "Sem q: lista por nome, paginada. Uma página pode vir curta ou VAZIA com hasMore: true (filtro sem índice, faixa de gestão): siga nextCursor até hasMore: false, sem mudar os filtros. Com q: até 50 itens por relevância (nome, código, marca, apelidos; corrige erro de digitação), sem cursor. Inclui os arquivados: use visible=true para tirá-los. Item que a chave não pode ver não aparece. Parâmetro desconhecido = 400.",
    parameters: [
      q("q", "Texto da busca"),
      q("view", "all (padrão), company (sem responsável), mine (do membro da chave) ou management (visibilidade admins)", { type: "string", enum: ["all", "company", "mine", "management"] }),
      q("category", "Categoria exata"),
      q("brand", "Marca exata"),
      q("tag", "Etiqueta (sem diferença de caixa e acento)"),
      q("missing", "Cadastro incompleto: o que falta", { type: "string", enum: ["foto", "categoria", "marca", "perfil"] }),
      q("availability", "Situação", AVAILABILITY),
      q("visible", "true = em uso; false = arquivados", { type: "boolean" }),
      q("itemType", "Tipo", ITEM_TYPE),
      q("minPriceCents", "Preço vigente mínimo (itens sem preço fixo ficam de fora)", { type: "integer", minimum: 0 }),
      q("maxPriceCents", "Preço vigente máximo", { type: "integer", minimum: 0 }),
      q("fieldFilters", 'JSON com filtros dos campos do ramo filtráveis, todos precisam valer: [{"key":"quartos","op":"gte","value":2}]. op: eq, in, gte, lte, between, is_true, is_false'),
      q("limit", "Itens por página (padrão 50, máximo 200; na busca, 50)", { type: "integer", default: 50, minimum: 1, maximum: 200 }),
      q("cursor", "nextCursor da página anterior"),
    ],
    responses: {
      "200": ok("Página de itens", {
        type: "object",
        properties: { items: { type: "array", items: ref("CatalogItemSummary") }, hasMore: { type: "boolean" }, nextCursor: { type: ["string", "null"] } },
      }),
      ...errors,
    },
  }),
  "/api/v1/catalog/items/get": path("get", "catalog: view", {
    summary: "Obter um item",
    operationId: "getCatalogItem",
    description: `Ficha completa. ${REF_RULE}`,
    parameters: [q("id", "Id do item"), q("code", "Código"), q("externalCode", "Código no sistema externo")],
    responses: { "200": ok("Item", { type: "object", properties: { item: ref("CatalogItem") } }), ...errors, ...NOT_FOUND },
  }),
  "/api/v1/catalog/fields": path("get", "catalog: view", {
    summary: "Campos do ramo e o que a chave pode fazer",
    operationId: "listCatalogFields",
    description: "Leia antes de cadastrar: chaves, tipos, opções e obrigatoriedade dos campos do ramo, como a organização chama o item e as permissões efetivas desta chave no catálogo.",
    responses: {
      "200": ok("Campos ativos, na ordem da tela", {
        type: "object",
        properties: {
          fields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string" },
                label: { type: "string" },
                type: { type: "string", enum: ["text", "number", "boolean", "date", "select", "multiselect"] },
                options: { type: "array", items: { type: "string" } },
                unit: { type: "string" },
                required: { type: "boolean" },
                filterable: bool("Aceita fieldFilters"),
                aiVisible: bool("O atendente de IA recebe o valor"),
              },
            },
          },
          itemLabels: { type: "object", properties: { singular: { type: "string" }, plural: { type: "string" } } },
          access: {
            type: "object",
            properties: {
              canWrite: bool("Pode cadastrar ou alterar ao menos os próprios itens"),
              canEditAll: bool("Altera o item de qualquer pessoa"),
              canManage: { type: "boolean" },
              canImport: { type: "boolean" },
              canExport: { type: "boolean" },
              seesManagement: bool("Vê os itens admins de todos"),
              allowedNewItem: {
                type: "object",
                description: "Visibilidades que esta chave pode usar num item novo em nome próprio (own) e da empresa (company); lista vazia = não cadastra assim",
                properties: { own: { type: "array", items: VISIBILITY }, company: { type: "array", items: VISIBILITY } },
              },
            },
          },
        },
      }),
      ...errors,
    },
  }),
  "/api/v1/catalog/items/create": path("post", "catalog: edit_own", {
    summary: "Cadastrar item",
    operationId: "createCatalogItem",
    description:
      "Sem code, o código sai do nome e da marca (repetir o mesmo nome é recusado: use upsert para sincronizar). Cobra os campos do ramo obrigatórios. edit_own cadastra só em nome próprio, se a organização permitir. Membro de IA nunca cadastra (403). Campo desconhecido = 400. 503 = muitas gravações ao mesmo tempo: nada foi gravado, repita (vale para as demais rotas de escrita).",
    parameters: [IDEMPOTENCY_HEADER],
    requestBody: body(
      { code: str("Código; único na organização", { maxLength: 80 }), externalCode: str("Código no sistema externo; único na organização", { maxLength: 80 }), ...WRITABLE, ...SINGLE_ONLY, idempotencyKey: str("Alternativa ao cabeçalho Idempotency-Key") },
      ["name"],
    ),
    responses: { "201": ok("Criado", SAVED), ...errors, ...IDEMPOTENCY_409 },
  }),
  "/api/v1/catalog/items/update": path("post", "catalog: edit_own", {
    summary: "Alterar item",
    operationId: "updateCatalogItem",
    description: `Só os campos enviados mudam; null apaga (menos em name, priceCents, itemType, priceMode, availability e visible). ${REF_RULE} Para trocar os códigos use newCode e newExternalCode. fields é mesclado com o gravado. Com imageUrls em que NENHUMA foto pôde ser usada, o item mantém as que tinha.`,
    requestBody: body({ ...REF_BODY, newCode: str("Código novo", { maxLength: 80 }), newExternalCode: orNull(str("Código externo novo; null apaga", { maxLength: 80 })), ...WRITABLE, ...SINGLE_ONLY }),
    responses: { "200": ok("Alterado", SAVED), ...errors, ...NOT_FOUND },
  }),
  "/api/v1/catalog/items/availability": path("post", "catalog: edit_own", {
    summary: "Mudar disponibilidade, quantidade ou observação",
    operationId: "setCatalogItemAvailability",
    description: `${REF_RULE} Envie ao menos um dos outros campos. Sem availability: quantity 0 torna o item unavailable; quantity maior que 0 num item que estava zerado NÃO o reabre sozinho (needsReopenConfirm: true; repita com reopen: true). Pela API só muda quem pode ALTERAR o item (canSetAvailability): o atalho da equipe para mudar a disponibilidade vale só no aplicativo.`,
    requestBody: body({
      ...REF_BODY,
      availability: AVAILABILITY,
      quantity: orNull(int("null tira o controle de quantidade", { minimum: 0, maximum: 999999 })),
      note: orNull(str("Observação interna; null ou vazio apaga")),
      reopen: bool("Volta para available um item que ficou sem estoque"),
      confirm: bool("Confirma que a situação continua valendo, sem mudar nada"),
    }),
    responses: {
      "200": ok("Situação depois da chamada", {
        type: "object",
        properties: {
          success: { type: "boolean" }, id: { type: "string" }, code: { type: "string" }, availability: AVAILABILITY,
          quantity: { type: "integer" }, note: { type: "string" }, changed: { type: "boolean" }, needsReopenConfirm: { type: "boolean" },
        },
      }),
      ...errors,
      ...NOT_FOUND,
    },
  }),
  "/api/v1/catalog/items/upsert": path("post", "catalog: edit_own", {
    summary: "Criar ou atualizar em lote",
    operationId: "upsertCatalogItems",
    description:
      "Até 100 itens. Cada linha acha o item por externalCode e, sem ele, por code (um dos dois é obrigatório); achou, atualiza só o que veio; não achou, cria (name e priceCents obrigatórios; sem code, o código fica igual ao externalCode). null apaga em brand, category, description, compareAtPriceCents, aliases, tags, attributes, variants e quantity. Linha recusada vai em errors e não derruba as outras. dryRun: true só confere e conta. imageUrls guarda o ENDEREÇO https (não baixa; para baixar use create ou update). Não aceita availabilityNote, link nem responsável por linha, e não cobra campo do ramo obrigatório.",
    parameters: [IDEMPOTENCY_HEADER],
    requestBody: body(
      {
        items: {
          type: "array", minItems: 1, maxItems: 100,
          items: {
            type: "object",
            additionalProperties: false,
            properties: { code: str("Código"), externalCode: str("Código no sistema externo"), ...WRITABLE, imageUrls: texts("Endereços https das fotos", 10) },
          },
        },
        dryRun: bool("Padrão false: grava. true confere sem gravar e não usa a Idempotency-Key", { default: false }),
        ownerMemberId: orNull(str("Responsável dos itens CRIADOS; null = da empresa")),
        visibility: { ...VISIBILITY, description: "Visibilidade dos itens CRIADOS cuja linha não diz" },
        idempotencyKey: str("Alternativa ao cabeçalho Idempotency-Key"),
      },
      ["items"],
    ),
    responses: {
      "200": ok("Resultado; index é a posição em items", {
        type: "object",
        properties: {
          success: { type: "boolean" },
          dryRun: { type: "boolean" },
          created: { type: "integer" },
          updated: { type: "integer" },
          unchanged: { type: "integer" },
          items: { type: "array", items: { type: "object", properties: { index: { type: "integer" }, outcome: { type: "string", enum: ["created", "updated", "unchanged"] }, id: str("Ausente no item novo de uma prévia") } } },
          errors: { type: "array", items: { type: "object", properties: { index: { type: "integer" }, message: { type: "string" } } } },
        },
      }),
      ...errors,
      ...IDEMPOTENCY_409,
    },
  }),
  "/api/v1/catalog/items/archive": path("post", "catalog: edit_own", {
    summary: "Arquivar ou restaurar item",
    operationId: "archiveCatalogItem",
    description: `Arquivar = visible: false: o item sai do atendente de IA e do envio, continua na lista e volta com archived: false. Repetir não grava nada (changed: false). A API não exclui itens. ${REF_RULE}`,
    requestBody: body({ ...REF_BODY, archived: bool("Padrão true; false restaura", { default: true }) }),
    responses: {
      "200": ok("Estado depois da chamada", { type: "object", properties: { success: { type: "boolean" }, id: { type: "string" }, code: { type: "string" }, archived: { type: "boolean" }, changed: { type: "boolean" } } }),
      ...errors,
      ...NOT_FOUND,
    },
  }),
  "/api/v1/catalog/items/flag": path("post", "catalog: view", {
    summary: "Sinalizar item",
    operationId: "flagCatalogItem",
    description: `Avisa o responsável pelo item (ou a gestão) de que algo está errado; não altera o item. Basta ver o item, inclusive com membro de IA; chave somente leitura não. Repetir o mesmo motivo com a sinalização em aberto devolve a que já existe (created: false). ${REF_RULE}`,
    requestBody: body({ ...REF_BODY, reason: { type: "string", enum: ["price", "availability", "photo", "info", "other"] }, note: str("O que está errado") }, ["reason"]),
    responses: {
      "200": ok("Sinalização", { type: "object", properties: { success: { type: "boolean" }, id: { type: "string" }, flagId: { type: "string" }, created: { type: "boolean" } } }),
      ...errors,
      ...NOT_FOUND,
    },
  }),
};
