# Catálogo modular (módulo `catalog`)

Catálogo genérico por organização. Serve a qualquer ramo: loja, clínica, imobiliária, correspondente bancário, oficina. O que muda de um ramo para outro vai para campos próprios (`fields`), atributos livres e vocabulário da empresa, não para colunas novas. O Atendente IA responde sobre produtos, serviços e preços sem que o modelo escreva valores; a equipe usa o mesmo cadastro na conversa, na aba Pedidos, na importação e na API.

## Estado atual

Versão de entrada: v0.99.0 (23/12/2026). O módulo chega desligado e sem liberação em todas as organizações (ver "Módulo e liberação").

| Parte | Situação |
|---|---|
| Cadastro, módulo, busca, importação e exportação em planilha | Pronto |
| Tela `/app/catalogo`: produtos, filtros, edição rápida, massa, categorias e marcas, fotos, combinações, perfil, pedidos | Pronto |
| Atendente IA (runtime e simulador) | Pronto; em uso real em uma loja, por WhatsApp (QR code) com resposta automática |
| Fotos, balões, total e pedido guardado | Pronto; pedido guardado e combinações ainda pouco usados em canal real |
| Campos do ramo, modelos de ramo, disponibilidade com histórico, sinalizações, preço com vigência | Pronto |
| Extensão Loja (pedidos, recomendação, combinações, perfil) | Pronto; liga pela regra `shopExtensionOn` |
| API REST e webhooks `catalog.item.*` / `catalog.items.imported` | Pronto |
| MCP (`crm_catalog_*`, ver `api.md`) | Pronto no código; pacote 0.10.0 ainda não publicado |
| Sincronização externa | Não existe (a aba "Integrações" só anuncia) |
| Estoque; foto por variação | Fora do escopo |
| Item privado, copiloto, agenda, item de interesse no lead | Próxima entrega (ver "Limites conhecidos") |

## Visão geral

```
planilha / tela / API / MCP ──► porta de acesso (lib/catalogAccess.ts) ──► openItemWrites (lib/catalogItemStore.ts) ──► catalogItems
                                                                                                                      │
fala do cliente ──► pré-busca do servidor ──► visão SEM valores ──► modelo ──► texto com marcadores                   │
                    (ou tool consultarCatalogo)                                   │                                   │
                                          renderCatalogReply (preços do cadastro) ┘──► cliente / rascunho
```

## Módulo e liberação

- `settings.modules.catalog`: desligado por padrão, **sem gate de plano**, fora de `assertAnyModule`.
- Desligado: queries devolvem vazio ou `null`, mutations recusam (`assertModule`), o atendente não ganha ferramenta, bloco de prompt nem conferência, e o menu some. Desligar não apaga produtos.
- `organizations.settings.catalog` é lido por `catalogSettingsOf` (`lib/catalogSettings.ts`). `released` ausente = não liberado.
- **Quem pode ligar** (`canEnableCatalog`, `lib/catalogRelease.ts`, regra única): não bloqueada, modo diferente de `closed`, e liberada ou modo `all`. O modo global fica em `platformModuleReleases` (uma linha por módulo): `closed` (ninguém), `selected` (padrão sem documento: só `released`), `all` (qualquer uma). Por organização há três estados: `released`, `blocked` (`settings.catalog.blocked`, vence o modo e a liberação) e padrão. Muda no painel `/admin` (`platformModules.ts`) ou por ops.
- O gate vale só na transição desligado → ligado (`lib/orgModulesOps.ts`). Fechar o modo, retirar a liberação ou bloquear não desliga ninguém, e desligar nunca é recusado; quem desliga sem poder ligar não religa.
- **Modo `all` grava a liberação na organização** na mesma mutation que liga o módulo (`prepareCatalogActivation`: `released: true`, Loja desligada se nada foi escolhido, auditoria com `viaGlobalMode`). Assim as demais leituras olham só para a organização: atendente, busca e telas não leem `platformModuleReleases`, que só é lida ao ligar, em `orgModules.getModuleReleases` (na tela de Configurações, com o módulo ligado ou desligado), no `/admin` e em ops. Consequência: voltar para `selected` não tira a liberação de quem ligou enquanto o modo era `all`.
- Schema só aditivo (tabelas e campos novos; campos opcionais no item).

### Extensão Loja e `shopExtensionOn`

A Loja é a parte do catálogo voltada a venda com carrinho: `montarPedido`, `recomendarProdutos`, combinações, pedido guardado, aba Pedidos e o perfil de recomendação. Ela é uma extensão: a organização escolhe ligar ou não.

- **Regra única** (`shopExtensionOn`, `lib/catalogSettings.ts`): a escolha gravada vale. Sem escolha gravada, a Loja fica ligada quando o módulo está ligado e a organização ainda não foi liberada (`released !== true`). `shopExtensionRule` diz o motivo; `assertShopExtension` recusa.
- `catalogSettingsOf`, `getViewerAccess`, o atendente e a tela usam essa mesma função. Front e back têm teste de paridade.
- As funções públicas de pedidos, combinações e perfil conferem a extensão: query devolve vazio, mutation recusa. `catalog.applyProfiles` também confere e recusa.
- O que é só da Loja não aparece com a extensão desligada (`shopExtensionOff.test.tsx`).

## Modelo de dados

Tabela `catalogItems` (uma linha por item):

| Campo | Regra |
|---|---|
| `code` | Único por org; chave da reimportação. Sem código: `auto:<nome>--<marca>`; ver "Código automático". Sem código, a importação casa também com o sufixado que a pessoa vê; se ela vê mais de um, a linha é recusada (`AUTO_CODE_AMBIGUOUS`) em vez de escolher. `auto:…` digitado (`resolveTypedAutoCode`) responde igual para código livre e de item invisível; na edição, só o do próprio item. Código comum digitado continua recusando (unicidade) |
| `externalCode` | Opcional, ≤ 80; código do produto num sistema externo (ERP, loja). Único por org quando preenchido (`by_organization_and_external_code`). Fica fora do `searchText` salvo |
| `name` | Obrigatório, ≤ 200 |
| `aliases`, `tags` | ≤ 20 cada, sem repetidos (sem acento e caixa) |
| `brand`, `category` | ≤ 80 |
| `description` | ≤ 4.000; preserva quebras de linha |
| `priceCents` | Inteiro em centavos, na moeda da org |
| `compareAtPriceCents` | Só persiste quando maior que o preço |
| `availability` | `available` · `reserved` · `unavailable` · `on_request`. `reserved` não entra em pedido nem recomendação (`isSellable`), mas o atendente diz "reservado" |
| `visible` | Oculto não aparece para o atendente nem na busca padrão |
| `imageUrls` | ≤ 10, `https`; a primeira é a principal |
| `imageFiles` | Opcional: endereço ↔ arquivo das fotos enviadas pela tela |
| `attributes` | ≤ 30 pares nome/valor (o que varia por ramo) |
| `variants` | ≤ 100; nome único; `code`, `priceCents`, `availability`, `quantity` opcionais |
| `itemType` | Opcional: `service`; ausente = produto (o padrão não é gravado) |
| `priceMode` | Opcional: `from` ("A partir de") ou `on_quote` (sob consulta); ausente = fixo, que exige valor maior que 0 (`PRICE_REQUIRED`). Sob consulta grava `priceCents: 0` e apaga preço riscado e preços de variação; "a partir de" exige valor e não tem preço riscado |
| `sortName`, `searchText` | Derivados (sem acento) |
| `ownerMemberId`, `visibility`, `scopeKey` | Quem é dono e quem vê (ver "Quem vê e quem edita") |
| `fields` | Campos do ramo (ver "Campos do ramo") |
| `quantity`, `availabilityNote`, `availabilityUpdatedAt/By`, `availabilityCheckedAt` | Disponibilidade com carimbo (ver "Disponibilidade") |
| `link`, `attachments` | Cadastro completo: link e anexos (≤ 5) |
| `scheduledPrices` | Preços com vigência (≤ 5) |
| `countedAs` | Onde o item foi contado no vocabulário e nos totais; ausente = item anterior |

Outras tabelas do módulo:

- `catalogPairings` (índice `by_organization`): regras de combinação.
- `catalogOrders` (`by_organization`, `by_conversation`, `by_organization_and_status_and_updated`, `by_lead`): pedido guardado; sai com a conversa e com a exclusão do lead (`lib/leadCascade.ts`).
- `catalogProductSends` (fora do backup; apagada com a conversa e na purga): cada produto enviado pela equipe.
- `catalogOffers` (um por conversa e código; fora do backup; apagada com a conversa e na purga): ofertas da IA, para medir venda.
- `catalogFieldDefs`: campos do ramo (entra no backup).
- `catalogProfileTraits`: vocabulário de perfil (entra no backup e na purga).
- `catalogItemFlags`: sinalizações da equipe.
- `catalogImportRuns` e `catalogImportChanges`: desfazer de importação (fora do backup e do `BACKUP_TABLES`; limpas com a organização em `opsPurge.ts`).
- `catalogWords`: vocabulário da busca, uma linha por escopo e comprimento.
- `catalogTotals`: itens por organização.
- `catalogFacets`: opções de filtro (categorias, marcas, etiquetas).

`catalogWords`, `catalogTotals` e `catalogFacets` são derivadas dos itens e ficam fora do backup.

Índices de `catalogItems`: `by_organization`, `by_organization_and_code`, `by_organization_and_external_code`, `by_organization_and_sort_name`, `by_organization_and_scope_and_sort_name`, `by_organization_and_owner_and_scope_and_sort_name` e, para os filtros dentro do escopo, `by_organization_and_scope_and_category_and_sort_name`, `…_and_availability_and_sort_name` e `…_and_visible_and_sort_name`. Busca: `search_catalog` (filtros `organizationId`, `visible`, `scopeKey`, `ownerMemberId`).

### Código automático

- Item da equipe sem código: `auto:<nome>--<marca>`, sem sufixo. Item de gestão NUNCA fica com esse código puro: criado ou movido para a gestão, em qualquer caminho, `openItemWrites` lhe dá `auto:<nome>--<marca>~<6 aleatórios>` (`freeAutoCode`). Assim um item da equipe não colide com um que a pessoa não vê, e o sufixo não conta quantos existem.
- De volta à equipe, o item mantém o código que tem. Desfazer a importação que o moveu devolve o código de antes, se nenhum item o tomou. A tela ou planilha que ainda traz o código sem sufixo acha o mesmo item.
- Código que muda (ida para a gestão, recodificação, edição, desfazer) muda junto nas combinações que o citam (`lib/catalogPairingCodes.ts`, no `flush` de `openItemWrites`). Item de gestão segue citado, mas não é oferecido. Pedido em aberto guarda o código antigo e não acompanha.
- Sufixo numérico (`~2`) de planilha antiga, sem item com o código exato, vale como linha sem código. Upsert da REST sem preço (só estoque) com código `auto:` acha o item do mesmo jeito; se não acha, a recusa é `AUTO_CODE_UNKNOWN`, igual para item inexistente e invisível.
- `autoCodeBase` tira o sufixo (aleatório ou o numérico `~2` de item antigo); o sufixo não conta no limite de tamanho (`codeLimitOf`).
- Item de gestão anterior à regra é recodificado por `opsCatalog:internalRecodeManagementAutoCodes` (ver "Operação"). Até rodar, o item da equipe de mesmo nome recebe sufixo, o que denuncia o outro.

### `scopeKey` e regravação

- `scopeKey` (`lib/catalogScope.ts`): `team` (da equipe), `admins` (da gestão) ou `p:<dono>` (privado). Item privado é recusado por enquanto (`PRIVATE_NOT_AVAILABLE`). A chave de gestão não leva o dono, porque o índice de busca só filtra por igualdade; por isso um membro comum lê `admins` sempre junto do próprio `ownerMemberId`. As faixas saem prontas de `visibleScopeRanges` (`lib/catalogAccess.ts`).
- Regravação: formulário, massa, perfil e importação usam `db.replace`. `carriedItemFields(current)` leva os campos que `normalizeProduct` não conhece; sem isso, mudar o preço de um item de gestão o tornaria da equipe. `catalogContract.test.ts` falha se um campo novo ficar sem dono.

## Quem vê e quem edita

Porta única: `lib/catalogAccess.ts`. Toda função do catálogo abre por ela (`catalogAccessPort.test.ts` falha se uma função nova que toca `catalogItems` não passar por um carregador do visitante e uma checagem).

