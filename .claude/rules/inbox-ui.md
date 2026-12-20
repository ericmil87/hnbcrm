---
paths:
  - "src/components/inbox/**"
  - "src/components/Inbox.tsx"
  - "src/components/leads/detail/**"
  - "src/components/contacts/detail/**"
  - "src/components/settings/TranslationPanel.tsx"
  - "src/hooks/use*Conversation*.ts"
  - "src/hooks/useInboxFilters.ts"
  - "src/hooks/useVisualViewport.ts"
  - "src/hooks/useKeyboardViewportBox.ts"
  - "src/lib/inboxState.ts"
  - "src/lib/threadPaging.ts"
  - "src/lib/chatViewport.ts"
  - "src/lib/keyboardSheet.ts"
  - "src/lib/attachmentBox.ts"
  - "src/lib/composer*.ts"
  - "src/lib/translation*.ts"
---

# Inbox UI: chat tokens, mobile chat, translation

Detail: `docs/architecture/inbox.md`, `docs/architecture/translation.md`, `docs/architecture/frontend.md`.

## Chat tokens
- Chat tokens are mandatory in conversation code: `bg-chat-bg|chat-header|chat-send`, `bg-composer`, `bg-composer-field`, `bg-bubble-in|out|ai|note|system`, `text-bubble-out-fg|out-label|ai-label|note-label|in-link|out-link|system-fg`, `border-bubble-note-border`, `text-tick-read`, `bg-badge-unread` + `text-badge-unread-fg`, `shadow-bubble`, `.chat-wallpaper`. Inside the outbound bubble use `bubble-out-fg[/N]` instead of `white` (never `/70` or `/60` on text). `getBubbleStyle` (`inbox/MessageBubble.tsx`) is covered by `inbox/bubbleStyle.test.ts`.

## Tradução automática (v0.80)
- `message.content` é o texto de fio; a versão da equipe vem de `translatedText` e o estado de `metadata.translation`. Renderize por papel/estado (recebida `done` = tradução principal com original sob "Ver original"; enviada `done` = o que o lead recebeu), nunca um no lugar do outro sem rótulo, e nunca grave texto em `metadata.translation`. `bubbleTranslation()` decide; com o módulo desligado só a enviada retida (`outbound_pending`/`outbound_failed`) mantém "Tentar de novo"/"Enviar sem traduzir", e `long_text` esconde o "Tentar de novo".
- Chip de idioma = pílula + `Popover` (folha inferior no celular), `Languages` e código curto ("ES · auto"); nunca bandeira emoji, idioma não é país. Nota interna nunca traduz (sem chip, prévia nem botão "Traduzir").
- Prévia do composer: só o motivo `same_language` vira `language:"off"`; qualquer outro `skipped` (`short`, `long_text`, `low_confidence`, `ask_mode`, desconhecido) envia sem args e o servidor decide (`planTranslatedSend`). Sem atalho para "sem traduzir": Ctrl/Cmd+Enter é Enter comum, "Sem traduzir" é só o botão da prévia.
- Campo `readOnly` (`fieldReadOnly`) enquanto o Enter espera a prévia (teto de 4 s no "Revisar rápido"); "Revisar antes de enviar" nunca envia sem prévia mostrada. O contador de caracteres mede o texto traduzido (`textForCounter`).
- Todo controle que escreve (chip, "Aplicar ao contato", "Sem traduzir", "Tentar de novo", aviso com escolha) exige `can("inbox","reply")`; sem permissão o chip vira `role="status"` somente leitura. Preferência "Mostrar original junto" é local do visualizador (`translationPrefs.ts`, `localStorage` em try/catch).

## Conversa no celular (modo WhatsApp)
- Conversa aberta no celular = tela cheia (`useChatModeActive`); nada de `fixed`/`sticky` no fundo nem alturas `100dvh`/`100vh` dentro da coluna da conversa: o container já segue o `visualViewport` (teclado do iOS). Composer `shrink-0` no fluxo com `pb-safe`; thread `flex-1 min-h-0 overflow-y-auto overscroll-contain`.
- A geometria do container mora em `src/lib/chatViewport.ts` (`top = visualViewport.offsetTop`, `height = visualViewport.height`) e `useVisualViewport` mantém `window.scrollY = 0` no modo conversa (o Safari rola a janela ao focar o campo, mesmo com o documento travado, e o container sai da área visível), exceto com o foco fora de `[data-chat-frame]` ou num `role="dialog"` dentro dele (SlideOver sem portal): camadas em portal (Copiloto, Modal, folha do Popover) cuidam de si (próximo item). Nunca limitar o topo por `window.innerHeight` (no WebKit ele encolhe com o teclado); o limite é a linha de base. O thread volta ao fim quando encolhe com o leitor no fim (`shouldPinAfterResize`).
- Folhas e painéis com campo (folha do `Popover`; `Modal` abaixo de `sm` ou no toque; `SlideOver` abaixo de `md` ou no toque) ficam acima do teclado do iPhone pelo próprio primitivo: `useKeyboardViewportBox` (`src/hooks/`, regra pura em `src/lib/keyboardSheet.ts`) põe o container em `top`/`height` da `visualViewport` com o teclado aberto, troca o `max-h` da folha por `max-h-full` e o `pb-safe` por `pb-0` (rolagem interna, botões à vista), traz o campo focado à vista mexendo só no `scrollTop` do container (também no `focusin` das setas do teclado) e devolve a janela ao `scrollY` de quando a camada abriu (o Safari rola ao focar). A linha de base é uma só para todas as leituras (`viewportBaseline`, por largura): uma camada aberta com o teclado já aberto (o toque num botão não tira o foco do composer) sabe que ele está aberto. Só a camada do topo da pilha `scrollHolders` segura a rolagem; a regra da conversa é o fundo e só age com a pilha vazia. Use os primitivos; uma camada `fixed inset-0`/`bottom-0` própria com campo fica atrás do teclado. O hook é chamado num componente que monta junto com a camada aberta (guarda o `scrollY` antes do `autoFocus`). `autoFocus` continua síncrono no toque (adiar com `setTimeout` impede o iOS de abrir o teclado).
- Abertura do thread (fim, ou divisor de não lidas) é refeita enquanto caixa ou conteúdo mudam de tamanho, até o leitor rolar: a decisão é `resizeScrollAction` (`src/lib/threadPaging.ts`); não acrescente outra rolagem inicial nem conte com a âncora de rolagem do navegador (o Safari do iOS não tem). Imagem de anexo no thread reserva a caixa final antes de carregar (`attachmentBox` em `src/lib/attachmentBox.ts`, com `width`/`height` do anexo); não desenhe `<img>` de anexo sem isso. Estado da IA na linha e no cabeçalho vem de `rowAiMode` (`src/lib/inboxState.ts`, regra de `convex/lib/conversationAiMode.ts`); `null` (grupo, servidor antigo) = nada.
- Comportamento de toque se decide por `(pointer: coarse)` (variante `coarse:`), não por largura: no toque Enter quebra linha e só o botão envia (`isSendKeyFor`), e dicas de tecla seguem a mesma regra.
