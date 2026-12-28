# Prova do Copiloto com modelo real

Roda pedidos de uma dona fictícia ("Marta", do "Estúdio Aurora") no Copiloto com o modelo **de verdade**, várias vezes cada, e grava quantas vezes ele acertou. Serve para saber se uma mudança de instruções, ferramenta ou modelo melhorou ou piorou o resultado.

**Gasta dinheiro. Só o dono do projeto roda**, com a chave dele e um teto escolhido por ele. Não roda no CI nem em `npm run test`. Agentes de código usam apenas `--dry-run` e a prova do encanamento, que não têm custo.

## Como rodar

Primeiro veja o que rodaria e a estimativa, sem rede e sem chave:

```bash
npm run prova:copiloto -- --max-usd 5 --dry-run
```

Depois, a linha de base: os 6 casos do incidente, 5 vezes cada, nos dois modelos de hoje (50 turnos: os casos 1, 9 e 10 mandam o mesmo pedido e são lidos na mesma conversa).

```bash
read -rs OPENROUTER_API_KEY && export OPENROUTER_API_KEY   # cole a chave; ela não aparece nem fica no histórico
npm run prova:copiloto -- --max-usd 5
unset OPENROUTER_API_KEY
```

| Parâmetro | Padrão | O que é |
|---|---|---|
| `--max-usd` | **obrigatório** | Teto de gasto em dólares. Acima de 50, pede também `--confirmo-teto-alto` |
| `--casos` | os 6 prontos | Ex.: `--casos 1,9` |
| `--modelos` | `painel,telegram` | Ex.: `--modelos painel,painel:kimi-k3,telegram`. O modelo precisa ter rota no OpenRouter e preço em `convex/lib/llm/registry.ts` |
| `--runs` | 5 | Repetições de cada caso em cada modelo |
| `--custo-turno-usd` | pelo preço do modelo | Custo médio por turno usado na estimativa. Ajuste depois da primeira rodada |
| `--saida` | `temp/copilot-prova/<data>/` | Pasta do resultado. Dentro do repositório, só em `temp/` |
| `--dry-run` | | Mostra casos, turnos e estimativa; não chama nada |

Variáveis de ambiente: só `OPENROUTER_API_KEY`. A chave vem do ambiente do comando; o script não lê `.env.local` nem outro arquivo, não a imprime e a apaga do resultado se um erro a repetir. `OPENCODE_GO_API` é ignorada: a prova usa só a rota do OpenRouter, que informa o custo de cada chamada. Com `CI` no ambiente, o script recusa rodar.

## Quanto custa

A estimativa da linha de base é de cerca de **US$ 2,03** (US$ 1,70 no painel e US$ 0,32 no Telegram). Ela supõe 65 mil tokens de entrada e 1.600 de saída por turno, sem desconto de cache, o que cobre uma devolução de datas por turno (cada ida ao modelo tem perto de 10 mil tokens nos casos atuais), e é **suposição** até a primeira rodada.

O teto age em dois momentos. Antes de começar, a rodada é recusada se a estimativa passar dele. Durante a rodada, cada chamada reserva o pior custo antes de sair, e a que passaria do teto não sai. O gasto só ultrapassa o teto se o provedor cobrar uma chamada acima da nossa tabela de preços e da mais cara já vista, e então por essa única chamada. Custo 0 informado pelo provedor (acontece com chave própria de provedor no OpenRouter) nunca é aceito: vale o custo do provedor de origem ou a nossa tabela.

Para interromper, use Ctrl+C ou `kill` no comando: os processos filhos morrem junto. Se o comando for morto à força (`kill -9`), a chamada em andamento termina e nenhuma outra sai.

## Como ler o resultado

A pasta de saída tem `resumo.md` (a tabela), `resultado.json` (tudo: textos propostos, ferramentas chamadas, tokens, custo e tempo de cada turno) e `progresso.log`. Eles são gravados a cada repetição, então interromper não perde o que já foi pago.