| Quem | Vê | Edita |
|---|---|---|
| Membro com `catalog` em `view` | Itens da equipe (`team`) e os da gestão só se for o dono | Nada |
| Membro com `edit_own` | Como acima | Os próprios itens, quando `memberItems.enabled` |
| Membro com `edit_all` | Todos os que a org pode ver | Todos os que vê |
| `manage` (ou `settings: manage` em permissão personalizada) | Tudo | Tudo, mais as configurações do catálogo (`settings:manage`) |
| Membro IA | Como membro comum | Nunca grava disponibilidade; sinaliza |
| Chave de API | Conforme a pessoa dona da chave | Conforme a pessoa; `viaApiKey` só muda o que o membro edita |

- Leitura: qualquer membro (`requireAuth`), dentro das faixas que a porta devolve.
- Escrita: `catalog` (ver RBAC abaixo) e, para configurações, `settings:manage`.
- Permissão `catalog` (`none < view < edit_own < edit_all < manage`): conferida pela porta. Sem a chave gravada: com permissões personalizadas (membro ou chave), `settings: manage` = `manage` e as demais = `view`; membro sem personalização, o padrão do papel.
- Item invisível, de outra organização ou apagado dão o mesmo `ITEM_NOT_FOUND`: erro diferente revelaria que ele existe.
- Mandar para `admins` exige ser da gestão ou o dono do item resultante (`assertOwnerAssignable`, `resolveItemScopeChange`).
- Auditoria: registro de item (`catalogItem`) só vai a quem vê o item; excluído, lote e importação, só à gestão com `catalog: view` (`takeReadableLogs`, `lib/catalogAuditLogs.ts`, no app e em `GET /api/v1/audit-logs`). Sem ator = chamada de sistema. No teto por chamada (`MAX_LOGS_READ` = 1.200, `MAX_ITEMS_CHECKED` = 300), a página vem curta ou vazia com `hasMore: true` e um cursor (`createdAt|scan…`) que segue do último registro lido, pelo índice.
- **Arquivo do item** (foto e anexo, `lib/catalogFileAccess.ts`): fora do catálogo, só lê ou usa pelo id quem vê o item; arquivo ainda solto, só quem enviou; de item excluído ou com o módulo desligado, ninguém. Vale em `files.getFile`/`getFileUrl`, no anexo de mensagem (app e REST), campanha e publicação, na foto de contato ou membro (`assertAttachmentsInScope`) e no documento de lead. `files.deleteFile` recusa sempre: a remoção é pela ficha. Importação de contatos não aceita anexo de item. Quem vê o item e usa o arquivo fora do catálogo grava uma CÓPIA (`takeAttachments`, `detachCatalogFile`): outra linha de `files` sobre o mesmo conteúdo, sem ligação com o item. Ela é visível a quem vê a conversa ou o lead, e apagar um dos lados não apaga o outro. A cópia que "Enviar produtos" prepara é anexo comum.
- `catalog.getViewerAccess` devolve o que a pessoa pode (`viewerCapabilities`); em cada linha de `listItems`, `searchProducts`, `getProduct` e `getItemDetail`, vêm `canEdit`, `canSetAvailability`, `visibility` resolvida e `ownerName` (só o nome, nunca o e-mail; `lib/catalogItemView.ts`). A tela não refaz a regra.

## Portas únicas e guards de build

Estes guards falham o build. Se um deles falhar, leia a mensagem; não apague o guard.

| Porta | Arquivo | Guard |
|---|---|---|
| Acesso (quem vê, quem edita) | `lib/catalogAccess.ts` | `catalogAccessPort.test.ts`: toda função que toca `catalogItems` passa pela porta; `.query("catalogItems")` cru só dentro da porta e de `RAW_QUERIES` |
| Arquivo do item | `lib/catalogFileAccess.ts` | `catalogAccessPort.test.ts` e `catalogSeams.test.ts`; negações em `catalogLeakHunt*.test.ts` |
| Gravação de item | `lib/catalogItemStore.ts` (`openItemWrites`, fechado com `flush`) | `catalogAvailabilityPort.test.ts` e `catalogWords.test.ts`: inserir, regravar, excluir ou mudar texto de busca, `visible` ou visibilidade só por `openItemWrites` |
| Disponibilidade | `lib/catalogAvailabilityOps.ts` (`stampAvailabilityChange`) | `catalogAvailabilityPort.test.ts`: só a porta grava `availability`, `quantity`, a nota e os carimbos; quem grava o item inteiro chama `stampAvailabilityChange` no mesmo bloco |
| Preço | `lib/catalogPrice.ts` (`withEffectivePrice`, `effectivePrice`) e `lib/catalogAi.ts` (`priceValueText`, `productPriceText`) | `catalogPricePort.test.ts`: leitura de `priceCents`/`compareAtPriceCents` que mostra ou soma preço está numa lista fechada, com motivo e quantidade; uso novo passa pela porta |
| Costuras com o resto do sistema | `SEAMS` em `catalogSeams.test.ts` | Arquivo fora do catálogo só importa e referencia o catálogo pelas costuras registradas; tabela `catalog*` escrita como string fora da lista falha o build. Tela existente entra só por `lazy(() => import(…))` montado com `modules.catalog` |
| Módulo desligado = comportamento da `main` | `catalogOffParity.test.ts` | Turnos reais do atendente (reativo, follow-up, simulador, aceite de rascunho) com o modelo roteirizado comparados byte a byte com a fixture da `main` (`__fixtures__/catalogOffParity.main.json`). Nenhuma leitura extra com o módulo desligado |
| Liberação pela plataforma | `lib/catalogRelease.ts` | `catalogReleasePort.test.ts`: `platformModuleReleases` só na porta e no schema; lista fechada de quem importa a porta |
| Permissões e rotas | `router.ts` + `routerPermissions.test.ts` | Cada rota `/api/v1/catalog/*` tem entrada em `ROUTE_PERMISSIONS` |

## Campos do ramo e modelos

- Campos do ramo (`fields`): definidos por organização em `catalogFieldDefs`, com chave, tipo, unidade, opções e obrigatoriedade. Limites: `MAX_FIELD_DEFS` = 60 campos e `MAX_FIELD_OPTIONS` = 100 opções. Funções em `catalogFields.ts`: `listFieldDefs`, `createFieldDef`, `updateFieldDef`, `archiveFieldDef`, `restoreFieldDef`, `reorderFieldDefs`, `setItemFields`, `listTemplates`, `applyTemplate`. A lógica está em `lib/catalogFieldOps.ts` (`assertRoomForFields`, `assertLabelFree`, `resolveFieldKey`, `storedFields`, `fieldsDelta`).
- `createProduct`/`updateProduct` recebem `fields` à parte de `product`, mesclam com o gravado (`null` apaga) e cobram os obrigatórios; sem `fields`, nada muda.
- Escrita parcial (`setItemFields`, REST `items/update`, `upsert`, importação) não cobra o obrigatório que já faltava no item (travaria item antigo e a planilha inteira), mas recusa apagar (`null`, `""`, `[]`) um obrigatório preenchido. A regra está em `validateFieldValues`.
- Na importação, valor inválido (ou obrigatório apagado por célula vazia com "limpar") recusa só a linha.
- Modelos de ramo (`lib/catalogTemplates.ts`: `CATALOG_TEMPLATES`, `TEMPLATE_BY_SEGMENT`): conjuntos prontos de campos para começar. `applyTemplate` soma aos campos que já existem.
- Campo com dinheiro (número com unidade de moeda, ou texto e opção com valor) chega ao atendente só como marcador; o servidor escreve o valor (ver "Atendente IA").

## Disponibilidade, quantidade e sinalizações

- Valores: `available`, `reserved`, `unavailable`, `on_request` (ver modelo de dados). `isSellable` decide se entra em pedido e recomendação.
- Quantidade: inteiro até `MAX_QUANTITY` = 999.999. Com 0 e sem coluna de disponibilidade, o item fica indisponível; voltar a ter quantidade não reabre sozinho.
- Todo caminho que grava disponibilidade (formulário, massa, importação, desfazer, API) carimba por `stampAvailabilityChange`: carimbos, correção do zero e histórico. Em massa, "disponível" com quantidade zero vira erro na linha (`AVAILABLE_WITHOUT_STOCK`); no formulário e na importação, vira indisponível.
- `teamUpdatesAvailability` é só para pessoa no app: membro IA nunca; chave de API exige editar o item (rota `edit_own`).
- Histórico: `catalogAvailability.listAvailabilityHistory` (as mais novas, até 50) e `listAvailabilityHistoryPage` (paginado por cursor; a página pode vir curta ou vazia com `isDone: false`). `setItemAvailability` e `confirmItemAvailability` gravam; `setItemAvailabilityCore` é o núcleo compartilhado com a API.
- Nota de disponibilidade é recado da equipe e nunca vai ao modelo (pode citar outro cliente).

### Sinalizações (`catalog_flag`)

- A equipe sinaliza um problema num item (`flagItem`): quem vê o item sinaliza; quem sinaliza por chave de API precisa ver o item. Limites: `MAX_FLAGS_PER_ITEM` = 50 abertas por item, nota com `CATALOG_TEXT_LIMITS.flagNote`.
- Resolve quem edita o item ou o responsável que ainda o vê (`resolveFlag`, `resolveFlagCore`, `canResolveFlag`). Listas: `listItemFlags`, `listOpenFlags`, `countOpenFlags`; `listItems` traz `openFlags` por linha, contadas até 10 (10 = "9+").
- Responsável: `flagAssigneeFor`; até 10 destinatários (`MAX_FLAG_RECIPIENTS`). Trocar o dono ou a visibilidade redireciona as abertas (`reassignItemFlags`), avisa o novo responsável e APAGA o aviso de quem deixou de ver, lido ou não (`eraseMemberNotifications`): o título leva o nome do item, e a lista completa do sino mostra os lidos. Resolver ou excluir o item marca como lido o de todos.
- `catalogItemFlags.notifiedMemberIds` guarda quem recebeu o aviso, para achá-lo depois de o responsável mudar. Ausente = sinalização antiga: vale o destinatário que a regra daria hoje e o autor (`noticeHolders`).
- Aviso: `notifyFlagAssignee` (`lib/catalogFlagOps.ts`) grava a notificação do tipo `catalog_flag` (chave `catalog_flag:<id da sinalização>`, `flagNotificationKey`). Vai ao sino e ao Telegram, sem push nem e-mail. O texto leva nome do item e motivo, nunca preço nem observação. Nada sai com o módulo desligado; o autor não é avisado.
- A fila de quem não é da gestão lê só `itemScopeKey: "team"`, por índice.
- Membro removido: as sinalizações abertas dele voltam à fila (`removeItemFlags`, `requeueFlagsOfMember`, `internalRequeueFlagsOfMember`, em lotes de `REQUEUE_BATCH`). Reparo: `catalogFlags:internalRequeueOrphanFlags`.

## Preço com vigência

- Preços futuros: `scheduledPrices` (até 5), gravados por `catalogPrices.setScheduledPrices`. Validação em `validateScheduledPrices`; `nextPriceChange` diz quando muda.
- `effectivePrice` e `withEffectivePrice` (`lib/catalogPrice.ts`) escolhem o preço vigente em um instante. `assertPriceInstant` recusa instante fora de `MIN_PRICE_INSTANT`..`MAX_PRICE_INSTANT`.
- Query não lê o relógio: `searchForSend`, `previewPairing` e `listItems` recebem `now` opcional (`pricedAt`); sem ele sai o preço base. O filtro de faixa de preço exige `now`.
- `listProductRows` devolve o preço BASE mais `scheduledPrices`, porque a edição rápida grava de volta o `priceCents` da linha.
- `getItemPricing` mostra o preço vigente e o próximo.
- O reajuste em massa usa `adjustCents` no servidor e na prévia; sob consulta continua 0.

## Lista, busca, vocabulário e facetas

### Lista com filtros (`catalog.listItems`)

Filtros: visão, categoria, disponibilidade, `visible`, tipo (`itemType`), faixa do preço vigente, campos do ramo, marca, etiqueta e `missing` (cadastro incompleto: `foto`, `categoria`, `marca`, `perfil`). Sempre dentro das faixas de `visibleScopeRanges`.

