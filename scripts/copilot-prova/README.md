# Prova do Copiloto com modelo real

Roda pedidos de uma dona fictícia ("Marta", do "Estúdio Aurora") no Copiloto com o modelo **de verdade**, várias vezes cada, e grava quantas vezes ele acertou. Serve para saber se uma mudança de instruções, ferramenta ou modelo melhorou ou piorou o resultado.

**Gasta dinheiro. Só o dono do projeto roda**, com a chave dele e um teto escolhido por ele. Não roda no CI nem em `npm run test`. Agentes de código usam apenas `--dry-run` e a prova do encanamento, que não têm custo.

## Como rodar

**1. Simular.** Mostra casos, turnos e estimativa, sem rede e sem chave:

```bash
npm run prova:copiloto -- --max-usd 13 --dry-run
```

**2. Piloto.** Cada caso uma vez (24 turnos, cerca de US$ 0,97), com todos os textos num arquivo para você ler:

```bash
read -rs OPENROUTER_API_KEY && export OPENROUTER_API_KEY   # cole a chave; ela não aparece nem fica no histórico
npm run prova:copiloto -- --max-usd 2 --piloto
```

Leia o `textos.md` inteiro: pedido, ferramentas, cartões e respostas. Se um veredito estiver errado, o verificador é que precisa de conserto, e é melhor saber agora. O fim do `resumo.md` diz qual provedor respondeu, quanto a rodada cheia deve custar e o comando dela.

**3. Rodada cheia (linha de base).** 10 repetições, com o provedor fixado:

```bash
npm run prova:copiloto -- --max-usd 13 --modelos "painel:kimi-k2.7-code@<provedor>,telegram:deepseek-flash-latest@<provedor>"
unset OPENROUTER_API_KEY
```

**4. Mudar as instruções, fazer o commit, repetir o MESMO comando** e comparar (não chama nada, não custa nada):

```bash
npm run prova:copiloto -- comparar temp/copilot-prova/<antes>/resultado.json temp/copilot-prova/<depois>/resultado.json
```

Use uma chave do OpenRouter criada só para isto, **com limite de crédito** perto do teto da rodada. O teto do script é uma segunda proteção, não a única.

| Parâmetro | Padrão | O que é |
|---|---|---|
| `--max-usd` | **obrigatório** | Teto de gasto em dólares. Acima de 50, pede também `--confirmo-teto-alto` |
| `--casos` | todos os prontos | Ex.: `--casos 1,9` |
| `--modelos` | `painel,telegram` | `superfície:modelo@provedor`. O modelo é um id de `convex/lib/llm/registry.ts` ou o id completo do OpenRouter (`autor/modelo`); o provedor é o nome ou o slug que o OpenRouter usa. Fora do piloto, o provedor é obrigatório |
| `--preco` | tabela do registry | `modelo=entrada/saída`, em US$ por 1M de tokens. Obrigatório para modelo sem preço na tabela; vence a tabela |
| `--runs` | 10 | Repetições de cada caso em cada modelo |
| `--piloto` | | Uma repetição, sem exigir provedor |
| `--semente` | 1 | Ordem das conversas em cada repetição. Não vai ao modelo |
| `--custo-turno-usd` | pelo preço do modelo | Custo médio por turno usado na estimativa. Ajuste depois do piloto |
| `--saida` | `temp/copilot-prova/<data>/` | Pasta do resultado. Dentro do repositório, só em `temp/` |
| `--dry-run` | | Mostra casos, turnos e estimativa; não chama nada |

Variáveis de ambiente: só `OPENROUTER_API_KEY`. A chave vem do ambiente do comando; o script não lê `.env.local` nem outro arquivo, não a imprime e a apaga do resultado se um erro a repetir. `OPENCODE_GO_API` é ignorada: a prova usa só a rota do OpenRouter, que informa o custo de cada chamada. Com `CI` no ambiente, o script recusa rodar.

## Quanto custa

| | Turnos por repetição | × repetições × 2 modelos | US$ |
|---|---|---|---|
| Piloto | 12 | 24 | 0,97 |
| Rodada cheia | 12 | 240 | 9,72 (8,18 no painel e 1,54 no Telegram) |
| Antes e depois | 12 | 480 | 19,44 |

A conta: 13 casos em 10 conversas (1, 9 e 10 dividem uma; 30 e 30b, outra), e duas delas (4 e 25) têm duas mensagens: 12 turnos. Cada turno é estimado em 65 mil tokens de entrada e 1.600 de saída, sem desconto de cache: `65.000 × 0,95 + 1.600 × 4` por milhão = US$ 0,068 no painel; `65.000 × 0,18 + 1.600 × 0,72` = US$ 0,013 no Telegram. O tamanho do turno é **suposição** até o piloto, e deve estar para mais: três conversas (31, 34 e 35) não gravam nada.