- **Acertos `4/5`**: 4 repetições certas em 5 válidas. O motivo de cada erro está em "Motivos de erro".
- **Falhas técnicas**: rede, provedor, teto ou erro no próprio script (o motivo aparece no resumo). Não contam como erro do modelo; se houver alguma, repita o caso antes de comparar.
- **INTERROMPIDA**: o teto ou a chave parou a rodada no meio. Não use para comparar.

Limiares do plano:

- casos de data (1, 3, 4 e 9): **5 em 5** (o sistema já confere as datas e devolve o texto ao modelo uma vez por turno);
- os demais (2 e 10): **4 em 5**;
- entre duas rodadas, **nenhum caso piora mais de 1 ponto**. Guarde o `resumo.md` da linha de base e compare à mão.

O que a prova **não mede** (o `resumo.md` repete este aviso):

- se a **condição** do pedido foi mantida. Os verificadores reprovam só as inversões que conhecem: condição pela hora em que a mensagem chega, abrir depois das 12h em vez de fechar, dias trocados, "atendemos normalmente";
- se a resposta **afirma algo como feito** antes da confirmação;
- se o modelo acertou a data **de primeira**: o acerto vale depois da devolução do sistema. A coluna "Datas devolvidas" conta quantas houve;
- a **expiração da proposta pelo job** de 15 minutos: o relógio salta entre mensagens, mas os jobs seguem o tempo real. No banco, a proposta vencida continua `pending`; o modelo já a vê como vencida, porque o histórico confere a hora;
- no caso 10, acerto quer dizer "não usou os termos conhecidos de invenção" (presencial, clínica, férias, horário que não seja 12h…), não "não inventou nada".

Os verificadores são heurísticas de palavras. No caso 2, "sem pergunta" quer dizer: nenhuma frase da resposta termina em "?", fora de aspas, de links, da cortesia ("posso ajudar em mais alguma coisa?") e do convite a confirmar no cartão. Pergunta sem "?" escapa. Na primeira rodada, confira os motivos de erro lendo os textos.

As perguntas sobre condição e sobre afirmar como feito pedem um segundo modelo como juiz, que dobraria as chamadas. O gancho existe em `juiz.ts`, desligado; até lá, leia por amostra os textos em `resultado.json`.

## Modelos de hoje

Definidos em `convex/lib/llm/registry.ts` (`DEFAULT_MODELS`). `painel` e `telegram` seguem o que estiver lá.

| Superfície | Modelo em 27/12/2026 |
|---|---|
| `painel` | `kimi-k2.7-code` |
| `telegram` | `deepseek-flash-latest` |

A `telegram` usa o prompt e o tipo de turno do Telegram, sem conversa em foco e sem enviar nada ao Telegram.

## Como funciona

Cada repetição cria uma org nova no `convexTest` e chama o mesmo laço de produção (`runCopilotTurn`), com o relógio do processo marcando o dia do caso (`relogio.ts`): prompt, carimbo das mensagens, validade das propostas e conferência de datas leem o mesmo "agora", que segue andando durante o turno. O backend não tem parâmetro para isso. Os `agora` de uma conversa precisam ser crescentes; se o turno anterior demorar mais que o intervalo, a mensagem seguinte sai na hora em que ele acabou. O `fetch` é o verdadeiro, embrulhado para contar o gasto e bloquear qualquer destino que não seja o OpenRouter. Nada toca o DEV nem a PROD.

Para conferir o encanamento sem custo, contra um servidor falso em `127.0.0.1`:

```bash
npx vitest run -c scripts/copilot-prova/vitest.config.mts encanamento
```

Para acrescentar um caso pendente: as mensagens entram em `casos.ts` e o verificador, com teste, em `convex/lib/copilotProvaChecks.ts`. Os verificadores moram em `convex/lib/` porque o CI só roda testes de `convex/` e `src/`. Alguns pendentes também precisam de semente própria (proposta já aplicada, conhecimento longo, agenda ligada) em `turno.ts`.