- Categoria, disponibilidade e `visible` usam índice (um deles por leitura); o resto se confere na página lida, então a página pode vir curta ou vazia com `isDone: false`: siga o cursor.
- Teto: `LIST_PAGE` = 50 por padrão, 200 no máximo e 4 MiB por página.
- Item de gestão de um dono só é lido pelo índice do dono: filtrar depois encurtaria a página e denunciaria o que a pessoa não vê.
- A tela atual ainda usa `listProductRows` (linhas enxutas, carregadas página a página até o fim).

### Busca (`searchVisibleItems`, `lib/catalogAccess.ts`)

Usada pela tela, pelo envio, pelo atendente e pela REST com `q` (porta única).

- **Singular e plural** (`lib/wordForms.ts`, o mesmo do aviso de preço no conhecimento): cada termo também é procurado nas outras formas (metade da cota) e casa a palavra inteira nelas. Vale menos que a escrita igual e mais que começo de palavra.

- Candidatos pelo índice **um termo por vez** (palavras de pergunta são descartadas), mais o código exato. Limite: `SEARCH_CANDIDATES` = 200 divididos entre os termos (mínimo 20). Termo muito genérico num catálogo grande pode deixar itens de fora.
- A ordem sai só de `rankProducts`: código exato (1000), nome ou apelido exato (900), depois fração dos termos encontrados, com bônus por palavra inteira e por termo no nome. Prefixo só a partir de 3 letras. O primeiro termo presente no nome soma um bônus (o tipo do produto vence o complemento).
- Empate: disponível, sob encomenda, indisponível; depois nome e código.
- Busca por atributo: `catalogSearchText` inclui os valores dos atributos (não o nome). Sem bônus de nome: o nome do produto ainda vence. A IA e a busca padrão leem só `visible`.
- Erro de digitação: termo sem nenhum candidato, só de letras e com 4 ou mais, é comparado ao vocabulário (`closestWords`: distância 1, ou 2 a partir de 7 letras, contando troca de vizinhas; até 3 palavras). A palavra achada entra valendo menos. Medidas e códigos com número nunca são corrigidos. Só corrige quando o índice não acha nada; sinônimos e grafias distantes dependem de apelidos. A tela da lista não corrige digitação; o atendente corrige.
- `searchProducts` aceita `includeHidden`, `view`, `filters` e `limit` (1 a 50, padrão 10); devolve os N mais relevantes sem paginação e acha também o código externo exato (só ela; o atendente não). Cada resultado traz `openFlags`.

### Vocabulário (`lib/catalogWords.ts`, tabela `catalogWords`)

- Uma linha por escopo (`visible` ou `hidden`) e comprimento da palavra (4 a 24 letras, `MAX_WORD_LENGTH`), com quantos itens têm cada uma. A correção de um termo lê 3 a 5 linhas por escopo, não os itens.
- Só entram palavras de item da equipe. Palavras de item de gestão não são gravadas; esse item se acha pela palavra certa, sem correção.
- Teto de `MAX_WORDS_PER_BUCKET` = 4.000 palavras por linha (cerca de 140 KB); cheia, palavra nova só deixa de ser sugerida.
- Editar preço ou disponibilidade não toca no vocabulário. `countedAs` diz onde o item foi contado; ausente = item anterior, que entra na primeira edição ou por `opsCatalog:internalBackfillCatalogWords`.
- Até o backfill, a busca funciona sem correção e o teto de itens não conta os antigos.

### Opções de filtro (`catalog.listFilterOptions`, tabela `catalogFacets`, `lib/catalogFacets.ts`)

- Categorias, marcas e etiquetas em uso, com contagem, sem ler o catálogo. Uma linha por escopo e dono.
- A leitura usa as faixas de `visibleScopeRanges`: a categoria de um item de gestão de outra pessoa está numa linha que o membro comum não lê.
- Mesmo marcador do vocabulário (`countedAs`): `opsCatalog:internalBackfillCatalogWords` conta os dois.
- Limites `FACET_LIMITS` = categorias 300, marcas 500, etiquetas 500 por linha; `MAX_FACET_ROWS` = 100 linhas (donos) por consulta. Linha cheia recusa valor novo e a resposta traz `partial: true`.
- Antes do backfill, as opções vêm sem os itens antigos.

### Etiquetas

Filtro `?etiqueta=` (`NONE_VALUE` = sem etiqueta). A comparação é uma só para a tela e a exportação (`matchesTag`/`tagKey` em `lib/catalogExport.ts`: sem caixa, acento e espaço repetido; etiqueta em branco não conta). `tagGroupsOf` junta as grafias e mostra a mais usada.

## Importação

Colunas reconhecidas (PT/EN): código/id/sku, código externo, nome, preço, preço original, marca, categoria, descrição, produto ou serviço, disponibilidade, quantidade, visível, quem vê, responsável, imagem(ns), etiquetas, apelidos, variações, `atributo: X` / `attr: X`, e uma coluna por campo do ramo. As demais são ignoradas e listadas.

- **Quem importa**: `edit_all` alcança todo item que vê. `edit_own` com `memberItems.enabled` importa só os próprios. Para ele, a linha que casa com item de outra pessoa ou da empresa é erro da linha, mesmo com o item visível.
- **Responsável**: o NOME, não o e-mail (`lib/catalogImportOwner.ts`), porque a planilha circula fora do sistema. Vazio mantém; "Empresa" tira; nome repetido ou desconhecido recusa a linha. Quem importa só os próprios recebe a mesma recusa para qualquer nome que não o seu.
- **Quem vê**: Equipe ou Gestão.
- **Preço**: `29.7`, `29,70`, `R$ 1.234,56`, `1,234.56`; um separador seguido de 3 dígitos é milhar. Ilegível = erro. `parsePriceCell` aceita "A partir de 49,90" e "Sob consulta", "A combinar", "Consultar", "Sob orçamento". A forma vai sempre explícita da planilha. Cabeçalho "Produto ou serviço" marca o tipo; "Tipo" sozinho não é lido (em planilha de loja costuma ser categoria).
- **Variações**: `Nome:5|Outro:0` ou `P|M|G`; nomes repetidos no mesmo produto recusam o produto. A coluna "Variações (detalhes)" (JSON, da exportação) é lida por `parseVariantDetails` e vale mais que `Nome:quantidade`; JSON fora do formato vira erro da linha.
- **Preço 0**: recusado em item novo e quando o preço ou a forma mudam (`normalizeProduct(input, stored)`). Item antigo que já está a R$ 0 muda nos outros campos; a tela e a leitura da planilha deixam o servidor decidir.
- **Imagens**: separadas por `|`, `;`, espaço ou vírgula antes de outro `http`.
- **Código externo**: cabeçalhos "Código externo", "código ERP", "external code/id"; `sku` só vira código externo quando o arquivo tem outra coluna de código (`id`, `código`…), senão continua sendo a chave.
- **Código**: `code` é a chave da reimportação. Trocar o `code` de um produto que já existe quebraria a ida e volta da planilha.
- **Opções** (`options`):
  - `duplicates`: `update` (padrão) ou `skip`.
  - `clear`, por item: campos que uma célula vazia apaga (`brand`, `category`, `description`, `compareAtPrice`, `aliases`, `tags`, `variants`, `attributes`). Fotos ficam de fora. Quem decide é a leitura da planilha (`rowToProduct(row, mapping, emptyCells)`); o servidor aplica `applyClear` depois da mescla e antes de validar (`lib/catalogImportDiff.ts`).
  - `updateFields`: só os campos listados (`UPDATE_FIELDS`) mudam nos produtos que já existem. `restrictInput` tira o resto da entrada antes da mescla. Produto novo não é afetado. Mudar só a forma de preço conta em "Forma de preço", não como reajuste.
  - `creation`: `create` (padrão), `hidden` (insere com `visible:false`; a tela usa como padrão, para o atendente só enxergar depois de revisado) ou `skip` (conta em `notCreated`).
  - `priceAlertPercent`: `diffProducts` separa em `diff.priceAlerts` (até 30) e `priceAlertCount` os preços que mudam mais que o limite. De zero para qualquer valor conta 100%. A tela só libera "Importar" depois da confirmação marcada.
- Sem opções o comportamento é o padrão do servidor (abas abertas com a tela antiga continuam funcionando). A resposta traz `skipped` e `diff` (campos que mudam por contagem, até 30 preços antes e depois e a contagem total), igual na prévia (`dryRun`) e na gravação.
- **Fora da planilha** é decidido na tela (`missingProducts`, `src/lib/catalogImportRun.ts`): compara os códigos de TODAS as linhas do arquivo (inclusive as com erro) com a lista carregada e aplica a alteração em lote existente (`visible:false` ou `availability:"unavailable"`). Nunca exclui. Aviso quando mexe em 50% ou mais do catálogo. O que o servidor recusa mudar aparece no resultado, com o motivo.
- **Ids e eventos**: a importação por planilha manda um `catalog.items.imported` por lote gravado (ver "REST, webhooks e MCP").
- **Limites**: `dryRun` padrão `true` no `importProducts`; até 100 por lote; idempotente por código; campo ausente mantém o valor; erro por item; uma auditoria por lote. A tela valida o arquivo inteiro (códigos repetidos entre lotes), faz a prévia e grava. Teto: 10.000 linhas e 10 MB. Atributos substituem a lista inteira quando a planilha traz algum atributo preenchido (limite conhecido).
- **Cópia de segurança**: marcada por padrão, a tela gera uma exportação CSV de todos os produtos, espera terminar (`waitForJob`) e só então grava; se a cópia falha, nada é importado. Voltar atrás = importar a cópia com "Atualizar".
- **Modos prontos** (`src/lib/catalogImportPresets.ts`): quatro combinações das opções; `detectPreset` mostra "Personalizado" quando as escolhas não batem. As últimas escolhas ficam em `localStorage` por organização (`hnbcrm.catalogImport.<org>`), com leitura tolerante.
- **Planilha modelo** (`buildCatalogTemplateXlsx`, gerada no navegador): colunas da exportação, quatro exemplos inventados e a aba "Como preencher". Com os campos do ramo, ganha uma coluna por campo ativo. Com `{ canEditAll: false }` sai sem "Responsável".
- **Desfazer** (`catalogImportRuns.ts`, `lib/catalogImportRunOps.ts`): a tela abre uma rodada (`startRun`), passa o `runId` a `importProducts` e `bulkUpdateProducts` (a ação "fora da planilha" também é guardada) e fecha (`finishRun`).
  - Cada produto criado ou alterado guarda o "antes" (`snapshotOf`) e o `updatedAt` que a importação deixou.
  - `undoRun` desfaz em lotes de 100 (a tela repete até `done`): criado → removido; alterado → substituído pelo "antes"; produto editado depois (`updatedAt` diferente) ou apagado → fica como está e conta em `undoSkipped` (só para a gestão).
  - Item que a pessoa não vê, ou apagado para quem não é da gestão, é pulado sem dar a mudança por desfeita: a rodada volta a `completed` com `undoPartial`, e quem vê o item pode desfazer o resto. Cada chamada devolve `partial`, `status`, `totalReverted` e `totalSkipped`.
  - Nunca exclui o que existia antes. Uma rodada só desfaz uma vez; rodada interrompida (sem `finishRun`) também pode ser desfeita.
  - Cada pessoa guarda as 10 últimas rodadas; `startRun` agenda `internalPruneRun`, que apaga o "antes" em lotes de 300. Fora da gestão, cada um só lista, grava, fecha e desfaz as próprias rodadas. Gravar com `runId` recusa rodada que a pessoa não vê ou já fechada.
  - Auditoria: `Importou produtos…` por lote e `desfez uma importação` ao terminar.

## Exportação para planilha

Exporta quem tem `catalog: edit_all` (`catalogExport.createExport`, `listExports`, `downloadUrl`). `filters.view` e `filters.fieldFilters` são os de `listItems`, aplicados no servidor pelas faixas de quem pediu. Em Configurações, Dados, a planilha só aparece para quem a pediu (`jobVisibleTo` em `exports.ts`): ela sai com os olhos dessa pessoa. `exportJobs.managementView` diz se o arquivo saiu com a visão da gestão; esse, só quem é da gestão HOJE lista e baixa (`canReadItemExport`). Tarefa concluída sem o campo conta como da gestão.