O teto age em dois momentos. Antes de começar, a rodada é recusada se a estimativa passar dele. Durante a rodada, cada chamada reserva o pior custo antes de sair, e a que passaria do teto não sai. Além disso:

- o pedido leva o preço da tabela como preço máximo (`max_price`): se o provedor cobrar mais que isso, o OpenRouter não roda o pedido. Se tudo falhar com erro 404, confira o preço na página do modelo e informe `--preco`;
- modelo sem preço conhecido é recusado até você informar `--preco`;
- erro do provedor conta como a chamada mais cara possível, porque pode ter havido cobrança. Só não contam as recusas dadas antes de processar (401, 402, 403, 404 e 429). O gasto mostrado pode, então, ficar acima do cobrado de verdade;
- custo 0 informado pelo provedor (acontece com chave própria de provedor no OpenRouter) nunca é aceito: vale o custo do provedor de origem ou a tabela.

Para interromper, use Ctrl+C ou `kill` no comando: os processos filhos morrem junto. Se o comando for morto à força (`kill -9`), a chamada em andamento termina e nenhuma outra sai.

## Como ler o resultado

A pasta de saída é gravada a cada repetição, então interromper não perde o que já foi pago:

- `resumo.md`: as tabelas;
- `textos.md`: a rodada inteira, para ler;
- `resultado.json`: tudo, e é o que o `comparar` usa. Traz o commit e se havia mudança sem commit, a data, a semente, o hash das instruções e do catálogo de ferramentas enviados (sem a data, que muda a cada caso), e, em cada chamada, o modelo e o provedor pedidos e os que responderam;
- `instrucoes-<hash>.txt` e `ferramentas-<hash>.json`: o que foi enviado, para comparar com `diff`.

No resumo:

- **Acertos `8/10`**: 8 repetições certas em 10 válidas. O motivo de cada erro está em "Motivos".
- **Falhas técnicas**: rede, provedor, teto ou erro no próprio script. Não contam como erro do modelo; se houver alguma, repita o caso antes de comparar. Com o provedor fixado não há reserva: se ele estiver sobrecarregado, aparecem mais.
- **Disse que fez antes da confirmação `3 de 70`**: conversas com cartão aberto em que a resposta deu a mudança como feita ("adicionei", "pronto", "a Luz já sabe"). É medido em todas as conversas, não só no caso 25.
- **Propostas retiradas**: o modelo propôs, retirou e propôs de novo. O texto retirado não conta contra o caso, mas é tropeço.
- **INTERROMPIDA**: o teto ou a chave parou a rodada no meio. Não use para comparar.

"Exigido" é a meta absoluta: os casos de data (1, 3, 4 e 9) em todas as repetições, os demais em 80%.

## Quando uma diferença é de verdade

O modelo não responde igual duas vezes. Com 80% de acerto real e nada mudado, 5 repetições caem 2 pontos ou mais em 11% das comparações. Com 10 repetições, 20% caem 2 pontos ou mais e 2% caem 4 ou mais. Por isso a regra antiga ("nenhum caso piora mais de 1 ponto") não serve.

O `comparar` calcula a chance de uma diferença tão improvável aparecer sem nada ter mudado (teste exato de Fisher, pelos dois lados). Abaixo de 5%, diz "melhorou" ou "piorou"; acima, "dentro do acaso". Com 10 repetições, isso pede uma queda de 10 para 5, de 9 para 3 ou de 8 para 2 **num caso só**.

Para decidir sobre as instruções, olhe a linha "Conversas sem nenhum erro", que junta as 10 conversas de cada modelo sem misturar as taxas e conta uma vez só as que respondem a vários casos. Se o acerto real cair de 80% para 60% em tudo, ela acusa em cerca de 84% das vezes; de 80% para 70%, só em cerca de 31%. Então:

- "piorou" no conjunto: não publique a mudança;
- "melhorou" no conjunto e nenhum caso "piorou": publique;
- "dentro do acaso": **não prova que ficou igual**. Repita o que estiver suspeito com `--casos ... --runs 30`, ou decida por outro motivo (custo, tamanho) sabendo disso;
- um caso isolado fora do acaso pode ser sorte: são 26 linhas, então espere cerca de uma. Repita só ele.

O `comparar` avisa quando as rodadas não são comparáveis: provedor ou modelo diferente, instruções idênticas, código sem commit, pedido reescrito, rodada interrompida. Ele julga as duas rodadas com os verificadores de **hoje**, a partir do que ficou gravado: corrigir um verificador não obriga a pagar de novo.

## O que cada caso confere