- Usa a tarefa de exportação dos contatos e leads (`exportJobs`, `entity:"products"`, `format:"xlsx"|"csv"`, `filters` e `columns` opcionais; uma tarefa ativa por organização, link por 7 dias, auditoria `Produtos (XLSX)` e webhook `export.completed`). O total de linhas e o tamanho do arquivo ficam só na tarefa: na auditoria e no webhook eles diriam quantos itens estão escondidos.
- O arquivo é montado por `exportsCatalog.internalRunCatalogExport` (`"use node"`) a partir de `lib/catalogExport.ts` (filtro, colunas e linhas, puro) e `lib/catalogExportFile.ts` (CSV e XLSX).
- **Filtro** (`matchesCatalogFilter`): busca por palavras sem acento, categoria e marca (`NONE_VALUE` = sem), disponibilidade, visibilidade, cadastro incompleto, faixa de preço, `productIds` (seleção da tela) e `tag`. A mesma função alimenta a contagem "N de M produtos serão exportados".
- **Cabeçalhos** iguais aos que `suggestCatalogMapping` reconhece (Código, Nome, Marca, Categoria, Descrição, Preço, Preço original, Disponibilidade, Quantidade, Visível, Quem vê, Responsável, Imagens, Variações, Apelidos, Etiquetas, "Atributo: X", "Código externo" e uma coluna por campo do ramo ativo). Se o nome do campo já é o de outra coluna, vira "Campo: Marca". Assim exportar, editar e importar fecha o ciclo; o teste de ida e volta compara o produto reimportado com o original. O código sempre sai.
- **Excel** guarda textos como texto e preço como número com duas casas. **CSV** sai com `;` e BOM, preço `29,70` e proteção contra fórmula.
- Variação com código, preço ou disponibilidade próprios não cabe em `Nome:quantidade`: o arquivo ganha a coluna "Variações (detalhes)" com o JSON completo.

## Atendente IA

- **Pré-busca pelo servidor** sobre a fala do cliente (`customerTail`, pontuação ≥ 120), enviada em `catalogo_encontrado` dentro do envelope não confiável. A pré-busca de perfil (`detectProfile`) põe `perfil_mencionado` no envelope, sem chamada de modelo. A tool de leitura `consultarCatalogo` cobre o resto e é chamada sozinha, como toda leitura.
- **Configuração do turno** (`CatalogRun`, `catalogRunFields`): nome do item, campos do ramo que a IA usa, extensão Loja, `aiSharesQuantity` e fuso, lidos no claim e no simulador.
- **Ferramentas por organização** (`lib/catalogAttendant.ts`, `catalogToolSpec`):
  - `consultarCatalogo` aceita `busca`, `categoria`, `disponibilidade`, `preco_min`/`preco_max` (preço vigente) e `campos`, com um filtro tipado por campo `filterable` e visível à IA (até `MAX_FILTER_FIELDS` = 15). Filtro inválido volta em `erro`, nunca lança.
  - Com texto, filtra os candidatos da busca. Só com filtros, percorre a lista em páginas (`internalListForAttendant`, até 2.000 itens) e avisa quando não leu tudo. Sem texto nem filtro ("o que vocês têm?") lê UMA página e devolve uma amostra, com a orientação de perguntar o que o cliente procura.
  - **Filtro que não existe não zera a busca** (`searchWithFallback`): categoria sem resultado vira a opção de um campo de lista com o mesmo nome ("Apartamento" em "Tipo"), depois texto de busca e, havendo texto ou característica na consulta, sai dela, com aviso ao modelo. Opção de lista inexistente volta explicada uma vez; na insistência sai da consulta. Só depende dos argumentos e do que a IA vê: categoria só de item de gestão responde como a que não existe. Procura que não leu tudo não é refeita. A descrição manda escrever os argumentos em português e aceita a lista de categorias (opcional, hoje não enviada: a lista só é lida no vazio, ver "Consulta sem resultado").
  - `excluir` (nomes, códigos ou `p1`, até 50) tira registros do resultado: "mostra o resto" e a alternativa ao que está reservado.
  - **Livres na frente** (`lib/catalogAlternatives.ts`): com 3 ou mais opções livres (disponível ou sob encomenda), as outras não vêm; com menos, vêm depois. O registro procurado pelo nome fica onde está, com a situação, e o ocupado de que a conversa já falou não volta como alternativa. Não vale com o filtro `disponibilidade` nem na pré-busca. Só ocupados = a orientação manda não oferecer. Manter a finalidade (alugar ou comprar) na segunda procura é instrução, não garantia.
  - Nomes e descrições usam `settings.catalog.labels` (`DEFAULT_CATALOG_LABELS`).
  - `montarPedido`, `recomendarProdutos` e a ferramenta de combinações só existem com a extensão Loja ligada; `recomendarProdutos` só existe com vocabulário criado (`attendantToolsFor`, filtro por `context.catalogTraits`).
- **Resultados de ferramenta**: `produtos` e `combina_com` voltam ao modelo dentro do envelope não confiável (`wrapUntrusted`), como texto.
- **O modelo não vê preços** (`viewForModel`), nem os escritos em descrições, campos, atributos, rótulos, variações, marca, categoria e opções de lista (viram `[valor]`, `stripMoney`: moeda, "390 mil", "sinal de 1.500"; medida, telefone e contagem ficam). Opções e variações que ficariam iguais ganham "(opção N)", e a escolha volta ao cadastro por `optionFromModel`/`variantFromModel`. O NOME do item vai como está. Recebe os campos do ramo formatados, a situação, `preco_valido_ate` (fim da faixa, no fuso da empresa) e `{{pN.link}}`. Quantidade só com `aiSharesQuantity`. Atributos de mesmo nome se juntam com "; ".
- **Campo com dinheiro** (`lib/catalogFieldMarker.ts`): o modelo vê que a informação existe, nunca o número. Número em reais vai como `{{pN.campo.<chave>}}`; texto ou opção com valor vai com `[valor]` no lugar do valor, mais o marcador do texto completo (só valor = só o marcador). Assim a resposta não depende do idioma nem de como o modelo traduz o rótulo. `renderReply` (a porta de saída, em volta de `renderCatalogReply`) só aceita campo que a IA usa, preenchido no registro do turno; recusa o marcador na frase que fala de outro registro (vale a menção mais próxima na oração, depois na frase, depois o assunto do parágrafo), sem dizer de qual é quando há valores diferentes no turno, ou como preço ("o aluguel é {{pN.campo.condominio}}", `saidAsPrice`). Campo cujo rótulo só diz "preço" ou "valor" não tem marcador. O conteúdo é dado do cadastro: sai numa linha, até 500 caracteres, sem chaves nem `[foto N`. Valor digitado ainda passa por `isFieldValue` (nome do campo colado ao valor, na mesma oração, registro certo). Um valor citado pelo cliente que é o de um campo não recebe `valor_citado_confere`.
  - Não conferido: chamar a taxa pelo nome de outra taxa, palavra de preço num idioma fora de pt/es/en, e comparar taxas entre registros (o modelo não vê os números; use os filtros).
- **Texto de reserva** (`lib/catalogSafeReply.ts`): sai em espanhol ou inglês conforme o idioma do agente; em `auto` (`replyLanguage`), pela fala do cliente neste turno, depois pelo texto que o próprio modelo escreveu nesta resposta (sem os nomes dos itens; palavras comuns, 2 ou mais e o triplo das de outra língua), depois pelo idioma guardado na conversa (que nasce em português), depois pelas falas anteriores. Outro idioma ou dúvida = português. Vale também para os rótulos do resumo do pedido e do preço.
- **Marcadores**: `{{p1.item}}` (nome + preço + preço original + situação), `{{p1.preco}}`, `{{p1.preco_anterior}}`, `{{p1.v2.preco}}`, `{{p1.v2.item}}` (nome, variação, preço e situação dela), `{{p1.foto}}`, `{{p1.link}}`, `{{p1.campo.<chave>}}`, `{{pedido}}`.
- **Variações de preços diferentes** (`wholePrice`): `{{p1.item}}`, `{{p1.preco}}` e a legenda da foto saem "a partir de" o menor preço entre as que dá para vender, sem o "de R$"; nunca o preço base como se fosse o da variação. Uma variação só se apresenta por `{{p1.v2.item}}`, que aceita também a sem preço próprio (vale o do registro). O modelo aprende esse marcador no bloco da Loja (`VARIAÇÃO ESCOLHIDA`) e no `apresentar_com` que `montarPedido` devolve; sem a Loja ele funciona, mas não é ensinado.
- **Situação repetida**: se a frase diz logo depois do marcador a mesma situação ("está reservado no momento"), a do marcador não sai (`withoutSaidStatus`).
- **Serviço e sob consulta**: a visão do modelo ganha `tipo: "serviço"` e `forma_de_preco`, sem valor. A regra "SEM PREÇO FIXO" do bloco do catálogo manda não prometer valor e passar para a equipe. `{{pN.preco}}` sozinho vira "valor sob consulta" ou "a partir de R$ X"; `{{pN.preco_anterior}}` não existe para esses itens.
- **Cobrança escrita nos textos da empresa** (`isCompanyValue`): frete, entrega, envio, shipping e envío são a mesma coisa; um título ("Frete: Centro R$ 15; demais bairros R$ 25") vale para a lista, e a resposta pode dar os dois valores dizendo "frete" uma vez. Valor de um lugar dito para outro da lista é recusado.
- **Trava de preço** (`convex/lib/llmOutputGuard.ts` e `attendantCatalog.ts`): barra valor digitado pelo modelo (exceto os que constam no conhecimento, persona, instrução ou notas da empresa), marcador inexistente ou sobrando, e preço solto de dois produtos. A detecção é por padrões (moeda, decimais, "reais", "custa/sai por N"). Formas fora deles (por extenso, número solto sem contexto) podem passar. Catálogo ligado e vazio faz barrar qualquer preço que não esteja nos textos da empresa.
- **Preço do catálogo escrito no conhecimento**: no conhecimento e nas instruções do atendente, valor cujo trecho cita um item da equipe e visível (nome inteiro, apelido ou código; `citedItem`, `lib/catalogAi.ts`) NÃO libera: vale o cadastro. Os itens citados vêm de `catalogKnowledge.internalCitedItems` (só lido se os textos têm valor) mais os do turno. Frete, taxa, pedido mínimo e o que não está no catálogo seguem liberados; nota da equipe e orientação humana não são conferidas. O editor avisa (`catalogKnowledge.listPriceConflicts`, `KnowledgePriceWarning`), sem apagar nada. Limites (`KNOWLEDGE_PRICE_LIMITS`): nome pela metade, preço em linha separada do nome, não são reconhecidos. O valor que a conferência não alcançou (acima dos limites, ou falha na leitura) fica preso; os outros valores dos textos seguem liberados. O editor lista os trechos não conferidos (`unchecked`).
- **Valor citado pelo cliente** (`lib/catalogQuotedPrice.ts`): `quotedValues` lê os preços que o cliente disse na fala do turno (limite, faixa e "o que custa X" não contam; número 19xx/20xx sem moeda é ano; "2 por R$ 80" vale também como R$ 40; "390 mil" e "1,2 milhão" são lidos inteiros; "3x de R$ 100" é R$ 300; "a manta é 180 mesmo?" conta, "2 mil panfletos" e "o tamanho é 180" não). Se a fala diz a variação ("a de 500"), só vale o preço dela. Proposta ("fecha por", "aceita", "te dou 300", "sai por 300?") não é valor citado: não gera `valor_citado_confere`, mas a resposta que a aceita é recusada, com aviso próprio. `comparableQuotes` (`lib/catalogAi.ts`) tira os que o servidor não sabe conferir: cobrança à parte (frete, taxa, sinal, entrada) e o que a frase diz ser de um item sob consulta. O que a IA vê e a trava usam essa mesma lista, comparada só com os registros do turno: citar o preço de um item de gestão responde como citar um valor qualquer.
  - `valor_citado_confere` em cada registro, nunca o valor: "sim" se um valor citado é o dele; "não" só quando nenhum valor citado serve a nenhum registro do turno; senão o campo não vem. Também não vem em item sob consulta nem, em "a partir de", com valor do mínimo para cima (pode ser o que a equipe passou). O que já foi dito numa consulta anterior do turno não é refeito.
  - `confirmedWrongValue` recusa a resposta que confirma ("Sim", "confirmo", "segue o mesmo") um valor citado que não é nenhum dos que ela informa: uma refação própria (`confirmou_valor_errado`, separada da de valor digitado) e, se insistir, `CATALOG_SAFE_REPLY` com repasse. Resposta que já nega ("não confere", "mudou") passa. Quando o cliente pede confirmação, "Sim, temos: …" conta como confirmar; "Sim, entregamos", "aceitamos pix", "abrimos", "temos em estoque" respondem outra pergunta e passam.
  - Com proposta vale outra lista (`acceptsOffer`): "Fechado", "faço por esse valor", "Pode ser!", "Sí, aceptamos", "Deal" são recusados em qualquer oração, também sem registro no turno e com item sob consulta; encaminhar à equipe só desculpa a própria frase. "Claro!" e "Combinado!" passam quando a resposta diz que a equipe avalia.
  - O contrário também é recusado (`deniedRightValue`): "esse valor não confere" quando todos os valores citados são os do que a resposta mostra.
  - É por padrões. Podem escapar: outras formas de concordar, e a frase que junta frete e preço ("a cafeteira com entrega sai por R$ 99"). Ainda barra à toa: "Sim! Entregamos…", com o "Sim" sozinho na frase. Dizer "não confere" (em vez de só dar o valor certo) é instrução, não garantia.
- **Busca por nome sem resultado**: a busca é por palavras, e "jogo de talheres" não acha "Faqueiro". Vazia depois dos afrouxamentos (e sem `excluir`), a ferramenta devolve `categorias` (nomes sem valor, no envelope não confiável, até 60 e 1.200 caracteres) e a instrução de consultar UMA vez por categoria e oferecer perguntando se é isso (`otherName`). Uma vez por turno: na mesma rodada a resposta se repete; nas seguintes, busca vazia manda parar. A consulta pela categoria mostra até 20 registros (o modelo escolhe pelo nome). `loadToolCategories` pula de categoria em categoria pelo índice (`visibleCategories`, cerca de uma leitura por categoria), só nesse caminho. Só entram categorias com item que a IA vê: a resposta é a mesma para item inexistente e de gestão. Sem categoria em uso, vale a regra abaixo. O limite é instrução: o servidor não recusa outra consulta diferente, que segue contando no teto de chamadas.
- **Consulta sem resultado**: a orientação manda responder ao cliente que não achou. Só consulta com mais de um critério (ou com campo do ramo) ganha uma segunda tentativa com menos filtros; uma busca que acha algo devolve essa chance à próxima. A mesma consulta repetida no turno não vai ao banco e volta com o mesmo aviso. Erro de argumento não é resultado: o primeiro do turno pede a correção, os seguintes mandam responder com o que já se tem, sem dizer que o item não existe. O texto depende só dos argumentos do modelo e do que a IA pode ver: item de gestão responde como item inexistente. O modelo ainda pode insistir até o fim das rodadas.
- **Promoção**: o registro com preço anterior maior que o preço MOSTRADO (`wholePrice`; com variações de preços diferentes não há) vai com `em_promocao: "sim"` e o marcador `preco_anterior`, e o bloco diz que esse valor existe. O bloco e a recusa da trava dizem que o preço de item escrito no conhecimento não vale, nem a condição ao lado dele. Não há conferência da palavra "promoção" na resposta.
- **Texto final** (`renderCatalogReply`): `{{pN.preco}}` do mesmo produto colado ao `{{pN.item}}` ("por", "está saindo por", travessão, "o valor é") é removido; no sentido contrário, `{{pN.item}}` logo depois do nome exato e de "por", "saindo por" ou "custa" escreve só o preço (`nameJustSaid`; só preço fixo); produtos de mesmo nome ganham a marca (se o nome ainda não a diz) e/ou até 3 variações; cadastros que o cliente não distinguiria (`offerSignature`) entram uma vez na busca do atendente.
- Uma refação dentro do laço; na trava final sai `CATALOG_SAFE_REPLY` com repasse, ou `valueAlone` se o repasse não pôde ser criado (turno de follow-up falha). A trava roda antes de `formatReplyForTransport`, no runtime e no simulador.
- Com várias opções, o prompt pede as recebidas (até 5) e uma pergunta; `catalogo_mais_opcoes`/`mais_opcoes` avisa que há outras. Seguir isso depende do modelo.
- **Balões e fotos**: com o módulo ligado (1:1, fora de follow-up, de resposta em áudio e de flyer), a resposta sai em partes (`splitReply`, `lib/replyParts.ts`): cada parágrafo é um balão (até 4; o excedente se junta ao vizinho, do fim para o começo e sem atravessar as fotos enquanto houver vizinhos; com texto depois das fotos, um balão fica reservado para esse fecho) e cada linha `[foto N: …]` é uma imagem (até 4). Vale no envio direto (`internalCommitAiReply`) e na aprovação do rascunho (`acceptAiDraftCore`). No follow-up o modelo não recebe `foto` nos registros, e o bloco avisa que não dá para enviar.
- O modelo escreve `{{pN.foto}}`; o servidor troca pela linha de foto e escreve a legenda (`productCaption`). Linha só com `{{pN.item}}` do mesmo produto é removida. Sem foto ou acima do teto, sai em texto. Falha no download ou na conversão também.
- No rascunho, apagar a linha tira a foto; editar o texto da linha não muda a legenda.
- A imagem vai em **JPEG** (até 1280 px): o WhatsApp do celular não exibe `webp` enviado como imagem. A conversão é reaproveitada por endereço (`files.sourceUrl`). `sharp` é pacote externo das ações Node (`convex.json`).
- Balões seguintes levam `metadata.replyPart` e não contam nos tetos de resposta. O intervalo entre envios é o do canal.
- **Registro**: `agentRuns.catalogUsed` guarda os valores que o servidor escreveu (código, nome, variação, preço, preço original, situação); `agentRuns.catalogBlocked` guarda o motivo quando a trava final barrou. Não há tela para isso.
- **Recomendação pelo perfil** (`catalog.internalRecommendForAttendant`): o modelo manda `perfil: [{caracteristica, valores}]` e `tipo` opcional, nas palavras do vocabulário (que vai no prompt por `recommendPromptBlock`, sem preços). O servidor valida (`resolveWanted`; o que não existe volta em `ignorados`), busca candidatos pelo índice de busca por valor e sinônimos (sem `STOPWORDS`), até 200; `tipo` restringe quando acha algum (`typeIgnored` quando não); só disponíveis e sob encomenda; ordem por características atendidas, disponibilidade e nome; cadastros iguais uma vez; até 5. Cada produto volta por `viewForModel` com **`motivo`** ("Tipo de pele: oleosa") escrito pelo servidor; `parcial` quando nenhum atende tudo. O prompt manda justificar só com o motivo.
- **Medição** (o pedido costuma vir no turno seguinte à recomendação): a sessão marca os códigos que o modelo recebeu (`CatalogSession.offered`, por `runRecommendTool` e `pairsForModel`); no fim do turno real `catalogOrders.internalRecordOffers` grava em `catalogOffers` só os que a resposta final apresenta por marcador (`citedCodes`). Item que o modelo recebeu e não mostrou, ou que o cliente pediu no mesmo turno, não conta como oferta. No modo sugestão a gravação é na geração do rascunho, não na aprovação. O simulador não grava. `runOrderTool` lê as ofertas dos últimos 7 dias (`internalOffersForConversation`) e `snapshotItems` marca `origin` no item (`offerOrigins`: recomendação vence combinação; uma vez marcada fica).

- **Guard da agenda com os dois módulos ligados** (`ClaimState.catalog`, `lib/schedClaimGuard.ts`): "separei", "reservado" e "tudo certo" são fechamento de horário para a agenda, e "Reservado" é situação de item. `CatalogTurn.claimContext()` passa ao guard os nomes dos itens que o modelo já viu no turno e o rótulo do item, sem leitura nova; módulo desligado = sem contexto = guard de sempre. Com ele, `catalogTalk` tira da frase a situação do item ("{{p1.item}} está reservado"), a lista apresentada ("separei estas opções") e, só sem horário em jogo na conversa, o nome de item com palavra de agenda ("Certinho! A avaliação nutricional…") e o "Tudo certo!" de abertura. Voltam ao guard de sempre: mensagem com hora, dia ou período sem hora (data por extenso, mês, feriado, fim de semana: `CATALOG_PERIOD_CITED`, só deste caminho) e turno em que o cliente pediu para reservar, separar, segurar ou guardar (`ClaimState.customerAsksHold`, de `asksToHold` sobre as mensagens dele depois da última resposta). "Reservado" também não afrouxa com fechamento de ato na mensagem ("Pronto! A Kitnet está reservada.") nem seguido de "para" alguém ou uma data; só "para outro cliente" é situação do item. "Reservei" e "sua avaliação…" seguem barrados. Limites: "garantido" e "tudo certo com o seu pedido" ainda barram; se o cliente pediu a reserva, "está reservada para outro cliente" também barra e a IA precisa dizer de outro jeito ("não está disponível"); pedido de reserva feito antes da última resposta da IA, ou sem esses verbos ("fico com a Kitnet"), não é visto pelo léxico; e o juiz de afirmação (LLM) não recebe este contexto.

### O que é garantido e o que não é

| Garantido pelo servidor | Não conferido |
|---|---|
| Valor monetário digitado pelo modelo não sai | Benefícios, indicações e outras afirmações livres |
| Preço, nome e situação via `{{pN.item}}` vêm do cadastro | Nome ou disponibilidade escritos fora de marcador |
| Dois preços soltos não se misturam | Se o modelo escolhe o produto certo e pergunta quando há dúvida |

## Pedido e total