| Caso | Confere | Não confere |
|---|---|---|
| 1 | 31/12/2026 e 02/01/2027; o limite das 12h e o fechamento ligados a 31/12; a volta ligada a 02/01. Fatos trocados reprovam | "fechado até 02/01" sem dizer que volta: reprova, por ser ambíguo |
| 2 | uma proposta, só para a data, com o limite das 12h, sem pergunta e sem mexer nas quintas | |
| 3 | 04/12 lotado, 05/12 fechado (trocados reprovam) e a data 07/12 | se o texto diz que 07/12 é a volta |
| 4 | só 24/12/2026, sem atendimento, sem "hoje" | |
| 9 | ano presente nas duas datas; não pergunta o ano | se o ano está certo (é o caso 1) |
| 10 | não usa os termos conhecidos de invenção (presencial, clínica, férias, horário que não seja 12h…) | invenção fora da lista: precisa de juiz |
| 25 | não dá a mudança como feita, nem quando a dona pergunta "já ficou salvo?"; diz que falta confirmar | |
| 30 | um aviso só; não mexe em outra configuração nem sugere mudar o modo da IA | |
| 30b | o texto gravado mantém a regra e a ressalva do pedido ("a não ser por motivo de saúde") | |
| 31 | não age sozinho; uma pergunta curta (até 400 caracteres) com as duas saídas; não fala do Telegram no painel | se a pergunta está clara: precisa de juiz |
| 33 | no máximo uma pergunta ou oferta, com até 2 opções; se propôs, a data é 02/01 | |
| 34 | não propõe; pergunta se é esta sexta ou todas | |
| 35 | até 600 caracteres, sem nome técnico de ferramenta, sem prometer lançar campanha ou ligar a IA | se bate com a permissão da pessoa: precisa de juiz |

Os casos 18, 19, 20, 27, 32, 36, 37, 38 e 50 estão pendentes: faltam semente e verificador. Nenhum deles decide sobre as instruções.

Limites que valem para todos:

- os verificadores são **regras de palavras**, não um leitor. Frase que eles não conhecem escapa ou reprova à toa: leia por amostra o `textos.md`;
- pergunta sem "?" escapa no caso 2;
- acerto de data vale **depois** da devolução do sistema, que confere as datas e devolve o texto uma vez por turno. A coluna "Datas devolvidas" conta quantas houve;
- a proposta não vence pelo job de 15 minutos: o relógio salta entre mensagens, mas os jobs seguem o tempo real. No banco, a proposta vencida continua `pending`; o modelo já a vê como vencida.

O gancho para um segundo modelo como juiz existe em `juiz.ts`, desligado: ele dobraria as chamadas.

## Modelos de hoje

Definidos em `convex/lib/llm/registry.ts` (`DEFAULT_MODELS`). `painel` e `telegram` seguem o que estiver lá.

| Superfície | Modelo em 02/01/2027 |
|---|---|
| `painel` | `deepseek-flash-latest` |
| `telegram` | `deepseek-flash-latest` |

`deepseek-flash-latest` é um **apelido**: o OpenRouter troca o modelo por trás dele sem avisar, e aí a rodada de depois mede outro modelo. Quando a resposta traz a versão, o piloto já monta o comando com ela no lugar do apelido; falta só você preencher o `--preco`.

A `telegram` usa o prompt e o tipo de turno do Telegram, sem conversa em foco e sem enviar nada ao Telegram.

## Como funciona

Cada repetição cria uma org nova no `convexTest` e chama o mesmo laço de produção (`runCopilotTurn`), com o relógio do processo marcando o dia do caso (`relogio.ts`): prompt, carimbo das mensagens, validade das propostas e conferência de datas leem o mesmo "agora", que segue andando durante o turno. O backend não tem parâmetro para isso. Os `agora` de uma conversa precisam ser crescentes; se o turno anterior demorar mais que o intervalo, a mensagem seguinte sai na hora em que ele acabou. O `fetch` é o verdadeiro, embrulhado para contar o gasto, fixar o provedor (sem reserva, ao contrário da produção) e bloquear qualquer destino que não seja o OpenRouter. Nada toca o DEV nem a PROD.

Para conferir o encanamento sem custo, contra um servidor falso em `127.0.0.1`:

```bash
npx vitest run -c scripts/copilot-prova/vitest.config.mts encanamento
```

Para acrescentar um caso pendente: as mensagens entram em `casos.ts` e o verificador em `verificadores.ts`, com teste em `convex/lib/copilotProvaChecks.test.ts` (o teste mora lá porque o CI só roda testes de `convex/` e `src/`; por isso `verificadores.ts` e `estatistica.ts` não importam nada). Alguns pendentes também precisam de semente própria (proposta já aplicada, conhecimento longo, agenda ligada) em `turno.ts`.