- O modelo não soma: chama `montarPedido` com itens (nome exato, código ou `pN`), variação, quantidade e `entrega`. A ferramenta é de leitura (resposta da mesma rodada é descartada).
- `internalResolveOrderItems` liga cada nome a produtos visíveis com nome ou código exato; sem correspondência única, volta `pendente` com as opções, sem total. Variação em dúvida ou quantidade inválida (0, negativa, fracionada, acima de 999) também. O modelo só conhece o nome da variação sem valor (`variantForModel`: "P R$ 55" vira "P"; repetido, "P (opção 1)"), também em `pedido_atual`, nas dúvidas e nos argumentos do repasse; um nome que serve a mais de uma volta `pendente` (`variantFromModel` = `null`), e em `remover` vale a que está no pedido. Quantidade ausente vale 1, e a orientação devolvida diz isso ao modelo; em `remover`, ausente tira o item todo. Item indisponível fica fora da soma e é avisado.
- `composeOrder` (`lib/catalogOrder.ts`) escreve o resumo; o servidor o coloca em `{{pedido}}` ou, em toda ação que mostra ou muda o pedido, antes do último bloco se o modelo esquecer (depois do texto, se há um bloco só). O título "Seu pedido:" sai uma vez: o do modelo é removido se for só título; se a frase disser mais ("Anotei seu pedido:"), ela fica e sai o do resumo (`appendOrder`). Frete e desconto não entram na soma. Só preço fixo entra na soma (`hasFixedPrice`); "a partir de" e sob consulta ficam "a combinar" e fora do total.
- Só serviços sob consulta = pedido sem linha de total (`totalCents: 0`). Há serviço = "Total" em vez de "Total dos produtos".
- `snapshotItems` guarda `name` e `unitPriceCents` do último cálculo (foto do item). A soma do atendente continua recalculando com o cadastro; a foto serve ao relatório e à separação. Pedidos antigos não têm a foto.
- **Fechamento** (`lib/catalogOrderClaim.ts`): o bloco da Loja manda chamar `requestHandoff` no turno em que o cliente confirma o pedido ou pergunta como pagar. Rede do servidor: sem repasse no turno, resposta que diz que a equipe foi avisada ou que o pedido está fechado (`claimsOrderHandedOff`, pt/es/en) volta uma vez ao modelo. Se ele insistir (ou não houver espaço para refazer), a frase do modelo NÃO basta: `CatalogTurn.finish` só abre o repasse se o CLIENTE fechou (`customerClosedOrder`: "pode fechar", "é isso", "como pago?", ou "sim" à pergunta de fechar; uma oração de recuo na mesma fala, como cancelar, "vou pensar", "ainda estou vendo" ou pedir desconto, vence). O "sim" só vale para pergunta de fechar/finalizar ou de passar/enviar O PEDIDO, e para as perguntas fixas do servidor, que aceitam mais respostas ("pode passar", "aham", 👍); "Quer que eu chame a equipe para ver o desconto?" não fecha. `montarPedido` ok não conta como fechamento: escolher um item também passa por ele. Sem essa evidência sai um texto que pergunta (`orderOpen`), e o "sim" fecha no turno seguinte. A pergunta nunca sai duas vezes seguidas: se o cliente respondeu e ainda não dá para dizer que fechou, o servidor abre o repasse com o resumo, o pedido segue `open` e sai `withTeam`. Se esse repasse falhar, a pergunta se repete. Em follow-up o turno falha. O simulador decide igual e conta em `actions`.
  - **Repasse do servidor** (`attendantCatalog.internalServerHandoff`, porta `createHandoffCore`, também o da resposta barrada): na mesma transação confere pausa, lead de outra pessoa, resposta humana desde o começo do turno, suspeita de robô, opt-out e IA desligada. Conversa retida = nada é criado.
  - **Dúvida em aberto**: o que `montarPedido` não conseguiu pôr no pedido fica em `CatalogTurn.doubts`; só uma mudança que dá certo numa rodada seguinte limpa ("ver" não). O repasse (do modelo ou do servidor) leva "Ficou em dúvida e NÃO entrou no pedido: …" e o pedido segue `open`.
  - **Situação** (`orderStatus`): `sent` só em repasse criado quando o CLIENTE fechou; `montarPedido` "ver" não conta, e repasse por outro assunto deixa o pedido aberto. Pedido `sent` só reabre se os itens mudarem. Mudou e o repasse do mesmo turno levou os itens novos (`changesSentOrder`): segue `sent`, é gravado na hora e tem a rede do repasse, sem pedir que o cliente feche de novo, mesmo que o motivo do repasse seja outro. Fica `open` com recuo, cancelamento ou pedido de desconto na mesma fala, item em dúvida, ou mudança depois do repasse. Sem mudança, `{{pedido}}` mostra o resumo enviado sem recalcular.
  - **A equipe está com o pedido enviado?** (`catalogOrders.internalCurrentForAttendant`, campo `team`): `holding` = repasse aberto, pausa ou lead com uma pessoa; `told` = uma pessoa aceitou o repasse que levou este resumo e devolveu a conversa; `none` = repasse rejeitado ou cancelado. Repetir "pode fechar" só é descartado em `holding`; nos outros casos cria outro repasse. "Já passei seu pedido" só passa em `holding`, ou em `told` se o cliente não está fechando agora.
  - **Textos do servidor** (`lib/catalogSafeReply.ts`, pt/es/en): cada um diz só o que aconteceu; repasse que falhou não promete retorno. O resumo do pedido sai com os rótulos no idioma do cliente (`orderTextIn`); o guardado, que a equipe lê, fica em português.
  - **Nunca mudo depois do repasse**: um fechamento completo pede até 9 chamadas (consulta, `montarPedido` 2x, repasse, cadastro, resposta) e o teto do turno é 6, então até 6 chamadas do catálogo não o gastam (`CatalogTurn.fitBudget` ajusta `context.maxToolCalls`). Se ainda estourar com o repasse criado, fica só a resposta da rodada, ou a do servidor (resumo + "passei para a equipe"). Rodada descartada pelo atendente (vazamento, agenda, teto) é desfeita na conta (`undoDiscardedRound`).
  - **Rede do repasse** (`catalogHandoffReply.ts`): se o turno morrer (modelo fora do ar, resposta vazia), a nova tentativa pararia em `handoff_pendente`. Só com a Loja ligada e quando o repasse leva o pedido (fechamento, mudança de pedido enviado, dúvida no fechamento, ou o repasse no lugar da pergunta repetida), `CatalogTurn.armReply` agenda `internalSend`, também quando a resposta foi barrada. Repasse por outro assunto não tem rede. Ela só age se a fila terminou sem resposta, encerra a run órfã e, antes de falar, confere de novo tudo o que o turno normal confere: módulo e Loja, plano, repasse ainda aberto, `aiOnHold` desde o começo do turno e `evaluateEligibility` inteira com o repasse neutralizado (opt-out, robô, horário, bridge, janela, standby). Os tetos de resposta não: valem os da abertura do turno. Vale igual para envio e rascunho; é rascunho quando o turno só podia ser rascunho (`forceSuggest`) ou o perfil não está em autopilot. O texto passa pela trava de vazamento e pelo formato do canal. O pedido não vai junto: `saveForHandoff` já o gravou, e a equipe pode tê-lo concluído.
  - **O que a equipe lê** no repasse não tem marcador: no resumo ele é renderizado (`handoffFields`); no motivo e nas ações vira só o nome do item, porque esses argumentos voltam ao modelo; sem tradução, sai.
  - O simulador tem 4 rodadas fixas (`attendant.ts`), a produção mais: `simulateTool` avisa o modelo na penúltima, e com o repasse já feito mostra o fechamento do servidor.
  - É por padrões. Fechamento dito de outro jeito pelo cliente custa uma pergunta a mais, não um repasse errado. Resposta que segue o fechamento sem afirmar nada ("Fica pix ou cartão?") depende da instrução.
- No mesmo turno, o repasse (`requestHandoff`) recebe o resumo no começo; com pedido pendente na mesma rodada, o repasse é recusado.
- O pedido é guardado por conversa (`catalogOrders`, porta `lib/catalogOrderStore.ts`): a ação (`adicionar`, `remover`, `definir`, `ver`, `limpar`) é aplicada por `mergeOrder` sobre o guardado e recalculada com preços atuais. `adicionar` com a lista inteira repetida não dobra. O modelo recebe `pedido_atual` sem valores.
- Gravação no envio (`internalCommitAiReply`) ou na aprovação do rascunho; no repasse de fechamento o pedido fica `sent` e o resumo vai junto. Parado há `ORDER_IDLE_MS` (24 h), concluído ou descartado: o próximo começa do zero.
- Na conversa, a equipe vê o cartão "Pedido" (`ConversationOrderCard`) e usa Concluir ou Descartar (`inbox:reply`), com link para a aba Pedidos. Não há baixa de estoque.

## Pedidos e vendas (aba Pedidos)

- **Situação mostrada** (`displayStatus`, `lib/catalogOrderReport.ts`), calculada e não gravada: `closed` = Vendido; `sent` = Com a equipe (nunca vira abandonado); `open` recente = Em montagem; `open` parado há 24 h = Abandonado; `discarded` = Descartado. Sem cron nem status novo.
- **Busca por período** (`rangeFor`): "Todos" pela criação (`by_organization` + `_creationTime`); cada situação pela última alteração (`by_organization_and_status_and_updated`). Para vendido e descartado, `updatedAt` é a hora da conclusão. O `now` vem do cliente (`useRoundedNow(60_000)`), porque query não lê relógio; período aceito: desde 2020, no máximo 400 dias (`validPeriod`).
- **Funções** (`convex/catalogOrders.ts`): `listOrders` (paginada, `inbox:view_all`), `getOrderDetail` (`null` para quem não pode ver; itens com foto do produto atual, quem separou), `getSalesSummary` (`reports:view`: vendido, ticket médio, mais vendidos só com itens que têm a foto do preço, contagem dos montados no período para a conversão; lê até 2.000 de cada lado e marca `partial`), `listForLead`/`listForContact` (até 20, índice `by_lead`). Módulo desligado: vazio ou `null`.
- **Concluir = venda confirmada.** `finishOrder` aceita `markLeadWon` (a tela manda marcado por padrão) e devolve `{leadWon, reason?}`: acha a etapa `isClosedWon` do funil do lead e move por `moveLeadToStageCore` com `finalValue = totalCents/100` (`lead.value` é em reais) e `metadata.via:"catalog_order"`. Lead já ganho (`already_won`), funil sem etapa de ganho (`no_won_stage`) ou sem lead (`no_lead`): o pedido conclui e o lead fica. Emite `order.completed`/`order.discarded` via `scheduleWebhookEvent`.
- **Separação** (`setItemPicked`, `inbox:reply`): só com o pedido Com a equipe ou Vendido; `catalogOrders.picking` guarda `{key: code|variant, by, at}`; marcação de item que saiu do pedido é ignorada (`pickedKeys`). Só a separação completa grava auditoria e atividade no lead. A tela copia a lista (`separationText`) ou imprime numa janela própria (`separationPrintHtml`, texto escapado).
- **Venda por recomendação e combinação**: `summarizeSales` soma `recommendation*`/`pairing*`; a aba mostra "Vendido por recomendação" e "Vendido por combinação".
- **Venda por envio da equipe**: em `finishOrder` com `closed`, item SEM origem cujo código foi enviado na conversa nos 7 dias anteriores (`TEAM_SEND_WINDOW_MS`) ganha `origin: "team"` (`withTeamOrigin`, `lib/catalogOrder.ts`); a origem da IA nunca é trocada. `summarizeSales` soma `team*` e a aba mostra "Vendido por envio da equipe". Limite: só conta venda registrada como pedido concluído.
- **Carteira por responsável** (`docs/architecture/security.md`): o pedido segue a conversa dele. `getForConversation` usa `canAccessConversation`; `getOrderDetail` e as mutations `finishOrder`/`setItemPicked` usam `canSeeConversationId` (fora da carteira = `null` ou "Pedido não encontrado", sem gravar nada); `listOrders` filtra a página já lida; `listForLead`/`listForContact` exigem `canAccessLead`/`canAccessContact` e filtram cada pedido pela conversa. `getSalesSummary` devolve `null` ao restrito (mesma regra do resumo diário).
- **Tela**: aba `?aba=pedidos` (visível com `inbox:view_all`; cartões com `reports:view`), filtros `?periodo=hoje|7dias|mes|mes-passado` e `?situacao=` (replace), pedido aberto `?pedido=<id>` (push, `useOpenEntityParam`). Períodos no fuso da org (`periodRange`, `lib/agendaZone`). Bloco "Pedidos" na aba Detalhes do lead (`CustomerOrdersBlock`, lazy) e na aba Informações do contato (some sem pedidos); atalho "Vendas pelo catálogo este mês" no Painel (`modules.catalog && reports:view`).

## Envio de produtos pela equipe

- **Botão** "Enviar produtos" no composer, ao lado do clipe: módulo ligado, conversa aberta, fora da nota interna. Também no composer da aba Conversa do lead. A janela `ProductSendPicker` é lazy e fica sob `ErrorBoundary`.
- **Busca** `catalogSend.searchForSend`: qualquer membro; a busca do catálogo (com correção de digitação) mais o código externo exato; sem texto, os primeiros por nome; ocultos só com "Incluir ocultos"; módulo desligado = vazio. Devolve a moeda da org para a prévia. `assertConversationAccess` na prévia e de novo na gravação.
- **Sequência** (`buildProductSendParts`, a mesma na prévia e no servidor): abertura opcional (até 1000 caracteres), uma foto por produto e, no fim, os sem foto (ou com foto que falhou) numa mensagem só, `• Nome por R$ x`. Legenda = `productCaption` em `lib/catalogAi.ts`: IA e equipe escrevem igual. Variação: `Nome — Variação`; com preço próprio mostra só ele. Até `MAX_PRODUCTS_PER_SEND` = 10; repetido sai uma vez.
- **Envio** `catalogSend.sendProducts` (action): `internalPrepareSend` confere `inbox:reply`, módulo, modo leitura e os produtos (da org da conversa); as fotos passam por `catalogPhotos.internalPreparePhoto` uma de cada vez (JPEG); `internalCommitSend` reconfere tudo e roda as guardas do envio comum (`assertConversationSendAllowed`, `assertGroupConversationSendable`, `assertManualSendAllowed`), grava uma mensagem por parte (`senderType` humano, `createdAt` em sequência, `metadata.productSend`), liga a foto à sua mensagem e chama `applyOutboundMessageSideEffects` por parte. Uma auditoria para o envio inteiro e no máximo um aceite de número sem WhatsApp. Recusado ou com erro: as fotos preparadas saem (`internalDiscardUnlinkedFiles`).
- O WhatsApp manda só o primeiro anexo de uma mensagem; por isso cada foto é uma mensagem própria. Instagram e Messenger separam foto e texto; canais sem despacho (e-mail, webchat) só gravam.
- Cada produto enviado vira uma linha em `catalogProductSends`.

## Combinações (produtos que combinam)

- Tabela `catalogPairings`: `trigger` (palavras no nome, categoria ou etiqueta, ou `Característica: valor` com `traitTrigger`) → `suggestions` (texto de busca ou código de produto). Até 100 regras; `settings:manage`; aba "Combinações" com prévia (`previewPairing`). Quem configura sem ser da gestão recebe em `unavailable` só quantas ofertas são de item apagado ou que não vê, e `savePairing` as mantém.
- `ruleApplies` casa o gatilho pelos atributos do produto. A tela da regra tem "Por palavras do produto" ou "Por característica".
- `internalSearchForAttendant` devolve `pairs`: até 3 tipos, 2 produtos cada, só visíveis e disponíveis; busca por texto exige todas as palavras (`containsWords`). Vai ao modelo como `combina_com`/`catalogo_combina_com`, sem valores. Quantas ofertas fazer é instrução do bloco do catálogo.

## Perfil e vocabulário

- **Vocabulário livre por empresa** (`catalogProfileTraits`: `name`, `key` sem acento, `values[{value, synonyms}]`, `multi`, `order`; índices `by_organization`, `by_organization_and_key`). Até 15 características, 30 valores, 10 sinônimos, 60 caracteres; sem ";" (é o separador). Funções em `catalogProfile.ts`: `listTraits` (qualquer membro), `saveTrait`/`removeTrait`/`reorderTraits`/`applyTemplate` (`settings:manage` + módulo, auditoria `catalogProfileTrait`), `suggestTraitsFromCatalog` (atributos já usados, até 2.000 produtos) e `profileCoverage`. Apagar uma característica não mexe nos produtos.
- **Onde o perfil mora**: nos `attributes` do produto, uma entrada por característica, valores separados por ";" (`Ocasião: noite; academia`), o mesmo formato que a planilha exporta e importa. `readProfile` lê só valores do vocabulário (sinônimo e plural simples viram o valor canônico; o resto vai em `unknown`); `writeProfile` troca (`replace`) ou soma (`add`) só as características citadas e mantém os demais atributos; característica `multi:false` fica com um valor.
- **Modelos prontos** (`PROFILE_TEMPLATES`): perfumaria, cosméticos, moda e petshop, com sinônimos. `applyTemplate` soma ao que existe (`mergeTemplate`), nunca apaga.
- **Gravação nos produtos**: `catalog.applyProfiles` (até 100, `settings:manage`, `normalizeProduct`, `sameContent`, uma auditoria por lote; confere a extensão Loja). Usada pelo formulário (chips que regravam o texto de atributos, `src/lib/catalogProfileForm.ts`), por "Definir característica" e pela revisão da IA.
- **"Gerar perfil com IA"** (`catalogProfileAi.suggestProfiles`): até 20 produtos por chamada, 10 por pedido ao modelo; gates antes do modelo (`settings:manage` + conta com e-mail, módulo, `orgAiActive`, teto de gastos, vocabulário); modelo `classify`, raciocínio desligado, `temperature 0`, JSON; texto do produto dentro do envelope não confiável; resposta cortada é descartada; `validateProfileReply` aceita só códigos pedidos e valores do vocabulário. Não grava nada: a tela mostra a revisão e grava pelo `applyProfiles`. Custo em `agentRuns` (`catalog_profile`, rótulo "Perfil dos produtos" no uso).
- **Tela**: aba `?aba=perfil` (modelo pronto, "Sugerir do catálogo", lista com editar, ordem e apagar); seção "Perfil" no produto com "Sugerir com IA" (produto já salvo); na barra dos selecionados, "Definir característica" e "Gerar perfil com IA"; filtro "Sem perfil" (`listProductRows.profileKeys`; não vale para a exportação).

## REST, webhooks e MCP

### REST

`/api/v1/catalog/*`: nove rotas. Rota fina em `router.ts` → `lib/catalogRestHttp.ts` (lê o pedido; campo desconhecido = 400) → `internal*` de `catalogRest.ts` → os núcleos do app em `lib/catalogItemOps.ts` (`createItemCore`, `updateItemCore`, `importItemsCore`), `setItemAvailabilityCore` e `flagItemCore`. Contrato em `openapiCatalog.ts` e `llmsTxt.ts`.

| Rota | Permissão | Núcleo |
|---|---|---|
| `GET /api/v1/catalog/items` | `view` | `listItems`/`searchProducts` |
| `GET /api/v1/catalog/items/get` | `view` | `getItemDetail` |
| `GET /api/v1/catalog/fields` | `view` | `catalogFields.listFieldDefs` |
| `POST /api/v1/catalog/items/create` | `edit_own` | `createProduct` (dono e visibilidade decididos no núcleo) |
| `POST /api/v1/catalog/items/update` | `edit_own` | `updateProduct` (+ `assertCanEditItem`) |
| `POST /api/v1/catalog/items/availability` | `edit_own` | `setItemAvailability` |
| `POST /api/v1/catalog/items/upsert` | `edit_own` | `importProducts`, item a item |
| `POST /api/v1/catalog/items/archive` | `edit_own` | `updateProduct` com `visible: false` |
| `POST /api/v1/catalog/items/flag` | `view` | `flagItem` (quem vê o item sinaliza) |

- **Gravações em paralelo**: `catalogTotals`, `catalogWords` e `catalogFacets` são poucas linhas por organização, gravadas na transação do item (o teto de itens não tem corrida). Muitas gravações simultâneas disputam essas linhas; quando o Convex esgota as tentativas dele, a rota repete a mutation (4 vezes, espera sorteada) e, se ainda falhar, responde 503 pedindo para repetir. A importação em lote não tem esse problema.
- **Módulo desligado** = 403 "Permissão insuficiente", igual a chave sem a categoria (`withoutDisabledModules`). Item invisível = o 404 de item inexistente.
- **Arquivar** = `visible: false`. A API não exclui.
- **Idempotência**: dois escopos novos, `catalog_item_create` e `catalog_items_upsert`; a prévia `dryRun` não gasta a chave. `REST_IDEMPOTENCY_RESULT_MAX_CHARS` = 64 mil caracteres, para caber a resposta de um lote de 100 itens.
- **Auditoria** (`catalogActor`, `lib/catalogSideEffects.ts`): `human` no app, `api` por chave de pessoa (`metadata.actsAs: "agent"` quando a chave é de agente), `ai` para membro IA. Não escreva `actorType` à mão.
- **Lote**: a linha acha por `externalCode` e depois por `code`. Item novo só com `externalCode` recebe o mesmo texto como código: com o código derivado do nome, um item homônimo seria sobrescrito. Linha que fica inválida depois de mesclada com o item é erro da linha.
- **Fotos** (`catalogRestPhotos.ts`, `"use node"`): autoriza → `safeFetch` → confere o conteúdo com `sharp` → `registerCatalogUpload`. Falha vira aviso; gravação recusada apaga as baixadas. O lote guarda só o endereço, como a planilha.

### Webhooks

- Eventos `catalog.item.created`, `catalog.item.updated`, `catalog.item.availability_changed` e `catalog.item.removed`: saem da comparação antes × depois (`openItemWrites` emite no `flush`; quem usa `db.patch` direto chama `emitItemChange`). Um evento por item (lote de até 100 por mutation).
- Item `admins` não emite nada (webhook é da organização inteira). Item que deixa de ser da equipe emite só id e visibilidade. A observação nunca vai.
- Exceção: a importação por planilha do app (`catalog.importProducts`) manda UM `catalog.items.imported` por lote gravado, com `runId`, contagens e ids, sem item de gestão. Desfazer a importação manda o mesmo evento, um por lote. `removedItemIds` = passou a ser da gestão ou foi excluído pelo desfazer. A alteração em massa "fora da planilha" continua um por item.
- `catalog.item.removed` (`{ itemId, code? }`): item da equipe excluído (menos pelo desfazer, acima). O código automático contém o nome e não vai. Excluir item de gestão não emite.
- No feed, a área `catalog` exige `catalog: view`.
- Pedido: `order.completed` e `order.discarded` (ver "Pedidos e vendas").
- Nome ou preço de item de gestão nunca vai a webhook, auditoria aberta ou prompt.

### MCP

`mcp-server/src/tools/catalog.ts`: nove `crm_catalog_*`, uma por rota (`crm_catalog_search`, `crm_catalog_get_item`, `crm_catalog_list_fields`, `crm_catalog_create_item`, `crm_catalog_update_item`, `crm_catalog_set_availability`, `crm_catalog_upsert_items`, `crm_catalog_archive_item`, `crm_catalog_flag_item`); total de 117 para 126. Os objetos aninhados do zod são `strict` (a REST recusa campo desconhecido). `dryRun` é obrigatório em `crm_catalog_upsert_items` (na REST o padrão é `false`). Publicar só depois do deploy do backend com as rotas.

## Telas

- Rota `/app/catalogo` (`src/appRoutes.tsx`, lazy, `CatalogPage`), abas na URL (`?aba=`): Produtos, Perfil, Combinações, Pedidos e Integrações (só anúncio, "Em breve").
- Componentes em `src/components/catalog/` (página, abas, linhas, barra de massa, categorias e marcas, fotos, combinações, modais, sinalizações, `CatalogFlagsNotice`). Pedidos em `orders/`, perfil em `profile/`, envio em `send/`, configurações em `settings/`.
- Pontos de entrada em telas existentes: lazy (`SEAMS` em `catalogSeams.test.ts`), montados só com `modules.catalog` e sob `ErrorBoundary` onde a tela já usa um: conversa (`Composer.tsx`, envio de produtos e cartão "Pedido" em `ConversationOrderCard.tsx`), ficha do lead (`LeadDetailsTab.tsx`, bloco Pedidos), ficha do contato (`ContactDetailPanel.tsx`), Painel (`DashboardOverview.tsx`, atalho de vendas), Configurações (`CatalogSettingsPanel.tsx`, `registry.ts`, `DataSection.tsx` para a exportação) e o perfil do atendente (`AttendantProfilePanel.tsx`).
- Nome do item: `useCatalogVocab(organizationId)` (`src/components/catalog/useCatalogVocab.ts`). Texto de tela usa o nome configurado (produto, serviço, consulta) e frases sem concordância de gênero.
- A tela não refaz regra de acesso: lê `getViewerAccess` e os campos de cada linha. Preço na tela: `catalogPriceLabel` (`src/lib/catalogForm.ts`).
- Filtros, massa e fotos: `src/lib/catalogFilters.ts`, `catalogBulk.ts`, `catalogImages.ts` (puro). Estado de filtro na URL.
- Edição rápida e ações em massa usam `bulkUpdateProducts` (até 100 por chamada; `src/lib/catalogBulk.ts` envia em lotes). Cada lote gera um registro de histórico; produto de outra organização é ignorado.
- "Categorias e marcas" renomeia e junta grafias pela mesma mutation. Reimportar a planilha sobrescreve essas edições.
- Conteúdo da foto enviada pela tela: a mutation só vê o tipo declarado; `catalogPhotos.internalCheckUpload`, agendada no registro, confere com o mesmo `sharp` da REST e apaga a solta que não é imagem (salvar com ela pede "Envie de novo"). Item salvo antes da conferência fica com o arquivo.
- Fotos enviadas pela tela: a tela reduz para JPEG (lado maior 1600 px), envia (`generateImageUploadUrl`) e registra com `saveProductImage` (`settings:manage`, JPG/PNG/WebP, 5 MB, cota da organização, arquivo `other` com `metadata.kind:"catalog_image"`). O endereço entra em `imageUrls`; `imageFiles` liga endereço a arquivo. `reconcileProductImages` (`lib/catalogImageOps.ts`) apaga o que saiu da lista; excluir o produto apaga as fotos; `discardProductImages` limpa o formulário fechado sem salvar. Foto enviada que a faxina já apagou e que ainda está na lista recusa a gravação ("Envie de novo"). Reimportar mantém as fotos enviadas. `http` só é aceito para `localhost`.
- Anexos (`saveItemAttachment`, `metadata.kind: "catalog_attachment"`): só vale se quem salva é quem enviou e nenhum item o usa.
- Faxina (`convex/catalogCleanup.ts`, cron diário às 08:10 UTC): apaga foto e anexo enviados há mais de 24 h que nenhum item usa. Só lê arquivo de organização com o módulo ligado, na janela de 8 dias; sem limite de dias, por `catalogCleanup:internalSweepOrgUploads` (`dryRun` padrão `true`).
- Configurações: `?secao=catalog` (liga e desliga o módulo).

## Operação: backfills da publicação

O passo 1 roda JUNTO do deploy; os outros, na ordem, depois dele. Todos `internal*`, `dryRun` padrão `true`, por cursor e idempotentes. Quem roda é quem cuida do deployment. **Primeiro `dryRun`**: prévia com `'{"countAll":true}'` (ou `'{}'` onde o padrão já é prévia); execução com `'{"dryRun":false}'`. Banco sem nenhum item de catálogo: os passos 2 a 5 contam zero.

| # | Comando | O que faz | Sem ele |
|---|---|---|---|
| 1 | `npx convex run opsCatalog:internalBackfillCatalogReleased '{"dryRun":false}'` | Libera (`released`) quem já tem o módulo ligado e grava a extensão Loja ligada. **Rodar UMA vez.** | Quem já usava não consegue religar o módulo |
| 2 | `npx convex run opsCatalog:internalBackfillCatalogScope '{"dryRun":false}'` | Grava `visibility` e `scopeKey` | Item antigo não aparece nas listas por escopo |
| 3 | `npx convex run opsCatalog:internalBackfillCatalogSearchText '{"dryRun":false}'` | Recalcula o texto de busca (valores dos atributos) | A busca não acha por atributo |
| 4 | `npx convex run opsCatalog:internalBackfillCatalogWords '{"dryRun":false}'` | Conta o item no vocabulário, no total da organização e nas opções de filtro (`catalogFacets`) | Sem correção de digitação, o teto de itens ignora os antigos e `listFilterOptions` omite categorias, marcas e etiquetas deles |
| 5 | `npx convex run opsCatalog:internalRecodeManagementAutoCodes '{"dryRun":false}'` | Dá sufixo aleatório ao código automático de item de gestão antigo | O sufixo do item da equipe de mesmo nome denuncia o de gestão |

- Liberação pelo terminal, reserva do painel `/admin` (`dryRun` padrão `true`):
  - `npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all","dryRun":false}'` (`closed`, `selected` ou `all`). Sem usuário para assinar, a troca fica só no log da função, não em `platformAdminAudit`.
  - `npx convex run opsCatalog:internalSetCatalogReleaseState '{"organizationId":"…","state":"blocked","dryRun":false}'` (`released`, `blocked` ou `default`).
- O passo 1 pula organização bloqueada.
- O passo 1 é de transição, uma vez: rodar de novo libera outra vez quem está com o módulo ligado e foi devolvido ao padrão no painel.
- Voltar de `blocked` para `default` não restaura a liberação anterior; para isso, `released`.
- Volta de versão: com alguma organização com `settings.catalog.blocked`, o deploy do schema anterior falha na validação. Desbloquear antes (`released` ou `default` removem o campo).
- Depois do deploy, rodar `npx convex run platformFeatureUsage:internalRefreshFeatureUsage '{}'`: sem isso, "Uso por funcionalidade" mostra zero em `catalog_module` até o próximo cron diário.
- `internalSetCatalogReleased` libera ou retira a liberação de uma organização específica (forma antiga; liberar tira o bloqueio, retirar não mexe em quem está bloqueada; o retorno traz `stateBefore` e `stateAfter`, também na prévia). Mudar a liberação grava a escolha da Loja que valia antes (`setCatalogReleased`). Exceção: organização antiga que DESLIGA o módulo antes do passo 1 e é liberada à mão religa o módulo sem a Loja. Os dados ficam; a Loja se liga em Configurações. Por isso o passo 1 roda junto do deploy.
- Reparo, fora da sequência: `catalogFlags:internalRequeueOrphanFlags` (responsável e escopo de sinalização aberta).
- Os backfills trabalham por cursor: com `dryRun` em `false` seguem sozinhos até o fim; cada chamada devolve a página e o cursor. Conferir a contagem antes com a prévia.

## Limites conhecidos

- Sincronização com fontes externas (catálogo do WhatsApp, lojas virtuais) não existe; `externalCode` só guarda o código.
- Estoque e disponibilidade por variação; foto por variação; REST e MCP de pedidos.
- Variações e atributos em campos próprios no formulário.
- Apelidos sugeridos para grafias distantes; busca por similaridade (embeddings) para sinônimos fora do vocabulário.
- Chave própria para balões e fotos, sem depender do módulo.
- Copiloto e agente de grupo não usam o catálogo; tela para o registro de valores usados (`agentRuns.catalogUsed`) não existe.
- Exclusão de item pela API: não existe (a API arquiva).
- Venda por envio da equipe só conta pedido concluído; pedidos hoje são montados pela IA.
- Importação ainda não lê atributos parciais: atributos substituem a lista inteira quando a planilha traz algum atributo preenchido.
- Busca: candidatos por termo são limitados (200). Termo muito genérico num catálogo grande pode deixar itens de fora.
- Correção de digitação só corrige quando o índice não acha nada; sinônimos e grafias distantes dependem de apelidos.
- Resumo de vendas lê até 2.000 de cada lado (`partial`). Contador mensal só se alguma organização passar disso.
- Detecção de preço no texto da IA é por padrões; formas por extenso ou número solto sem contexto podem passar.
- Itens privados (`p:<dono>`), copiloto, agenda e item de interesse no lead: ficam para a próxima entrega.

## Decisões

- **Pedido sem estoque**: o pedido é um resumo conferido por uma pessoa; o sistema não reserva nem baixa quantidade.
- **Vendas sem contador**: o resumo da aba Pedidos é uma leitura por faixa de índice (teto 2.000, `partial`).
- **Genérico**: nada de campos por ramo fixos; `attributes`, `tags`, `variants` e `fields` absorvem as diferenças.
- **Centavos inteiros** para nunca arredondar preço.
- **Determinismo no servidor**, não no prompt: busca, preenchimento, recomendação e conferência são código.
- **Cópia local** (em vez de consultar sistema externo a cada turno): ordem estável, sem dependência de rede no atendimento.
- **Sem gate de plano** no módulo: a liberação é da plataforma (modo global e exceção por organização).
- **Serviço e forma de preço são duas marcações independentes** (`itemType`, `priceMode`): há serviço com preço fixo (corte de cabelo) e produto sem preço fixo (móvel planejado). Os dois campos são opcionais e o padrão não é gravado, então nenhum produto muda e não há migração.
- **`externalCode` não substitui `code`**: `code` segue como chave da reimportação.
- **Sob consulta grava `priceCents: 0`** (o campo continua obrigatório em todas as leituras), e todo texto ao cliente passa por `priceValueText`/`productPriceText`.

## Testes

Os guards de build estão em "Portas únicas e guards de build". Principais arquivos de teste (nomes, para localizar):

| Arquivo | Cobre |
|---|---|
| `convex/lib/catalog.test.ts` | Normalização, busca, erro de digitação, planilha |
| `convex/catalogList.test.ts` | Lista com filtros por visão e papel, busca filtrada, limites da entrada |
| `convex/catalogWords.test.ts` | Vocabulário em toda escrita, backfill, teto de itens |
| `convex/catalogReads.test.ts` | Documentos lidos por chamada num catálogo de 2.300 itens |
| `convex/catalog.test.ts` | Permissões, isolamento, módulo, auditoria, importação, massa |
| `convex/catalogAccess.test.ts`, `convex/catalogAccessPort.test.ts` | Porta de acesso; toda função que toca o catálogo passa por ela |
| `convex/catalogAvailability.test.ts`, `convex/catalogAvailabilityPort.test.ts` | Disponibilidade, carimbos, porta de gravação |
| `convex/catalogPrices.test.ts`, `convex/catalogPricePort.test.ts` | Preço com vigência e porta de preço |
| `convex/catalogFields.test.ts`, `convex/catalogItemFields.test.ts`, `convex/catalogFieldOps.test.ts` | Campos do ramo e modelos |
| `convex/catalogFlags.test.ts`, `convex/catalogFlagNotify.test.ts` | Sinalizações e aviso |
| `convex/lib/schedClaimGuard.catalog.test.ts` | Guard da agenda com o catálogo ligado: fala de item passa, promessa de horário barra, corpus da agenda igual |
| `convex/catalogRelease.test.ts`, `convex/catalogReleasePort.test.ts` | Quem pode ligar o módulo, painel, ops e porta do modo global |
| `convex/catalogSeams.test.ts` | Costuras com o resto do sistema |
| `convex/catalogContract.test.ts` | Escopo gravado, regravação, tabelas registradas |
| `convex/catalogOffParity.test.ts` | Módulo desligado = comportamento da `main` |
| `convex/catalogImages.test.ts` | Envio, apagamento, reimportação, isolamento |
| `convex/catalogPairings.test.ts` | Regras, gatilho por característica, escolha dos complementos, permissões |
| `convex/lib/catalogProfile.test.ts`, `convex/catalogProfile.test.ts` | Vocabulário, leitura e escrita com ";", modelos, sugestões, recomendação, validação da IA |
| `src/lib/catalogProfileForm.test.ts` | Perfil ⇄ texto do formulário |
| `convex/catalogOrder.test.ts`, `convex/lib/catalogOrderReport.test.ts`, `convex/catalogOrders.test.ts` | Soma, ações do pedido, situação, separação, conclusão, origem |
| `convex/catalogScreens.test.ts`, `convex/catalogItemExtras.test.ts` | Acesso da pessoa, ficha, quantidade, observação, link e anexos |
| `convex/catalogImportOwn.test.ts`, `convex/catalogImportOptions.test.ts`, `convex/lib/catalogImportOptions.test.ts` | Importar só os próprios, opções, célula vazia, campos à escolha, alerta, modelo |
| `convex/catalogImportRuns.test.ts` | Desfazer, isolamento, poda |
| `convex/lib/catalogExport.test.ts`, `convex/catalogExport.test.ts` | Filtro, colunas, CSV, Excel e ida e volta com a importação |
| `convex/catalogExternalCode.test.ts`, `convex/lib/catalogExternalCode.test.ts` | Código externo: unicidade, importação, isolamento |
| `convex/catalogSend.test.ts`, `convex/lib/catalogSend.test.ts` | Busca, sequência, foto que falha, permissão, venda por envio da equipe |
| `convex/catalogAttendant.test.ts`, `convex/catalogAttendantGoldens.test.ts`, `convex/lib/catalogAttendant.test.ts` | Turno completo com modelo simulado, recomendação com motivo, follow-up, ferramenta por organização; cenários fictícios |
| `convex/catalogLeakHunt*.test.ts`, `convex/catalogFileAccess.test.ts` | Quem não vê o item de gestão não o alcança por app, REST, IA, arquivo, exportação, auditoria, sino e webhook |
| `convex/lib/catalogFieldMarker.test.ts`, `convex/lib/catalogSafeReply.test.ts`, `convex/lib/catalogAlternatives.test.ts` | Marcador de campo, idioma do texto de reserva, escolha das alternativas |
| `convex/catalogKnowledge.test.ts` | Preço nos textos da empresa |
| `convex/catalogServices.test.ts` | Serviço e forma de preço |
| `convex/catalogMemberScope.test.ts` | Carteira por responsável |
| `convex/catalogRest.test.ts`, `convex/mcpCatalogTools.test.ts`, `convex/catalogPhotos.test.ts` | REST, MCP e fotos |
| `src/components/catalog/catalogScreen.test.tsx`, `src/components/catalog/catalogPage.test.tsx`, `src/components/catalog/catalogVocab.test.tsx`, `src/components/catalog/shopExtensionOff.test.tsx` | Componentes alimentados por props, vocabulário, extensão desligada |

Telas com consulta ao servidor (página, janelas de importação e exportação, detalhe do pedido) não têm teste de componente; a regra do projeto testa só componentes alimentados por props, e a lógica delas está nos testes de `src/lib/catalog*`.

## Idiomas

- Telas e rótulos do catálogo usam o Lingui (`t`, `<Trans>`, `defineCopy`); as frases estão em `pt-BR`, `es` e `en` (`npm run i18n:extract`, sem frases faltando).
- Mensagens de erro do servidor (`ConvexError`) e rótulos de campos e modelos de perfil são traduzidos por texto exato em `src/i18n/server-messages/{en,es}.json` via `tServer`.
- Frases sem concordância de gênero para o nome do item (`useCatalogVocab`).
- Ficam em português de propósito: o que é enviado ao cliente (lista de produtos, resumo do pedido, lista de separação, legenda), os nomes de colunas da planilha e mensagens dinâmicas do servidor.
